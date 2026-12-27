import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import type { Request } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import type { TournamentInvite } from '../shared/api.ts';
import { MAX_INVITES } from '../shared/tournament.ts';
import { rows, run } from './db.ts';
import type { Db } from './db.ts';
import { HttpError, idParam, textField } from './http.ts';
import { notify } from './notify.ts';
import { admitTeam } from './registrations.ts';
import { invalid, slugParam, tournamentAccess } from './tournament-access.ts';
import type { TournamentRow } from './tournament-access.ts';

const MAX_NOTE = 60;
const outdated = () => new HttpError(404, 'INVITE_NOT_FOUND', 'To zaproszenie jest nieaktualne. Poproś organizatora o nowe.');

function tokenParam(req: Request): string {
  const { token } = req.params;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(token)) throw outdated();
  return token;
}

const teamIdField = (req: Request): number => {
  const id: unknown = req.body?.teamId;
  if (typeof id !== 'number' || !Number.isInteger(id)) throw invalid('Wybierz drużynę.');
  return id;
};

/** W szkicu kapitan nie widziałby turnieju, więc nie mógłby się też wypisać. */
function assertPublished({ status }: TournamentRow) {
  if (status !== 'published') throw new HttpError(409, 'NOT_PUBLISHED', 'Najpierw opublikuj turniej.');
}

const registrationOf = async (tx: PoolConnection, tournamentId: number, teamId: number) => (await rows<{ id: number }>(tx,
  'SELECT id FROM registrations WHERE tournament_id = ? AND team_id = ?', [tournamentId, teamId]))[0]!.id;

/** Drużyny dodane przez organizatora i jednorazowe linki z zaproszeniem. */
export function invitesRouter(db: Db): Router {
  const router = Router();
  const { edit, find, requireCaptain } = tournamentAccess(db);

  router.post('/tournaments/:slug/teams', async (req, res) => {
    const teamId = teamIdField(req);
    res.status(201).json(await edit(req, 'organizer', async (tx, tournament, user) => {
      assertPublished(tournament);
      await admitTeam(tx, tournament, teamId, user);
    }));
  });

  router.post('/tournaments/:slug/invites', async (req, res) => {
    const note = textField(req, 'note');
    if (note.length > MAX_NOTE) throw invalid(`Podpis zaproszenia może mieć najwyżej ${MAX_NOTE} znaków.`);
    res.status(201).json(await edit(req, 'organizer', async (tx, tournament) => {
      assertPublished(tournament);
      const existing = await rows(tx, 'SELECT id FROM tournament_invites WHERE tournament_id = ?', [tournament.id]);
      if (existing.length >= MAX_INVITES) {
        throw new HttpError(409, 'TOO_MANY_INVITES', `Czekać może najwyżej ${MAX_INVITES} zaproszeń. Usuń któreś z nich.`);
      }
      await run(tx, 'INSERT INTO tournament_invites (tournament_id, token, note) VALUES (?, ?, ?)',
        [tournament.id, randomBytes(16).toString('base64url'), note]);
    }));
  });

  router.delete('/tournaments/:slug/invites/:inviteId', async (req, res) => {
    const invite = idParam(req, 'inviteId');
    res.json(await edit(req, 'organizer', async (tx, { id }) => {
      await run(tx, 'DELETE FROM tournament_invites WHERE id = ? AND tournament_id = ?', [invite, id]);
    }));
  });

  router.get('/tournaments/:slug/invites/:token', async (req, res) => {
    const token = tokenParam(req);
    // Zaproszenia istnieją tylko w opublikowanych turniejach, więc szkicu nikt tędy nie zobaczy.
    const tournament = await find(db, slugParam(req), null);
    const [invite] = await rows(db, 'SELECT id FROM tournament_invites WHERE tournament_id = ? AND token = ?', [tournament.id, token]);
    if (!invite || tournament.status !== 'published') throw outdated();
    const body: TournamentInvite = {
      name: tournament.name,
      organizer: tournament.organizer,
      startsAt: tournament.startsAt.toISOString(),
      full: tournament.acceptedTeams >= tournament.maxTeams,
    };
    res.json(body);
  });

  router.post('/tournaments/:slug/invites/:token/accept', async (req, res) => {
    const token = tokenParam(req);
    const teamId = teamIdField(req);
    res.status(201).json(await edit(req, 'anyone', async (tx, tournament, user) => {
      const [team] = await rows<{ captainId: number }>(tx, 'SELECT captain_id AS captainId FROM teams WHERE id = ?', [teamId]);
      requireCaptain(team?.captainId, user);
      // Usunięcie na początku: przy błędzie transakcja i tak przywróci zaproszenie.
      const { affectedRows } = await run(tx, 'DELETE FROM tournament_invites WHERE tournament_id = ? AND token = ?', [tournament.id, token]);
      if (affectedRows === 0) throw outdated();
      await admitTeam(tx, tournament, teamId, user);
      await notify(tx, tournament.id, 'signup', 'staff', { team: await registrationOf(tx, tournament.id, teamId), except: user.id });
    }));
  });

  return router;
}
