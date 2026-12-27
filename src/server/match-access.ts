import type { Request } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import { EngineError } from '../engine/index.ts';
import type { EngineErrorCode, Match, MatchAction, Side } from '../engine/index.ts';
import { groupName } from '../shared/play.ts';
import type { Tournament } from '../shared/tournament.ts';
import type { Veto, VetoMove } from '../shared/veto.ts';
import { audit } from './audit.ts';
import type { AuditDetails } from './audit.ts';
import type { User } from './auth.ts';
import { rows, run } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { HttpError } from './http.ts';
import { discordDate, notify, plain, tellDiscord } from './notify.ts';
import { loadGames, loadRooms, loadStages, loadVetoes, matchesOf, openReports, saveState, updateState, vetoOf } from './play-state.ts';
import type { Game, OpenReport, Room, Stage, StageState } from './play-state.ts';
import { tournamentAccess } from './tournament-access.ts';

export const MATCH = '/tournaments/:slug/stages/:stage/matches/:key';

const ENGINE_MESSAGES: Record<EngineErrorCode, string> = {
  INVALID_CONFIG: 'Lista drużyn nie pasuje do tej fazy.',
  INVALID_RESULT: 'Ten wynik nie rozstrzyga meczu.',
  INVALID_PAIRING: 'Każda drużyna musi zagrać raz, z rywalem o tym samym bilansie.',
  INVALID_STATE: 'Tego nie da się teraz zrobić. Odśwież stronę.',
  NOT_FOUND: 'Nie ma takiego meczu lub drużyny w tej fazie.',
  DEPENDENT_STARTED: 'Ta zmiana wpływa na mecze, które już ruszyły. Najpierw je zresetuj',
};

export interface MatchContext {
  tx: PoolConnection;
  user: User;
  tournamentId: number;
  captainDates: boolean;
  /** Organizator albo sędzia, który nie gra w tym meczu. */
  canJudge: boolean;
  stages: Stage[];
  stage: Stage;
  state: StageState;
  match: Match;
  report: OpenReport | undefined;
  room: Room | undefined;
  game: Game | undefined;
  mapPool: string[] | null;
  veto: Veto | null;
  moves: VetoMove[];
  /** Strona, której kapitanem jest zalogowany gracz. */
  mySide: () => Promise<Side>;
  apply: (action: MatchAction) => Promise<void>;
  log: (action: string, details?: AuditDetails) => Promise<void>;
}

/** Termin zastępuje wcześniejszy i kończy rozmowę kapitanów o nim. */
export async function setSchedule(
  tx: PoolConnection, tournamentId: number, actor: User, stage: Stage, match: Match, scheduledAt: Date | null,
) {
  const [before] = await rows<{ at: Date }>(tx,
    'SELECT scheduled_at AS at FROM match_schedule WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);
  if (scheduledAt) {
    await run(tx, 'REPLACE INTO match_schedule (stage_id, match_key, scheduled_at) VALUES (?, ?, ?)', [stage.id, match.id, scheduledAt]);
  } else {
    await run(tx, 'DELETE FROM match_schedule WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);
  }
  await run(tx, 'UPDATE match_rooms SET proposal_side = NULL, proposal_at = NULL WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);

  // W meczu bez pary nie ma jeszcze kogo powiadomić.
  if (before?.at.getTime() === scheduledAt?.getTime() || match.teamA === null || match.teamB === null) return;
  await notify(tx, tournamentId, scheduledAt ? 'date' : 'date_off', { squads: [Number(match.teamA), Number(match.teamB)] },
    { stageId: stage.id, match, at: scheduledAt, except: actor.id });
  const [a, b] = (await teamNames(tx, [match.teamA, match.teamB])).map((name) => `**${plain(name)}**`);
  await tellDiscord(tx, tournamentId, scheduledAt
    ? `${before ? 'Nowy termin' : 'Termin'}: ${a} – ${b}, ${discordDate(scheduledAt)}` : `Termin odwołany: ${a} – ${b}`);
}

// Po resecie i po zmianie veta drużyny potwierdzają gotowość od nowa.
export const clearReady = (tx: PoolConnection, stage: Stage, match: Match) =>
  run(tx, 'UPDATE match_rooms SET ready_a = FALSE, ready_b = FALSE WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);

/** Dopisuje dane do meczu, w którym znamy już obie drużyny i który się nie skończył. */
export async function saveRoom({ tx, stage, match }: MatchContext, values: Record<string, string | number | boolean | Date | null>) {
  if (match.status !== 'ready' && match.status !== 'live') {
    throw new HttpError(409, 'INVALID_STATE', 'W tym meczu nie można tego teraz zmienić.');
  }
  // Nazwy kolumn pochodzą tylko z kodu, nigdy z żądania.
  const columns = Object.keys(values);
  await run(tx, `INSERT INTO match_rooms (stage_id, match_key, team_a, team_b, ${columns.join(', ')})
    VALUES (?, ?, ?, ?, ${columns.map(() => '?').join(', ')})
    ON DUPLICATE KEY UPDATE ${columns.map((column) => `${column} = VALUES(${column})`).join(', ')}`,
  [stage.id, match.id, Number(match.teamA), Number(match.teamB), ...Object.values(values)]);
}

export async function teamNames(tx: PoolConnection, ids: (string | null)[]): Promise<string[]> {
  const names: string[] = [];
  for (const id of ids) {
    const [team] = await rows<{ name: string }>(tx,
      'SELECT t.name FROM registrations r JOIN teams t ON t.id = r.team_id WHERE r.id = ?', [Number(id)]);
    if (team) names.push(team.name);
  }
  return names;
}

/** Zmiany w meczach pod blokadą turnieju, ze sprawdzeniem, kto może je zrobić. */
export function matchAccess(db: Db) {
  const { edit } = tournamentAccess(db);

  const log = (tx: PoolConnection, tournamentId: number, user: User, action: string, details: AuditDetails) =>
    audit(tx, tournamentId, user.id, action, details);

  const isJudge = async (source: Queryable, tournamentId: number, userId: number) =>
    (await rows(source, 'SELECT user_id FROM tournament_judges WHERE tournament_id = ? AND user_id = ?', [tournamentId, userId])).length > 0;

  /** Czy ktoś gra w jednej z drużyn meczu albo jest jej kapitanem. */
  const playsIn = async (tx: PoolConnection, { teamA, teamB }: Match, userId: number) => (await rows(tx, `
    SELECT r.id FROM registrations r JOIN teams t ON t.id = r.team_id
    WHERE r.id IN (?, ?) AND (t.captain_id = ? OR EXISTS (
      SELECT 1 FROM registration_players p WHERE p.registration_id = r.id AND p.user_id = ?))`,
  [Number(teamA), Number(teamB), userId, userId])).length > 0;

  /** `edit`, które tłumaczy błędy silnika i nazywa mecze blokujące zmianę. */
  async function play(...args: Parameters<typeof edit>): Promise<Tournament> {
    try {
      return await edit(...args);
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      const status = error.code.startsWith('INVALID_') && error.code !== 'INVALID_STATE' ? 400
        : error.code === 'NOT_FOUND' ? 404 : 409;
      let message = ENGINE_MESSAGES[error.code];
      if (error.code === 'DEPENDENT_STARTED') message += `: ${error.matchIds.map(matchLabel).join(', ')}.`;
      throw new HttpError(status, error.code, message);
    }
  }
  const matchLabel = (key: string) =>
    key.replace(/^g(\d+)/, (_, group) => `${groupName(Number(group))}, `)
      .replace(/^l/, 'drabinka przegranych, r').replace(/r(\d+)m(\d+)$/, 'runda $1, mecz $2').replace('final', 'wielki finał').replace('third', 'mecz o 3. miejsce');

  const onMatch = (req: Request, access: 'judge' | 'anyone', work: (context: MatchContext) => Promise<void>) =>
    play(req, 'anyone', async (tx, tournament, user) => {
      const isOrganizer = tournament.organizerIds.includes(user.id);
      const judge = isOrganizer || await isJudge(tx, tournament.id, user.id);
      if (access === 'judge' && !judge) {
        throw new HttpError(403, 'NOT_JUDGE', 'Mogą to zrobić tylko organizator i sędziowie tego turnieju.');
      }
      const stages = await loadStages(tx, tournament.id);
      const stage = stages.find((candidate) => String(candidate.position) === req.params.stage);
      const state = stage?.state;
      const match = state && matchesOf(state).find((candidate) => candidate.id === req.params.key);
      if (!stage || !state || !match) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego meczu.');
      const canJudge = isOrganizer || (judge && !await playsIn(tx, match, user.id));
      if (access === 'judge' && !canJudge) {
        throw new HttpError(403, 'OWN_MATCH', 'Nie możesz sędziować meczu swojej drużyny.');
      }
      const report = (await openReports(tx, stage.id)).find((candidate) => candidate.matchKey === match.id);
      const moves = (await loadVetoes(tx, stage.id)).find((entry) => entry.matchKey === match.id)?.moves;
      await work({
        tx, user, stages, stage, state, match, report,
        canJudge,
        veto: vetoOf(state, match, tournament.mapPool, moves),
        moves: moves ?? [],
        room: (await loadRooms(tx, stage.id)).find((entry) => entry.matchKey === match.id),
        game: (await loadGames(tx, stage.id)).find((entry) => entry.matchKey === match.id),
        mapPool: tournament.mapPool,
        tournamentId: tournament.id,
        captainDates: tournament.captainDates === 1,
        mySide: async () => {
          const captains = await rows<{ id: number }>(tx, `
            SELECT r.id FROM registrations r JOIN teams t ON t.id = r.team_id
            WHERE r.tournament_id = ? AND t.captain_id = ?`, [tournament.id, user.id]);
          const mine = (team: string | null) => captains.some((entry) => String(entry.id) === team);
          if (mine(match.teamA)) return 'A';
          if (mine(match.teamB)) return 'B';
          throw new HttpError(403, 'NOT_CAPTAIN', 'Tylko kapitanowie drużyn z tego meczu mogą to zrobić.');
        },
        apply: (action) => saveState(tx, tournament.id, stages, stage, updateState(state, match.id, action)),
        log: async (action, details = {}) => {
          await log(tx, tournament.id, user, action, {
            stage: stage.position, match: match.id, teams: await teamNames(tx, [match.teamA, match.teamB]), ...details,
          });
        },
      });
    }, 'play');

  return { play, onMatch, isJudge, log };
}
