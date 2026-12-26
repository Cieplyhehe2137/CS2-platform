import type { BestOf, Side } from '../engine/match.ts';

export type StartingSide = 'CT' | 'T';
type StepType = 'ban' | 'pick' | 'side';

/** Zapisany ruch: mapa przy banie i wyborze, strona startowa przy `side`. */
export type VetoMove = string;

export interface VetoStep {
  team: Side;
  type: StepType;
  map: string;
  /** Tylko przy `side`: strona, po której zaczyna `team`. */
  start?: StartingSide;
}

export interface VetoMap {
  map: string;
  /** Kto ją wybrał; null to mapa, która została. */
  pickedBy: Side | null;
  /** Kto zaczyna w CT; null, dopóki nie wybrano, albo gdy rozstrzyga nożówka. */
  startsCt: Side | null;
}

export interface Veto {
  steps: VetoStep[];
  /** null, gdy veto się skończyło. `map` jest znana tylko przy wyborze strony. */
  next: { team: Side; type: StepType; map: string | null } | null;
  /** Mapy, których nikt jeszcze nie ruszył. */
  available: string[];
  /** Mapy meczu w kolejności grania. */
  maps: VetoMap[];
}

export const POOL_SIZE = 7;

// 1 to drużyna zaczynająca. Kolejność jak na Majorach, liczona dla siedmiu map.
const ORDER: Record<BestOf, [1 | 2, StepType][]> = {
  1: [[1, 'ban'], [1, 'ban'], [2, 'ban'], [2, 'ban'], [2, 'ban'], [1, 'ban'], [2, 'side']],
  5: [
    [1, 'ban'], [2, 'ban'], [1, 'pick'], [2, 'side'], [2, 'pick'], [1, 'side'],
    [1, 'pick'], [2, 'side'], [2, 'pick'], [1, 'side'],
  ],
  3: [[1, 'ban'], [2, 'ban'], [1, 'pick'], [2, 'side'], [2, 'pick'], [1, 'side'], [2, 'ban'], [1, 'ban']],
};

const other = (side: Side): Side => (side === 'A' ? 'B' : 'A');

/** Odtwarza veto z ruchów. Zwraca null, gdy któryś ruch jest niedozwolony. */
export function readVeto(bestOf: BestOf, pool: readonly string[], first: Side, moves: readonly VetoMove[]): Veto | null {
  const order = ORDER[bestOf];
  if (pool.length !== POOL_SIZE || moves.length > order.length) return null;
  const steps: VetoStep[] = [];
  const maps: VetoMap[] = [];
  let available = [...pool];
  const teamOf = (number: 1 | 2) => (number === 1 ? first : other(first));
  // W BO5 mapa, która została, trafia na listę jeszcze przed wyborem strony na ostatniej wybranej.
  const sideTarget = () => maps.find((entry) => entry.pickedBy && !entry.startsCt) ?? maps.at(-1)!;
  // Ostatnia nietknięta mapa trafia do meczu sama.
  const settle = () => {
    if (available.length === 1) {
      maps.push({ map: available[0]!, pickedBy: null, startsCt: null });
      available = [];
    }
  };

  for (const [index, move] of moves.entries()) {
    const [number, type] = order[index]!;
    const team = teamOf(number);
    if (type === 'side') {
      if (move !== 'CT' && move !== 'T') return null;
      const target = sideTarget();
      target.startsCt = move === 'CT' ? team : other(team);
      steps.push({ team, type, map: target.map, start: move });
      continue;
    }
    if (!available.includes(move)) return null;
    available = available.filter((map) => map !== move);
    if (type === 'pick') maps.push({ map: move, pickedBy: team, startsCt: null });
    steps.push({ team, type, map: move });
    settle();
  }
  const upcoming = order[moves.length];
  return {
    steps,
    available,
    maps,
    next: upcoming
      ? { team: teamOf(upcoming[0]), type: upcoming[1], map: upcoming[1] === 'side' ? sideTarget().map : null }
      : null,
  };
}
