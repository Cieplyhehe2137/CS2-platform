import { Router } from 'express';
import { DELETED_NICK } from '../shared/api.ts';
import { addLines } from '../shared/stats.ts';
import type { MatchStats, PlayerStats, StatLine, TeamStats, TournamentStats } from '../shared/stats.ts';
import { currentUser } from './auth.ts';
import { fromJson, rows } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { HttpError, idParam } from './http.ts';
import { loadStages, matchesOf } from './play-state.ts';
import type { Stage } from './play-state.ts';
import { isOfficial, isShown } from './player-stats.ts';
import type { MapPlayer, StatsRow } from './player-stats.ts';
import { slugParam, tournamentAccess } from './tournament-access.ts';

export interface FullRow extends StatsRow { teamA: number; teamB: number; players: MapPlayer[] }

async function loadFull(db: Queryable, where: string, params: (string | number)[]): Promise<FullRow[]> {
  const found = await rows<FullRow>(db, `
    SELECT m.stage_id AS stageId, m.match_key AS matchKey, m.map_index AS mapIndex, m.map,
           m.score_a AS scoreA, m.score_b AS scoreB, m.team_a AS teamA, m.team_b AS teamB, m.players
    FROM map_stats m ${where} ORDER BY m.stage_id, m.match_key, m.map_index`, params);
  return found.map((row) => ({ ...row, players: fromJson(row.players) }));
}

const official = (stages: Pick<Stage, 'id' | 'state'>[], found: FullRow[]): FullRow[] => {
  const matches = new Map(stages.flatMap(({ id, state }) =>
    (state ? matchesOf(state) : []).map((match) => [`${id}/${match.id}`, match] as const)));
  return found.filter((row) => {
    const match = matches.get(`${row.stageId}/${row.matchKey}`);
    return match !== undefined && isOfficial(match, row);
  });
};

/** Mapy z turnieju zgodne z oficjalnymi wynikami. */
export const loadOfficial = async (db: Queryable, tournamentId: number, stages: Pick<Stage, 'id' | 'state'>[]): Promise<FullRow[]> =>
  official(stages, await loadFull(db, 'JOIN stages s ON s.id = m.stage_id WHERE s.tournament_id = ?', [tournamentId]));

async function nicksOf(db: Queryable, ids: number[]): Promise<(id: number) => string> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return () => DELETED_NICK;
  const people = await rows<{ id: number; nick: string }>(db,
    `SELECT id, nick FROM users WHERE id IN (${unique.map(() => '?').join()})`, unique);
  const nicks = new Map(people.map(({ id, nick }) => [id, nick]));
  return (id) => nicks.get(id) ?? DELETED_NICK;
}

/** Sumuje mapy po graczu i drużynie. */
export function totals(found: FullRow[]) {
  const sums = new Map<string, { id: number; team: number; maps: number; line: StatLine }>();
  for (const { players, teamA, teamB } of found) {
    for (const { id, side, ...line } of players) {
      const team = side === 'A' ? teamA : teamB;
      const before = sums.get(`${id}/${team}`);
      sums.set(`${id}/${team}`, { id, team, maps: (before?.maps ?? 0) + 1, line: before ? addLines(before.line, line) : line });
    }
  }
  return [...sums.values()];
}

/** Ten sam gracz z kilku drużyn i turniejów to jeden wiersz. */
export function mergeLines(found: ReturnType<typeof totals>): Omit<PlayerStats, 'nick'>[] {
  const players = new Map<number, Omit<PlayerStats, 'nick'>>();
  for (const { id, maps, line } of found) {
    const before = players.get(id);
    players.set(id, { id, maps: (before?.maps ?? 0) + maps, ...(before ? addLines(before, line) : line) });
  }
  return [...players.values()];
}

/** Bilans na mapach, od najczęściej granej. `isA` mówi, po której stronie byliśmy. */
export function mapRecord(found: FullRow[], isA: (row: FullRow) => boolean) {
  const maps = new Map<string, { map: string; won: number; lost: number }>();
  for (const row of found) {
    const entry = maps.get(row.map) ?? { map: row.map, won: 0, lost: 0 };
    if (isA(row) === row.scoreA > row.scoreB) entry.won++;
    else entry.lost++;
    maps.set(row.map, entry);
  }
  return [...maps.values()].sort((a, b) => b.won + b.lost - a.won - a.lost || a.map.localeCompare(b.map, 'pl'));
}

export function statsRouter(db: Db): Router {
  const router = Router();
  const { find } = tournamentAccess(db);

  router.get('/tournaments/:slug/stats', async (req, res) => {
    const { id } = await find(db, slugParam(req), await currentUser(db, req));
    const found = await loadOfficial(db, id, await loadStages(db, id));
    const sums = totals(found);
    const nick = await nicksOf(db, sums.map((entry) => entry.id));
    res.json({
      players: sums.map(({ id: player, team, maps, line }) => ({ id: player, nick: nick(player), team, maps, ...line })),
    } satisfies TournamentStats);
  });

  router.get('/tournaments/:slug/stages/:position/matches/:key/stats', async (req, res) => {
    const { id } = await find(db, slugParam(req), await currentUser(db, req));
    const stage = (await loadStages(db, id)).find((entry) => String(entry.position) === req.params.position);
    const match = stage?.state && matchesOf(stage.state).find((entry) => entry.id === req.params.key);
    if (!stage || !match) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego meczu.');
    const found = (await loadFull(db, 'WHERE m.stage_id = ? AND m.match_key = ?', [stage.id, match.id]))
      .filter((row) => isShown(match, row));
    const nick = await nicksOf(db, found.flatMap((row) => row.players.map((player) => player.id)));
    res.json({
      maps: found.map(({ map, players }) => ({
        map, players: players.map((player) => ({ ...player, nick: nick(player.id), maps: 1 })),
      })),
    } satisfies MatchStats);
  });

  router.get('/teams/:id/stats', async (req, res) => {
    const teamId = idParam(req, 'id');
    const registrations = new Set((await rows<{ id: number }>(db, 'SELECT id FROM registrations WHERE team_id = ?', [teamId]))
      .map((entry) => entry.id));
    const stages = await rows<Pick<Stage, 'id' | 'state'>>(db, `
      SELECT s.id, s.state FROM stages s JOIN registrations r ON r.tournament_id = s.tournament_id WHERE r.team_id = ?`, [teamId]);
    const found = official(stages.map(({ id, state }) => ({ id, state: fromJson(state) })), await loadFull(db, `
      JOIN stages s ON s.id = m.stage_id JOIN registrations r ON r.tournament_id = s.tournament_id
      WHERE r.team_id = ? AND r.id IN (m.team_a, m.team_b)`, [teamId]));
    const players = mergeLines(totals(found).filter(({ team }) => registrations.has(team)));
    const nick = await nicksOf(db, players.map(({ id }) => id));
    res.json({
      players: players.map((player) => ({ ...player, nick: nick(player.id) })),
      maps: mapRecord(found, ({ teamA }) => registrations.has(teamA)),
    } satisfies TeamStats);
  });

  return router;
}
