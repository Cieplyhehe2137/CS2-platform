import { placesOf } from '../engine/index.ts';
import type { Match, Place } from '../engine/index.ts';
import { playOrder } from '../shared/play.ts';
import { rows } from './db.ts';
import type { Db } from './db.ts';
import { isStageFinished, loadStages, matchesOf } from './play-state.ts';
import { loadOfficial } from './stats-api.ts';
import type { FullRow } from './stats-api.ts';

/** Co wynika ze stanu turnieju. Drużyny są tu tylko z numeru zgłoszenia, a gracze z numeru konta. */
export interface Outcome {
  teams: number;
  results: Map<number, { place: Place | null; won: number; lost: number }>;
  /** Zakończone, od ostatniego. */
  matches: Match[];
  /** Oficjalne mapy z serwera CS2. */
  maps: FullRow[];
}

const MAX_CACHED = 1000;
const cache = new WeakMap<Db, Map<number, { signature: string; outcome: Outcome }>>();

async function compute(db: Db, tournamentId: number): Promise<Outcome> {
  const stages = await loadStages(db, tournamentId);
  const states = stages.flatMap(({ state }) => (state ? [state] : []));
  const places = states.length === stages.length && states.every(isStageFinished) ? placesOf(states) : null;
  const matches = states.flatMap((state) => matchesOf(state)
    .filter((match) => match.status === 'finished')
    .toSorted((a, b) => playOrder(a) - playOrder(b))).toReversed();
  const count = (team: string, key: 'winner' | 'loser') => matches.filter((match) => match[key] === team).length;
  const teams = new Set([...states[0]?.teams ?? [], ...stages.flatMap(({ joiners }) => joiners)]);
  return {
    teams: teams.size,
    results: new Map([...teams].map((team) => [Number(team), {
      place: places?.get(team) ?? null, won: count(team, 'winner'), lost: count(team, 'loser'),
    }])),
    matches,
    maps: await loadOfficial(db, tournamentId, stages),
  };
}

/**
 * Wyniki turniejów, liczone od nowa tylko po zmianie. Suma kontrolna pochodzi z bazy,
 * więc działa też przy kilku procesach i po każdej korekcie wyniku.
 */
export async function loadOutcomes(db: Db, ids: readonly number[]): Promise<Map<number, Outcome>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const marks = unique.map(() => '?').join();
  const [states, stats] = await Promise.all([
    rows<{ id: number; signature: string }>(db, `
      SELECT tournament_id AS id, GROUP_CONCAT(IFNULL(MD5(state), '-') ORDER BY position) AS signature
      FROM stages WHERE tournament_id IN (${marks}) GROUP BY tournament_id`, unique),
    rows<{ id: number; signature: string }>(db, `
      SELECT s.tournament_id AS id, CONCAT(COUNT(*), '/', SUM(CRC32(CONCAT_WS('/',
        m.stage_id, m.match_key, m.map_index, m.map, m.score_a, m.score_b, MD5(m.players))))) AS signature
      FROM map_stats m JOIN stages s ON s.id = m.stage_id WHERE s.tournament_id IN (${marks}) GROUP BY s.tournament_id`, unique),
  ]);
  const maps = new Map(stats.map(({ id, signature }) => [id, signature]));
  const known = cache.get(db) ?? new Map<number, { signature: string; outcome: Outcome }>();
  cache.set(db, known);
  const found = await Promise.all(states.map(async ({ id, signature: state }) => {
    const signature = `${state} ${maps.get(id) ?? ''}`;
    const cached = known.get(id);
    if (cached?.signature === signature) return [id, cached.outcome] as const;
    const outcome = await compute(db, id);
    known.set(id, { signature, outcome });
    if (known.size > MAX_CACHED) known.delete(known.keys().next().value!);
    return [id, outcome] as const;
  }));
  return new Map(found);
}
