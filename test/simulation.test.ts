import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPlayoffs, createSingleElimination, createSwiss, EngineError, isSwissFinished,
  proposeSwissRound, publishSwissRound, setSingleEliminationWithdrawal, setSwissWithdrawal,
  singleEliminationMatches, singleEliminationPodium, swissMatches, swissStandings,
  updateSingleElimination, updateSwiss,
} from '../src/engine/index.ts';
import type { Match, MatchAction, SingleEliminationState, SwissState } from '../src/engine/index.ts';
import { random, teams, win } from './helpers.ts';

type Rng = () => number;

/** Kroki, po których losowe psucie ustaje i turniej musi dać się dokończyć. */
const CHAOS_STEPS = 60;

function randomAction(match: Match, rng: Rng): MatchAction {
  const result = rng() < 0.1
    ? { kind: 'walkover', winner: rng() < 0.5 ? 'A' : 'B' } as const
    : win(rng() < 0.5 ? 'A' : 'B', match.bestOf);
  if (match.status === 'finished') {
    return rng() < 0.5 ? { type: 'correct', result } : { type: 'reset' };
  }
  return match.status === 'ready' && rng() < 0.3 ? { type: 'start' } : { type: 'report', result };
}

/** Odrzucona operacja jest w porządku, ale tylko jako EngineError i bez śladu w stanie. */
function attempt<S>(state: S, run: (state: S) => S): S {
  const snapshot = JSON.stringify(state);
  try {
    return run(state);
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    return state;
  } finally {
    assert.equal(JSON.stringify(state), snapshot, 'operacja zmieniła stan wejściowy');
  }
}

const pick = <T>(items: readonly T[], rng: Rng): T => items[Math.floor(rng() * items.length)]!;

function chaos<S extends { teams: string[]; withdrawn: string[] }>(
  state: S,
  matches: Match[],
  rng: Rng,
  update: (state: S, id: string, action: MatchAction) => S,
  withdraw: (state: S, team: string, out: boolean) => S,
): S {
  if (rng() < 0.05) {
    const team = pick(state.teams, rng);
    return attempt(state, (s) => withdraw(s, team, !s.withdrawn.includes(team)));
  }
  const match = pick(matches, rng);
  return match ? attempt(state, (s) => update(s, match.id, randomAction(match, rng))) : state;
}

function checkRecords(state: SwissState | SingleEliminationState, matches: Match[]) {
  for (const [id, record] of Object.entries(state.records)) {
    const match = matches.find((candidate) => candidate.id === id);
    assert.ok(match, `wynik bez meczu ${id}`);
    assert.deepEqual([record.teamA, record.teamB], [match.teamA, match.teamB]);
  }
}

function playSwiss(count: number, rng: Rng, chaosSteps: number) {
  let state = createSwiss({ teams: teams(count), decidingBestOf: 3 });
  let rematches = 0;
  for (let step = 0; step < chaosSteps || !isSwissFinished(state); step++) {
    assert.ok(step < 1000, 'turniej się nie kończy');
    const matches = swissMatches(state);
    const open = matches.filter((match) => match.status !== 'finished');
    if (open.length === 0 && !isSwissFinished(state)) {
      state = publishSwissRound(state, proposeSwissRound(state).pairs);
    } else if (step < chaosSteps) {
      state = chaos(state, matches, rng, updateSwiss, setSwissWithdrawal);
    } else {
      const match = open[0]!;
      state = updateSwiss(state, match.id, { type: 'report', result: win(rng() < 0.5 ? 'A' : 'B', match.bestOf) });
    }
    checkRecords(state, swissMatches(state));
  }
  const pairs = state.rounds.flat().map((pair) => pair.toSorted().join());
  rematches = pairs.length - new Set(pairs).size;

  const rows = swissStandings(state);
  assert.equal(rows.filter((row) => row.status === 'advanced').length, count / 2);
  assert.equal(rows.filter((row) => row.status === 'eliminated').length, count / 2);
  assert.ok(state.rounds.length <= 2 * state.target - 1);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
  return { state, rematches };
}

function playBracket(initial: SingleEliminationState, rng: Rng, chaosSteps: number) {
  let state = initial;
  for (let step = 0; step < chaosSteps || !singleEliminationPodium(state).finished; step++) {
    assert.ok(step < 1000, 'drabinka się nie kończy');
    const matches = singleEliminationMatches(state);
    if (step < chaosSteps) {
      state = chaos(state, matches, rng, updateSingleElimination, setSingleEliminationWithdrawal);
    } else {
      const match = matches.find((m) => m.status === 'ready' || m.status === 'live')!;
      state = updateSingleElimination(state, match.id, {
        type: 'report', result: win(rng() < 0.5 ? 'A' : 'B', match.bestOf),
      });
    }
    checkRecords(state, singleEliminationMatches(state));
  }
  const podium = singleEliminationPodium(state);
  assert.equal(new Set([podium.first, podium.second, podium.third]).size, 3);
  assert.ok(podium.first && podium.second && podium.third);
}

test('losowe turnieje Swiss i playoffy zawsze dochodzą do końca', (t) => {
  let rematches = 0;
  for (let seed = 1; seed <= 1000; seed++) {
    const rng = random(seed);
    try {
      const swiss = playSwiss(seed % 2 ? 16 : 8, rng, seed % 4 < 2 ? 0 : CHAOS_STEPS);
      rematches += swiss.rematches;
      playBracket(createPlayoffs(swiss.state, { thirdPlace: true }), rng, CHAOS_STEPS);
    } catch (error) {
      throw new Error(`ziarno ${seed}`, { cause: error });
    }
  }
  t.diagnostic(`powtórki par: ${rematches}`);
});

test('losowe drabinki 4-16 drużyn zawsze mają podium', () => {
  for (let seed = 1; seed <= 1300; seed++) {
    try {
      const state = createSingleElimination({ teams: teams(4 + (seed % 13)), thirdPlace: true });
      playBracket(state, random(seed), CHAOS_STEPS);
    } catch (error) {
      throw new Error(`ziarno ${seed}`, { cause: error });
    }
  }
});
