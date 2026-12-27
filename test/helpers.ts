import assert from 'node:assert/strict';
import { createDoubleElimination, createNextStage, createSingleElimination, EngineError } from '../src/engine/index.ts';
import type {
  BestOf, BracketState, EngineErrorCode, MatchResult, QualifierState, Side, SingleEliminationOptions, SingleEliminationState,
} from '../src/engine/index.ts';

export const teams = (count: number) => Array.from({ length: count }, (_, i) => `T${i + 1}`);

type PlayoffOptions<Format> = Partial<SingleEliminationOptions> & { format?: Format };
/** Drabinka z awansujących; `teams` to własne rozstawienie organizatora. */
export function createPlayoffs(qualifier: QualifierState, options?: PlayoffOptions<'single_elimination'>): SingleEliminationState;
export function createPlayoffs(qualifier: QualifierState, options: PlayoffOptions<BracketState['format']>): BracketState;
export function createPlayoffs(qualifier: QualifierState, options: PlayoffOptions<BracketState['format']> = {}): BracketState {
  const { format = 'single_elimination', teams: order, ...rest } = options;
  const create = format === 'double_elimination' ? createDoubleElimination : createSingleElimination;
  return createNextStage(qualifier, { format }, (qualified): BracketState => create({ ...rest, teams: qualified }), order && [...order]);
}

export function win(side: Side, bestOf: BestOf = 1): MatchResult {
  const map = side === 'A' ? { a: 13, b: 7 } : { a: 7, b: 13 };
  return { kind: 'played', maps: Array.from({ length: (bestOf + 1) / 2 }, () => map) };
}

export function throwsCode(run: () => unknown, code: EngineErrorCode, matchIds?: string[]) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof EngineError, String(error));
    assert.equal(error.code, code);
    if (matchIds) assert.deepEqual(error.matchIds, matchIds);
    return true;
  });
}

/** Powtarzalny generator, żeby losowy test dał się odtworzyć z numeru ziarna. */
export function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
