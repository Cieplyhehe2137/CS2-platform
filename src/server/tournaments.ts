import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import type { Request } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import type { BestOf } from '../engine/index.ts';
import { MAX_PLAYERS } from '../shared/api.ts';
import type { MemberRole } from '../shared/api.ts';
import { allowsTeamCount } from '../shared/tournament.ts';
import type {
  Registration, RegistrationStatus, StageConfig, Tournament, TournamentStatus, TournamentSummary,
} from '../shared/tournament.ts';
import { currentUser, requireUser } from './auth.ts';
import type { User } from './auth.ts';
import { isDuplicate, rows, run, transaction } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { HttpError, idParam, textField, titleField } from './http.ts';
import { SELECT_TEAM, summary as teamSummary } from './teams.ts';
import type { TeamRow } from './teams.ts';

const MAX_RULES = 10_000;

interface TournamentRow {
  id: number;
  ownerId: number;
  slug: string;
  name: string;
  rules: string;
  status: TournamentStatus;
  maxTeams: number;
  registrationEndsAt: Date;
  startsAt: Date;
  registrationOpen: number;
  acceptedTeams: number;
  organizer: string;
}

const SELECT_TOURNAMENT = `
  SELECT t.id, t.owner_id AS ownerId, t.slug, t.name, t.rules, t.status, t.max_teams AS maxTeams,
         t.registration_ends_at AS registrationEndsAt, t.starts_at AS startsAt,
         t.status = 'published' AND t.registration_ends_at > UTC_TIMESTAMP() AS registrationOpen,
         (SELECT COUNT(*) FROM registrations r
          WHERE r.tournament_id = t.id AND r.status = 'accepted') AS acceptedTeams,
         u.nick AS organizer
  FROM tournaments t JOIN users u ON u.id = t.owner_id`;

const invalid = (message: string) => new HttpError(400, 'INVALID_INPUT', message);
const notFound = () => new HttpError(404, 'NOT_FOUND', 'Nie ma takiego turnieju.');

const summary = (row: TournamentRow): TournamentSummary => ({
  slug: row.slug,
  name: row.name,
  status: row.status,
  registrationOpen: row.registrationOpen === 1,
  registrationEndsAt: row.registrationEndsAt.toISOString(),
  startsAt: row.startsAt.toISOString(),
  maxTeams: row.maxTeams,
  acceptedTeams: row.acceptedTeams,
});

function slugParam(req: Request): string {
  const { slug } = req.params;
  if (typeof slug !== 'string' || !/^[a-z0-9-]{1,60}$/.test(slug)) throw notFound();
  return slug;
}

const slugify = (name: string) => name
  .toLowerCase()
  .replaceAll('ł', 'l')
  .normalize('NFD')
  .replace(/\p{M}/gu, '')
  .replace(/[^a-z0-9]+/g, '-')
  .slice(0, 50)
  .replace(/^-+|-+$/g, '') || 'turniej';

function bestOf(value: unknown): BestOf {
  if (value !== 1 && value !== 3) throw invalid('Mecz może być tylko BO1 albo BO3.');
  return value;
}

function stagesField(value: unknown): StageConfig[] {
  const stages = (Array.isArray(value) ? value : []).map((stage): StageConfig => {
    if (stage?.format === 'swiss') {
      return { format: 'swiss', bestOf: bestOf(stage.bestOf), decidingBestOf: bestOf(stage.decidingBestOf) };
    }
    if (stage?.format === 'single_elimination') {
      return {
        format: 'single_elimination',
        bestOf: bestOf(stage.bestOf),
        finalBestOf: bestOf(stage.finalBestOf),
        thirdPlace: stage.thirdPlace === true,
      };
    }
    throw invalid('Nieznany format.');
  });
  const formats = stages.map((stage) => stage.format).join('+');
  if (!['single_elimination', 'swiss', 'swiss+single_elimination'].includes(formats)) {
    throw invalid('Nieobsługiwany układ faz.');
  }
  return stages;
}

function dateField(req: Request, name: string): Date {
  const value = textField(req, name);
  const date = new Date(value);
  if (!/^\d{4}-\d\d-\d\dT.+Z$/.test(value) || Number.isNaN(date.getTime())) {
    throw invalid('Podaj poprawną datę.');
  }
  return date;
}

function settings(req: Request) {
  const name = titleField(req, 'name', 60);
  const rules = textField(req, 'rules');
  if (rules.length > MAX_RULES) throw invalid(`Regulamin może mieć najwyżej ${MAX_RULES} znaków.`);
  const stages = stagesField(req.body.stages);
  const maxTeams: unknown = req.body.maxTeams;
  if (typeof maxTeams !== 'number' || !allowsTeamCount(stages, maxTeams)) {
    throw invalid('Ten format nie obsługuje takiej liczby drużyn.');
  }
  const registrationEndsAt = dateField(req, 'registrationEndsAt');
  const startsAt = dateField(req, 'startsAt');
  if (registrationEndsAt > startsAt) throw invalid('Zapisy muszą się skończyć przed startem turnieju.');
  return { name, rules, stages, maxTeams, registrationEndsAt, startsAt };
}

async function saveStages(tx: PoolConnection, tournamentId: number, stages: StageConfig[]) {
  await run(tx, 'DELETE FROM stages WHERE tournament_id = ?', [tournamentId]);
  for (const [index, { format, ...config }] of stages.entries()) {
    await run(tx, 'INSERT INTO stages (tournament_id, position, format, config) VALUES (?, ?, ?, ?)',
      [tournamentId, index + 1, format, JSON.stringify(config)]);
  }
}

/** Kopiuje obecny skład drużyny do zgłoszenia. Wymaga blokady turnieju. */
async function copyRoster(tx: PoolConnection, tournamentId: number, registrationId: number, teamId: number) {
  const members = await rows<{ userId: number; nick: string; role: MemberRole; otherTeam: string | null }>(tx, `
    SELECT m.user_id AS userId, u.nick, m.role,
      (SELECT t.name FROM registration_players p
       JOIN registrations r ON r.id = p.registration_id JOIN teams t ON t.id = r.team_id
       WHERE p.tournament_id = ? AND p.user_id = m.user_id AND p.registration_id <> ?) AS otherTeam
    FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ?`,
  [tournamentId, registrationId, teamId]);
  if (members.filter((member) => member.role === 'player').length < MAX_PLAYERS) {
    throw new HttpError(409, 'TEAM_INCOMPLETE', `Do zgłoszenia potrzeba ${MAX_PLAYERS} graczy w składzie, nie licząc rezerwowych.`);
  }
  const taken = members.find((member) => member.otherTeam !== null);
  if (taken) {
    throw new HttpError(409, 'PLAYER_TAKEN', `${taken.nick} gra już w tym turnieju w drużynie ${taken.otherTeam}.`);
  }
  await run(tx, 'DELETE FROM registration_players WHERE registration_id = ?', [registrationId]);
  for (const { userId, role } of members) {
    await run(tx, `INSERT INTO registration_players (registration_id, tournament_id, user_id, role)
      VALUES (?, ?, ?, ?)`, [registrationId, tournamentId, userId, role]);
  }
}

export function tournamentsRouter(db: Db): Router {
  const router = Router();

  async function find(source: Queryable, slug: string, viewer: User | null): Promise<TournamentRow> {
    const [row] = await rows<TournamentRow>(source, `${SELECT_TOURNAMENT} WHERE t.slug = ?`, [slug]);
    if (!row || (row.status === 'draft' && row.ownerId !== viewer?.id)) throw notFound();
    return row;
  }

  async function show(slug: string, viewer: User | null): Promise<Tournament> {
    const row = await find(db, slug, viewer);
    const canManage = row.ownerId === viewer?.id;
    const [stages, registrations, teams, players] = await Promise.all([
      rows<{ format: string; config: object }>(db,
        'SELECT format, config FROM stages WHERE tournament_id = ? ORDER BY position', [row.id]),
      rows<{ id: number; teamId: number; status: RegistrationStatus }>(db, `
        SELECT id, team_id AS teamId, status FROM registrations WHERE tournament_id = ?
        ORDER BY status = 'accepted' DESC, seed, id`, [row.id]),
      rows<TeamRow>(db, `${SELECT_TEAM} JOIN registrations r ON r.team_id = t.id WHERE r.tournament_id = ?`, [row.id]),
      rows<{ registrationId: number; id: number; nick: string; role: MemberRole }>(db, `
        SELECT p.registration_id AS registrationId, u.id, u.nick, p.role
        FROM registration_players p JOIN users u ON u.id = p.user_id
        WHERE p.tournament_id = ? ORDER BY p.role, u.nick`, [row.id]),
    ]);
    const teamById = new Map(teams.map((team) => [team.id, team]));
    return {
      ...summary(row),
      rules: row.rules,
      organizer: row.organizer,
      canManage,
      stages: stages.map(({ format, config }) => ({ format, ...config }) as StageConfig),
      registrations: registrations.flatMap(({ id, teamId, status }): Registration[] => {
        const team = teamById.get(teamId);
        if (!team) return [];
        const mine = team.captainId === viewer?.id;
        if (status !== 'accepted' && !canManage && !mine) return [];
        return [{
          id,
          team: teamSummary(team),
          status,
          mine,
          players: players
            .filter((player) => player.registrationId === id)
            .map(({ registrationId: _, ...player }) => player),
        }];
      }),
    };
  }

  /** Blokuje turniej, więc zapisy i decyzje organizatora idą po kolei. Tylko przed startem. */
  async function edit(
    req: Request,
    access: 'owner' | 'anyone',
    work: (tx: PoolConnection, tournament: TournamentRow, user: User) => Promise<void>,
  ): Promise<Tournament> {
    const user = await requireUser(db, req);
    const slug = slugParam(req);
    await transaction(db, async (tx) => {
      await rows(tx, 'SELECT id FROM tournaments WHERE slug = ? FOR UPDATE', [slug]);
      const tournament = await find(tx, slug, user);
      if (access === 'owner' && tournament.ownerId !== user.id) {
        throw new HttpError(403, 'NOT_OWNER', 'Tylko organizator tego turnieju może to zrobić.');
      }
      if (tournament.status !== 'draft' && tournament.status !== 'published') {
        throw new HttpError(409, 'ALREADY_STARTED', 'Turniej już wystartował.');
      }
      await work(tx, tournament, user);
    });
    return show(slug, user);
  }

  async function findRegistration(tx: PoolConnection, req: Request, tournamentId: number) {
    const [registration] = await rows<{
      id: number; teamId: number; status: RegistrationStatus; captainId: number;
    }>(tx, `
      SELECT r.id, r.team_id AS teamId, r.status, t.captain_id AS captainId
      FROM registrations r JOIN teams t ON t.id = r.team_id
      WHERE r.id = ? AND r.tournament_id = ?`, [idParam(req, 'registrationId'), tournamentId]);
    if (!registration) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego zgłoszenia.');
    return registration;
  }

  const requireCaptain = (captainId: number | undefined, user: User) => {
    if (captainId !== user.id) {
      throw new HttpError(403, 'NOT_CAPTAIN', 'Tylko kapitan drużyny może to zrobić.');
    }
  };

  router.get('/tournaments', async (req, res) => {
    const viewer = await currentUser(db, req);
    const found = await rows<TournamentRow>(db, `${SELECT_TOURNAMENT}
      WHERE t.status <> 'draft' OR t.owner_id = ? ORDER BY t.starts_at DESC, t.id DESC LIMIT 100`,
    [viewer?.id ?? 0]);
    res.json(found.map(summary));
  });

  router.post('/tournaments', async (req, res) => {
    const user = await requireUser(db, req);
    if (!user.isOrganizer) {
      throw new HttpError(403, 'NOT_ORGANIZER', 'Turnieje mogą tworzyć tylko organizatorzy.');
    }
    const values = settings(req);
    const create = (slug: string) => transaction(db, async (tx) => {
      const { insertId } = await run(tx, `
        INSERT INTO tournaments (owner_id, slug, name, rules, max_teams, registration_ends_at, starts_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [user.id, slug, values.name, values.rules, values.maxTeams, values.registrationEndsAt, values.startsAt]);
      await saveStages(tx, insertId, values.stages);
      return slug;
    });
    const base = slugify(values.name);
    const slug = await create(base).catch((error: unknown) => {
      if (!isDuplicate(error)) throw error;
      return create(`${base}-${randomBytes(3).toString('hex')}`);
    });
    res.status(201).json(await show(slug, user));
  });

  router.get('/tournaments/:slug', async (req, res) => {
    res.json(await show(slugParam(req), await currentUser(db, req)));
  });

  router.put('/tournaments/:slug', async (req, res) => {
    res.json(await edit(req, 'owner', async (tx, { id, acceptedTeams }) => {
      const values = settings(req);
      if (values.maxTeams < acceptedTeams) {
        throw new HttpError(409, 'TOO_MANY_ACCEPTED', `Przyjęto już ${acceptedTeams} drużyn, więc limit nie może być niższy.`);
      }
      await run(tx, `UPDATE tournaments SET name = ?, rules = ?, max_teams = ?,
        registration_ends_at = ?, starts_at = ? WHERE id = ?`,
      [values.name, values.rules, values.maxTeams, values.registrationEndsAt, values.startsAt, id]);
      await saveStages(tx, id, values.stages);
    }));
  });

  router.delete('/tournaments/:slug', async (req, res) => {
    const user = await requireUser(db, req);
    const slug = slugParam(req);
    const { ownerId } = await find(db, slug, user);
    if (ownerId !== user.id) {
      throw new HttpError(403, 'NOT_OWNER', 'Tylko organizator tego turnieju może to zrobić.');
    }
    const { affectedRows } = await run(db,
      "DELETE FROM tournaments WHERE slug = ? AND status IN ('draft', 'published')", [slug]);
    if (affectedRows === 0) throw new HttpError(409, 'ALREADY_STARTED', 'Turniej już wystartował.');
    res.status(204).end();
  });

  router.post('/tournaments/:slug/publish', async (req, res) => {
    res.json(await edit(req, 'owner', async (tx, { id, status, registrationEndsAt }) => {
      if (status === 'published') return;
      if (registrationEndsAt.getTime() <= Date.now()) {
        throw new HttpError(409, 'DEADLINE_PASSED', 'Termin zapisów już minął. Ustaw późniejszy.');
      }
      await run(tx, "UPDATE tournaments SET status = 'published' WHERE id = ?", [id]);
    }));
  });

  // Ponowne otwarcie to po prostu późniejszy termin w ustawieniach.
  router.post('/tournaments/:slug/close-registration', async (req, res) => {
    res.json(await edit(req, 'owner', async (tx, { id, registrationOpen }) => {
      if (!registrationOpen) throw new HttpError(409, 'REGISTRATION_CLOSED', 'Zapisy nie są otwarte.');
      await run(tx, 'UPDATE tournaments SET registration_ends_at = UTC_TIMESTAMP() WHERE id = ?', [id]);
    }));
  });

  router.post('/tournaments/:slug/registrations', async (req, res) => {
    res.status(201).json(await edit(req, 'anyone', async (tx, tournament, user) => {
      const teamId = Number(req.body?.teamId);
      const [team] = Number.isInteger(teamId)
        ? await rows<{ captainId: number }>(tx, 'SELECT captain_id AS captainId FROM teams WHERE id = ?', [teamId])
        : [];
      requireCaptain(team?.captainId, user);
      if (!tournament.registrationOpen) {
        throw new HttpError(409, 'REGISTRATION_CLOSED', 'Zapisy do tego turnieju są zamknięte.');
      }
      const existing = await rows(tx,
        'SELECT id FROM registrations WHERE tournament_id = ? AND team_id = ?', [tournament.id, teamId]);
      if (existing.length > 0) {
        throw new HttpError(409, 'ALREADY_REGISTERED', 'Ta drużyna została już zgłoszona.');
      }
      const { insertId } = await run(tx,
        'INSERT INTO registrations (tournament_id, team_id) VALUES (?, ?)', [tournament.id, teamId]);
      await copyRoster(tx, tournament.id, insertId, teamId);
    }));
  });

  router.put('/tournaments/:slug/registrations/:registrationId/roster', async (req, res) => {
    res.json(await edit(req, 'anyone', async (tx, { id }, user) => {
      const registration = await findRegistration(tx, req, id);
      requireCaptain(registration.captainId, user);
      if (registration.status === 'rejected') {
        throw new HttpError(409, 'REJECTED', 'To zgłoszenie zostało odrzucone.');
      }
      await copyRoster(tx, id, registration.id, registration.teamId);
    }));
  });

  router.delete('/tournaments/:slug/registrations/:registrationId', async (req, res) => {
    res.json(await edit(req, 'anyone', async (tx, { id }, user) => {
      const registration = await findRegistration(tx, req, id);
      requireCaptain(registration.captainId, user);
      // Inaczej kapitan mógłby skasować odmowę i zgłosić się od nowa.
      if (registration.status === 'rejected') {
        throw new HttpError(409, 'REJECTED', 'To zgłoszenie zostało odrzucone.');
      }
      await run(tx, 'DELETE FROM registrations WHERE id = ?', [registration.id]);
    }));
  });

  router.put('/tournaments/:slug/registrations/:registrationId/status', async (req, res) => {
    const status: unknown = req.body?.status;
    if (status !== 'accepted' && status !== 'rejected') throw invalid('Nieznana decyzja.');
    res.json(await edit(req, 'owner', async (tx, { id, acceptedTeams, maxTeams }) => {
      const registration = await findRegistration(tx, req, id);
      if (registration.status === status) return;
      if (status === 'rejected') {
        // Zwalnia graczy, żeby mogli wystąpić w innej drużynie.
        await run(tx, 'DELETE FROM registration_players WHERE registration_id = ?', [registration.id]);
        await run(tx, "UPDATE registrations SET status = 'rejected', seed = NULL WHERE id = ?", [registration.id]);
        return;
      }
      if (acceptedTeams >= maxTeams) {
        throw new HttpError(409, 'TOURNAMENT_FULL', `Wszystkie miejsca (${maxTeams}) są zajęte.`);
      }
      if (registration.status === 'rejected') await copyRoster(tx, id, registration.id, registration.teamId);
      const [last] = await rows<{ seed: number }>(tx,
        'SELECT COALESCE(MAX(seed), 0) AS seed FROM registrations WHERE tournament_id = ?', [id]);
      await run(tx, "UPDATE registrations SET status = 'accepted', seed = ? WHERE id = ?",
        [last!.seed + 1, registration.id]);
    }));
  });

  router.put('/tournaments/:slug/seeds', async (req, res) => {
    const order: unknown = req.body?.registrationIds;
    res.json(await edit(req, 'owner', async (tx, { id }) => {
      const accepted = await rows<{ id: number }>(tx,
        "SELECT id FROM registrations WHERE tournament_id = ? AND status = 'accepted'", [id]);
      const expected = new Set(accepted.map((registration) => registration.id));
      if (!Array.isArray(order) || order.length !== expected.size
        || new Set(order).size !== order.length || !order.every((entry) => expected.has(entry))) {
        throw new HttpError(409, 'SEEDS_OUTDATED', 'Lista drużyn się zmieniła. Odśwież stronę i ustaw kolejność ponownie.');
      }
      for (const [index, registrationId] of order.entries()) {
        await run(tx, 'UPDATE registrations SET seed = ? WHERE id = ?', [index + 1, registrationId]);
      }
    }));
  });

  return router;
}
