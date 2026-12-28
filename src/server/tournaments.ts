import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import type { Request } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import { MAX_TEAMS } from '../engine/index.ts';
import type { BestOf } from '../engine/index.ts';
import { MAPS } from '../shared/cs2.ts';
import { allowsTeamCount, isBracketConfig, MAX_STAGES } from '../shared/tournament.ts';
import type { StageConfig } from '../shared/tournament.ts';
import { POOL_SIZE } from '../shared/veto.ts';
import { notBanned } from './admin.ts';
import { currentUser, requireUser } from './auth.ts';
import { isDuplicate, rows, run, transaction } from './db.ts';
import type { Db } from './db.ts';
import { dateValue, HttpError, textField, titleField } from './http.ts';
import { notify } from './notify.ts';
import { accept, copyRoster } from './registrations.ts';
import { checkInOpen, invalid, notOwner, SELECT_TOURNAMENT, slugParam, summary, tournamentAccess } from './tournament-access.ts';
import type { TournamentRow } from './tournament-access.ts';

const MAX_RULES = 10_000;
/** Tyle zakończonych turniejów pokazuje strona główna. */
const RECENT = 3;

const slugify = (name: string) => name
  .toLowerCase()
  .replaceAll('ł', 'l')
  .normalize('NFD')
  .replace(/\p{M}/gu, '')
  .replace(/[^a-z0-9]+/g, '-')
  .slice(0, 50)
  .replace(/^-+|-+$/g, '') || 'turniej';

function bestOf(value: unknown, final = false): BestOf {
  if (value === 1 || value === 3 || (final && value === 5)) return value;
  throw invalid('Mecz może być tylko BO1 albo BO3, a finał też BO5.');
}

function formatField(stage: any): StageConfig {
  if (stage?.format === 'swiss') {
    return { format: 'swiss', bestOf: bestOf(stage.bestOf), decidingBestOf: bestOf(stage.decidingBestOf) };
  }
  if (stage?.format === 'groups') {
    const { groups, advance } = stage;
    if (![groups, advance].every((value) => Number.isInteger(value) && value >= 1)) {
      throw invalid('Podaj liczbę grup i liczbę awansujących.');
    }
    return { format: 'groups', bestOf: bestOf(stage.bestOf), groups, advance };
  }
  if (stage?.format === 'group_brackets') {
    const { groups, advance, elimination } = stage;
    if (![groups, advance].every((value) => Number.isInteger(value) && value >= 1) || (elimination !== 'single' && elimination !== 'double')) {
      throw invalid('Podaj liczbę grup, liczbę awansujących i rodzaj eliminacji.');
    }
    return { format: 'group_brackets', elimination, openingBestOf: bestOf(stage.openingBestOf), bestOf: bestOf(stage.bestOf), groups, advance };
  }
  if (stage?.format === 'single_elimination') {
    return {
      format: 'single_elimination',
      bestOf: bestOf(stage.bestOf),
      finalBestOf: bestOf(stage.finalBestOf, true),
      thirdPlace: stage.thirdPlace === true,
    };
  }
  if (stage?.format === 'double_elimination') {
    return { format: 'double_elimination', bestOf: bestOf(stage.bestOf), finalBestOf: bestOf(stage.finalBestOf, true) };
  }
  throw invalid('Nieznany format.');
}

function joiningField(value: unknown, index: number): { joining?: number } {
  if (value === undefined || value === 0) return {};
  if (index === 0 || typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_TEAMS) {
    throw invalid('Nieprawidłowa liczba drużyn dochodzących w tej fazie.');
  }
  return { joining: value };
}

function stagesField(value: unknown): StageConfig[] {
  const stages = (Array.isArray(value) ? value : []).map((stage, index): StageConfig => ({ ...formatField(stage), ...joiningField(stage?.joining, index) }));
  if (stages.length < 1 || stages.length > MAX_STAGES) throw invalid(`Turniej może mieć od 1 do ${MAX_STAGES} faz.`);
  if (stages.slice(0, -1).some(isBracketConfig)) throw invalid('Drabinka może być tylko ostatnią fazą.');
  const last = stages.at(-1)!;
  if (last.format === 'groups' && last.advance !== 1) {
    throw invalid('W ostatniej fazie każda grupa ma jednego zwycięzcę.');
  }
  return stages;
}

function mapPoolField(value: unknown): string[] | null {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length !== POOL_SIZE || new Set(value).size !== POOL_SIZE
    || !value.every((map) => MAPS.includes(map))) {
    throw invalid(`Pula do veta musi mieć ${POOL_SIZE} różnych map z listy.`);
  }
  return MAPS.filter((map) => value.includes(map));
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
  const registrationEndsAt = dateValue(req.body.registrationEndsAt);
  const startsAt = dateValue(req.body.startsAt);
  if (registrationEndsAt > startsAt) throw invalid('Zapisy muszą się skończyć przed startem turnieju.');
  const mapPool = mapPoolField(req.body.mapPool);
  const inviteOnly: unknown = req.body.inviteOnly;
  if (typeof inviteOnly !== 'boolean') throw invalid('Wybierz, kto może się zgłosić.');
  const captainDates: unknown = req.body.captainDates;
  if (typeof captainDates !== 'boolean') throw invalid('Wybierz, kto ustala terminy meczów.');
  return { name, rules, stages, maxTeams, inviteOnly, captainDates, registrationEndsAt, startsAt, mapPool: mapPool && JSON.stringify(mapPool) };
}

async function saveStages(tx: PoolConnection, tournamentId: number, stages: StageConfig[]) {
  await run(tx, 'DELETE FROM stages WHERE tournament_id = ?', [tournamentId]);
  for (const [index, { format, ...config }] of stages.entries()) {
    await run(tx, 'INSERT INTO stages (tournament_id, position, format, config) VALUES (?, ?, ?, ?)',
      [tournamentId, index + 1, format, JSON.stringify(config)]);
  }
}

export function tournamentsRouter(db: Db): Router {
  const router = Router();
  const { show, edit, find, findRegistration, requireCaptain } = tournamentAccess(db);

  router.get('/tournaments', async (req, res) => {
    const viewer = await currentUser(db, req);
    const current = await rows<TournamentRow>(db, `${SELECT_TOURNAMENT}
      WHERE t.status <> 'finished' AND ((t.status <> 'draft' AND t.hidden_reason IS NULL) OR t.owner_id = ?
        OR t.id IN (SELECT tournament_id FROM tournament_co_organizers WHERE user_id = ?))
      ORDER BY t.starts_at DESC, t.id DESC LIMIT 100`,
    [viewer?.id ?? 0, viewer?.id ?? 0]);
    // Starsze są w archiwum.
    const finished = await rows<TournamentRow>(db, `${SELECT_TOURNAMENT}
      WHERE t.status = 'finished' AND t.hidden_reason IS NULL ORDER BY t.finished_at DESC, t.id DESC LIMIT ${RECENT}`);
    res.json([...current, ...finished].map(summary));
  });

  router.post('/tournaments', notBanned(db), async (req, res) => {
    const user = await requireUser(db, req);
    if (!user.isOrganizer) {
      throw new HttpError(403, 'NOT_ORGANIZER', 'Turnieje mogą tworzyć tylko organizatorzy.');
    }
    const values = settings(req);
    const create = (slug: string) => transaction(db, async (tx) => {
      const { insertId } = await run(tx, `
        INSERT INTO tournaments (owner_id, slug, name, rules, max_teams, invite_only, captain_dates, registration_ends_at, starts_at, map_pool)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [user.id, slug, values.name, values.rules, values.maxTeams, values.inviteOnly, values.captainDates, values.registrationEndsAt, values.startsAt, values.mapPool]);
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

  router.put('/tournaments/:slug', notBanned(db), async (req, res) => {
    res.json(await edit(req, 'organizer', async (tx, { id, acceptedTeams, startsAt, endsAt }) => {
      const values = settings(req);
      if (endsAt && values.startsAt > endsAt) throw invalid('Start wypada po planowanym końcu turnieju. Najpierw zmień datę końca.');
      if (values.maxTeams < acceptedTeams) {
        throw new HttpError(409, 'TOO_MANY_ACCEPTED', `Przyjęto już ${acceptedTeams} drużyn, więc limit nie może być niższy.`);
      }
      await run(tx, `UPDATE tournaments SET name = ?, rules = ?, max_teams = ?, invite_only = ?, captain_dates = ?,
        registration_ends_at = ?, starts_at = ?, map_pool = ? WHERE id = ?`,
      [values.name, values.rules, values.maxTeams, values.inviteOnly, values.captainDates, values.registrationEndsAt, values.startsAt, values.mapPool, id]);
      // Potwierdzenie dotyczyło starego terminu.
      if (values.startsAt.getTime() !== startsAt.getTime()) {
        await run(tx, 'UPDATE registrations SET checked_in_at = NULL WHERE tournament_id = ?', [id]);
      }
      await saveStages(tx, id, values.stages);
    }));
  });

  router.delete('/tournaments/:slug', async (req, res) => {
    const user = await requireUser(db, req);
    const slug = slugParam(req);
    const { ownerId } = await find(db, slug, user);
    if (ownerId !== user.id) throw notOwner();
    const { affectedRows } = await run(db,
      "DELETE FROM tournaments WHERE slug = ? AND status IN ('draft', 'published')", [slug]);
    if (affectedRows === 0) throw new HttpError(409, 'ALREADY_STARTED', 'Turniej już wystartował.');
    res.status(204).end();
  });

  router.post('/tournaments/:slug/publish', notBanned(db), async (req, res) => {
    res.json(await edit(req, 'organizer', async (tx, { id, status, inviteOnly, registrationEndsAt }) => {
      if (status === 'published') return;
      if (!inviteOnly && registrationEndsAt.getTime() <= Date.now()) {
        throw new HttpError(409, 'DEADLINE_PASSED', 'Termin zapisów już minął. Ustaw późniejszy.');
      }
      await run(tx, "UPDATE tournaments SET status = 'published' WHERE id = ?", [id]);
    }));
  });

  // Ponowne otwarcie to po prostu późniejszy termin w ustawieniach.
  router.post('/tournaments/:slug/close-registration', async (req, res) => {
    res.json(await edit(req, 'organizer', async (tx, { id, registrationOpen }) => {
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
        throw new HttpError(409, 'REGISTRATION_CLOSED', tournament.inviteOnly
          ? 'Do tego turnieju drużyny zaprasza organizator.' : 'Zapisy do tego turnieju są zamknięte.');
      }
      const existing = await rows(tx,
        'SELECT id FROM registrations WHERE tournament_id = ? AND team_id = ?', [tournament.id, teamId]);
      if (existing.length > 0) {
        throw new HttpError(409, 'ALREADY_REGISTERED', 'Ta drużyna została już zgłoszona.');
      }
      const { insertId } = await run(tx,
        'INSERT INTO registrations (tournament_id, team_id) VALUES (?, ?)', [tournament.id, teamId]);
      await copyRoster(tx, tournament.id, insertId, teamId);
      await notify(tx, tournament.id, 'signup', 'staff', { team: insertId, except: user.id });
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
    res.json(await edit(req, 'organizer', async (tx, tournament, user) => {
      const registration = await findRegistration(tx, req, tournament.id);
      if (registration.status === status) return;
      if (status === 'rejected') {
        // Zwalnia graczy, żeby mogli wystąpić w innej drużynie.
        await run(tx, 'DELETE FROM registration_players WHERE registration_id = ?', [registration.id]);
        await run(tx, "UPDATE registrations SET status = 'rejected', seed = NULL, checked_in_at = NULL WHERE id = ?", [registration.id]);
        await notify(tx, tournament.id, 'rejected', { captains: [registration.id] }, { team: registration.id, except: user.id });
        return;
      }
      await accept(tx, tournament, registration, user);
    }));
  });

  // Kapitan potwierdza w swoim oknie, a organizator może to zrobić za niego w każdej chwili.
  router.put('/tournaments/:slug/registrations/:registrationId/check-in', async (req, res) => {
    const checkedIn: unknown = req.body?.checkedIn;
    if (typeof checkedIn !== 'boolean') throw invalid('Nieznana decyzja.');
    res.json(await edit(req, 'anyone', async (tx, tournament, user) => {
      const registration = await findRegistration(tx, req, tournament.id);
      if (!tournament.organizerIds.includes(user.id)) {
        requireCaptain(registration.captainId, user);
        if (!checkInOpen(tournament)) {
          throw new HttpError(409, 'CHECK_IN_CLOSED', 'Obecność można potwierdzić dopiero tuż przed startem.');
        }
      }
      if (tournament.status !== 'published' || registration.status !== 'accepted') {
        throw new HttpError(409, 'NOT_ACCEPTED', 'Obecność potwierdzają tylko drużyny przyjęte do turnieju.');
      }
      await run(tx, `UPDATE registrations SET checked_in_at = ${checkedIn ? 'UTC_TIMESTAMP()' : 'NULL'} WHERE id = ?`, [registration.id]);
    }));
  });

  router.put('/tournaments/:slug/seeds', async (req, res) => {
    const order: unknown = req.body?.registrationIds;
    res.json(await edit(req, 'organizer', async (tx, { id }) => {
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
