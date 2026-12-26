import type { BestOf, MatchResult } from '../engine/index.ts';
import { winningSide } from '../engine/index.ts';
import { isPossibleScore } from '../shared/cs2.ts';
import type { GameView } from '../shared/play.ts';

type Score = [a: number, b: number];

/** Wyniki po kolejnych rundach: `rounds[2]` to stan po trzech. Dziura to zgubione zdarzenie. */
export interface GameMap {
  rounds: (Score | null)[];
}

export interface GameState {
  phase: 'loading' | 'loaded' | 'live' | 'ended';
  paused: number;
  maps: GameMap[];
}

/** Zdarzenia MatchZy, które coś tu zmieniają. Resztę, np. zabójstwa, pomijamy. */
export const GAME_EVENTS = ['going_live', 'round_end', 'map_result', 'series_end', 'backup_loaded', 'game_paused', 'game_unpaused'];

const MAX_MAPS = 5;
const MAX_ROUNDS = 200;

const integer = (value: unknown, max: number) =>
  (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null);

const lastScore = ({ rounds }: GameMap): Score | null => rounds.findLast((score) => score !== null) ?? null;

export function restoreTo(maps: GameMap[], index: number, round: number): GameMap[] {
  return maps.slice(0, index + 1).map((map, i) => (i === index ? { rounds: map.rounds.slice(0, round) } : map));
}

/** Nowy stan po zdarzeniu z serwera. Dane są z zewnątrz, więc nic w nich nie jest pewne. */
export function applyEvent(state: GameState, event: Record<string, unknown>): GameState {
  const index = integer(event.map_number, MAX_MAPS - 1);
  switch (event.event) {
    case 'going_live':
      return { ...state, phase: 'live', paused: 0 };
    case 'game_paused':
      return { ...state, paused: 1 };
    case 'game_unpaused':
      return { ...state, paused: 0 };
    case 'series_end':
      return { ...state, phase: 'ended', paused: 0 };
    case 'backup_loaded': {
      const round = integer(event.round_number, MAX_ROUNDS);
      return index === null || round === null ? state : { ...state, maps: restoreTo(state.maps, index, round) };
    }
    case 'round_end':
    case 'map_result': {
      const score = (team: unknown) => integer((team as { score?: unknown } | null)?.score, MAX_ROUNDS);
      const a = score(event.team1);
      const b = score(event.team2);
      if (index === null || a === null || b === null) return state;
      const played = a + b;
      if (played > MAX_ROUNDS) return state;
      const maps = Array.from({ length: Math.max(state.maps.length, index + 1) }, (_, i) => state.maps[i] ?? { rounds: [] });
      // Runda, która wypadła wcześniej niż znane, znaczy, że mecz cofnięto.
      const rounds = Array.from({ length: played }, (_, i) => maps[index]!.rounds[i] ?? null);
      if (played > 0) rounds[played - 1] = [a, b];
      // Po mapie serwer wraca do rozgrzewki. Powtórzony wynik ostatniej rundy tego nie zmienia.
      const repeated = maps[index]!.rounds.length === played;
      maps[index] = { rounds };
      const phase = event.event === 'map_result' ? 'loaded' : repeated ? state.phase : 'live';
      return { ...state, phase: state.phase === 'ended' ? 'ended' : phase, maps };
    }
    default:
      return state;
  }
}

/** Wynik meczu, jeśli wynika z niego jasno, kto wygrał. Inaczej wpisuje go człowiek. */
export function gameResult(maps: GameMap[], names: readonly string[], bestOf: BestOf): MatchResult | null {
  const played = maps.map((map, index) => {
    const [a, b] = lastScore(map) ?? [0, 0];
    return { map: names[index] ?? '', a, b };
  });
  if (!played.every((score) => score.map !== '' && isPossibleScore(score))) return null;
  const result: MatchResult = { kind: 'played', maps: played };
  try {
    winningSide(result, bestOf);
    return result;
  } catch {
    return null;
  }
}

export function gameView(state: GameState, names: readonly string[], canJudge: boolean): GameView | null {
  if (state.phase === 'loading') return null;
  const current = state.maps.at(-1);
  return {
    phase: state.phase,
    paused: state.paused === 1,
    maps: state.maps.flatMap((map, index) => {
      const score = lastScore(map);
      return score ? [{ map: names[index] ?? `Mapa ${index + 1}`, a: score[0], b: score[1] }] : [];
    }),
    restorable: !canJudge || state.phase !== 'live' || !current ? [] : [
      { round: 0, a: 0, b: 0 },
      ...current.rounds.flatMap((score, index) => (score ? [{ round: index + 1, a: score[0], b: score[1] }] : [])),
    ],
  };
}
