import type { PoolConnection } from 'mysql2/promise';
import type { Match, Side } from '../engine/index.ts';
import { STAT_KEYS } from '../shared/stats.ts';
import type { StatLine } from '../shared/stats.ts';
import { fromJson, rows, run } from './db.ts';
import type { Queryable } from './db.ts';

const MAX_VALUE = 100_000;
const MAX_ROUNDS = 200;
/** Nazwy pól w MatchZy, w kolejności STAT_KEYS bez rund. */
const FIELDS = ['kills', 'deaths', 'assists', 'damage', 'headshot_kills', '2k', '3k', '4k', '5k'];

/** Gracz po rundzie: id konta, strona i liczby od początku mapy, w kolejności FIELDS. */
export type Snapshot = [user: number, side: Side, ...values: number[]];
/** Stany po kolejnych rundach; null to zgubione zdarzenie. */
export type Snapshots = (Snapshot[] | null)[];
export type MapPlayer = StatLine & { id: number; side: Side };
export type Roster = Map<string, { id: number; side: Side }>;

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_VALUE;

/** Gracze ze zdarzenia. Liczą się tylko osoby ze składów, a stronę bierzemy ze zgłoszenia. */
export function readSnapshot(event: Record<string, unknown>, roster: Roster): Snapshot[] {
  const found = new Map<number, Snapshot>();
  for (const team of [event.team1, event.team2]) {
    const players = (team as { players?: unknown } | null)?.players;
    for (const player of Array.isArray(players) ? players : []) {
      const known = roster.get(String(player?.steamid));
      const values: unknown[] = FIELDS.map((field) => player?.stats?.[field]);
      if (known && values.every(isCount)) found.set(known.id, [known.id, known.side, ...values]);
    }
  }
  return [...found.values()];
}

/** Dopisuje stan po rundzie numer `played`. Runda wcześniejsza niż znane znaczy, że mapę cofnięto. */
export const withRound = (rounds: Snapshots, played: number, players: Snapshot[]): Snapshots =>
  Array.from({ length: played }, (_, i) => (i === played - 1 ? (players.length > 0 ? players : null) : rounds[i] ?? null));

/**
 * Suma mapy. Serwer podaje tylko obecnych, więc kto wyszedł, zostaje z ostatnim znanym stanem,
 * a rund liczymy mu tyle, na ilu był.
 */
export function summarize(rounds: Snapshots): MapPlayer[] {
  const last = new Map<number, Snapshot>();
  for (const players of rounds) for (const player of players ?? []) last.set(player[0], player);
  return [...last.values()].map(([id, side, ...values]) => {
    const missed = rounds.filter((players) => players !== null && !players.some((player) => player[0] === id)).length;
    const numbers = [rounds.length - missed, ...values];
    const line = Object.fromEntries(STAT_KEYS.map((key, index) => [key, numbers[index]])) as unknown as StatLine;
    return { id, side, ...line };
  });
}

export async function deleteStats(tx: PoolConnection, stageId: number, matchKey: string): Promise<void> {
  await run(tx, 'DELETE FROM map_stats WHERE stage_id = ? AND match_key = ?', [stageId, matchKey]);
}

export async function saveRoundStats(
  tx: PoolConnection, stageId: number, match: Match, map: { index: number; name: string }, event: Record<string, unknown>,
): Promise<void> {
  const [a, b] = [event.team1, event.team2].map((team) => (team as { score?: unknown } | null)?.score);
  if (!isCount(a) || !isCount(b) || a + b === 0 || a + b > MAX_ROUNDS) return;
  const people = await rows<{ steamId: string; id: number; registrationId: number }>(tx, `
    SELECT u.steam_id AS steamId, u.id, p.registration_id AS registrationId
    FROM registration_players p JOIN users u ON u.id = p.user_id WHERE p.registration_id IN (?, ?)`,
  [Number(match.teamA), Number(match.teamB)]);
  const roster: Roster = new Map(people.map(({ steamId, id, registrationId }) =>
    [steamId, { id, side: String(registrationId) === match.teamA ? 'A' : 'B' }]));
  const players = readSnapshot(event, roster);
  const [saved] = await rows<{ rounds: Snapshots | string }>(tx,
    'SELECT rounds FROM map_stats WHERE stage_id = ? AND match_key = ? AND map_index = ?', [stageId, match.id, map.index]);
  if (!saved && players.length === 0) return;
  const rounds = withRound(saved ? fromJson(saved.rounds) : [], a + b, players);
  await run(tx, `
    REPLACE INTO map_stats (stage_id, match_key, map_index, team_a, team_b, map, score_a, score_b, players, rounds)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [stageId, match.id, map.index, Number(match.teamA), Number(match.teamB), map.name, a, b,
    JSON.stringify(summarize(rounds)), JSON.stringify(rounds)]);
}

/** Po cofnięciu mapy statystyki wracają do stanu po rundzie `round`. */
export async function restoreStats(tx: PoolConnection, stageId: number, matchKey: string, mapIndex: number, round: number): Promise<void> {
  await run(tx, 'DELETE FROM map_stats WHERE stage_id = ? AND match_key = ? AND map_index > ?', [stageId, matchKey, mapIndex]);
  const [saved] = await rows<{ rounds: Snapshots | string }>(tx,
    'SELECT rounds FROM map_stats WHERE stage_id = ? AND match_key = ? AND map_index = ?', [stageId, matchKey, mapIndex]);
  if (!saved) return;
  const rounds = fromJson(saved.rounds).slice(0, round);
  // Wynik poda następna runda, a do tego czasu ta mapa nie pasuje do żadnego wyniku.
  await run(tx, `UPDATE map_stats SET score_a = 0, score_b = 0, players = ?, rounds = ?
    WHERE stage_id = ? AND match_key = ? AND map_index = ?`,
  [JSON.stringify(summarize(rounds)), JSON.stringify(rounds), stageId, matchKey, mapIndex]);
}

export interface StatsRow {
  stageId: number;
  matchKey: string;
  mapIndex: number;
  map: string;
  scoreA: number;
  scoreB: number;
}

export const loadStatsRows = (db: Queryable, stageId: number): Promise<StatsRow[]> => rows<StatsRow>(db, `
  SELECT stage_id AS stageId, match_key AS matchKey, map_index AS mapIndex, map, score_a AS scoreA, score_b AS scoreB
  FROM map_stats WHERE stage_id = ?`, [stageId]);

/**
 * Po meczu liczą się tylko mapy zgodne z oficjalnym wynikiem. Dzięki temu do rankingu nie wchodzą
 * mapy przerwane, rozegrane od nowa ani z meczu zakończonego walkowerem.
 */
export function isOfficial(match: Match, row: StatsRow): boolean {
  if (match.status !== 'finished' || match.result?.kind !== 'played') return false;
  const map = match.result.maps[row.mapIndex];
  return map?.map === row.map && map.a === row.scoreA && map.b === row.scoreB;
}

/** Czy przy meczu jest co pokazać: w trakcie wszystko, po meczu to, co oficjalne. */
export const isShown = (match: Match, row: StatsRow): boolean =>
  row.matchKey === match.id && (match.status === 'finished' ? isOfficial(match, row) : true);
