import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createDoubleElimination, createGroups, createPlayoffs, doubleEliminationMatches, doubleEliminationPodium,
  groupMatches, playoffsMatchQualifier, qualifiedTeams, setDoubleEliminationWithdrawal,
  setGroupsWithdrawal, updateDoubleElimination, updateGroups,
} from '../src/engine/index.ts';
import type { BracketMatch, DoubleEliminationState, Side } from '../src/engine/index.ts';
import { random, teams, throwsCode, win } from './helpers.ts';

const seedOf = (team: string | null) => Number(team!.slice(1));
const get = (state: DoubleEliminationState, id: string) => doubleEliminationMatches(state).find((match) => match.id === id)!;
const pairOf = (state: DoubleEliminationState, id: string) => [get(state, id).teamA, get(state, id).teamB];
const report = (state: DoubleEliminationState, id: string, side: Side) =>
  updateDoubleElimination(state, id, { type: 'report', result: win(side, get(state, id).bestOf) });
const favourite = (match: BracketMatch): Side => (seedOf(match.teamA) < seedOf(match.teamB) ? 'A' : 'B');
function finish(state: DoubleEliminationState, pick = favourite) {
  for (let steps = 0; !doubleEliminationPodium(state).finished; steps++) {
    assert.ok(steps < 200, 'drabinka się nie kończy');
    const next = doubleEliminationMatches(state).find((match) => match.status === 'ready' || match.status === 'live')!;
    state = report(state, next.id, pick(next));
  }
  return state;
}

test('cztery drużyny: przegrany spada, a z drabinki przegranych można wygrać turniej', () => {
  let state = createDoubleElimination({ teams: teams(4), finalBestOf: 3 });
  assert.deepEqual(doubleEliminationMatches(state).map((match) => match.id), ['r1m1', 'r1m2', 'r2m1', 'l1m1', 'l2m1', 'final']);
  state = report(state, 'r1m1', 'B');
  state = report(state, 'r1m2', 'A');
  assert.deepEqual([pairOf(state, 'r2m1'), pairOf(state, 'l1m1')], [['T4', 'T2'], ['T1', 'T3']]);
  state = report(state, 'r2m1', 'B');
  state = report(state, 'l1m1', 'A');
  assert.deepEqual(pairOf(state, 'l2m1'), ['T4', 'T1']);
  state = report(state, 'l2m1', 'B');
  assert.deepEqual([pairOf(state, 'final'), get(state, 'final').bestOf], [['T2', 'T1'], 3]);
  // Jeden mecz: wygrana drużyny z drabinki przegranych od razu daje tytuł.
  state = report(state, 'final', 'B');
  assert.deepEqual(doubleEliminationPodium(state), { finished: true, first: 'T1', second: 'T2', third: 'T4' });
});

test('osiem drużyn: przegrani półfinałów trafiają do przeciwnej części', () => {
  let state = createDoubleElimination({ teams: teams(8) });
  for (const id of ['r1m1', 'r1m2', 'r1m3', 'r1m4', 'r2m1', 'r2m2']) state = report(state, id, favourite(get(state, id)));
  assert.deepEqual([pairOf(state, 'l1m1'), pairOf(state, 'l1m2')], [['T8', 'T5'], ['T7', 'T6']]);
  assert.deepEqual([get(state, 'l2m1').teamA, get(state, 'l2m2').teamA], ['T3', 'T4']);
});

/** Tyle pierwszych rund przegranych jest wolnych od powtórek, zależnie od rozmiaru drabinki. */
const FRESH_ROUNDS = new Map([[4, 1], [8, 2], [16, 3], [32, 4], [64, 6]]);

test('każda drużyna 4-64 odpada dopiero po drugiej porażce', () => {
  for (const count of [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 24, 31, 32, 33, 48, 63, 64]) {
    const fresh = FRESH_ROUNDS.get(2 ** Math.ceil(Math.log2(count)))!;
    for (let seed = 1; seed <= 20; seed++) {
      const rng = random(count * 100 + seed);
      const state = finish(createDoubleElimination({ teams: teams(count) }), () => (rng() < 0.5 ? 'A' : 'B'));
      const matches = doubleEliminationMatches(state);
      const played = matches.filter((match) => match.status !== 'bye');
      assert.equal(played.length, 2 * count - 2);
      assert.equal(new Set(matches.map((match) => match.id)).size, matches.length);
      const { first, second, third } = doubleEliminationPodium(state);
      assert.equal(new Set([first, second, third]).size, 3);
      for (const team of state.teams) {
        const losses = played.filter((match) => match.loser === team);
        const upperFinalist = get(state, 'final').teamA;
        assert.equal(losses.length, team === first ? (team === upperFinalist ? 0 : 1) : team === upperFinalist ? 1 : 2, `${count}/${seed}/${team}`);
      }
      // W tych rundach nikt nie spotyka drużyny, z którą już grał.
      const finalId = matches.at(-2)!.id;
      for (const match of played.filter((entry) => entry.bracket === 'lower' && entry.round <= fresh && entry.id !== finalId)) {
        const earlier = played.filter((entry) => entry !== match
          && [entry.teamA, entry.teamB].includes(match.teamA) && [entry.teamA, entry.teamB].includes(match.teamB));
        assert.ok(earlier.every((entry) => entry.id === 'final' || entry.bracket === 'lower'), `${count}/${seed}/${match.id}`);
      }
    }
  }
});

test('wolne losy: pięć drużyn, a pustych meczów nie ma na liście', () => {
  let state = createDoubleElimination({ teams: teams(5) });
  const status = (id: string) => get(state, id)?.status;
  assert.deepEqual(['r1m1', 'r1m2', 'r1m3', 'r1m4'].map(status), ['bye', 'ready', 'bye', 'bye']);
  assert.deepEqual([status('l1m1'), status('l1m2'), status('l2m1'), status('l2m2')], ['bye', undefined, 'waiting', 'bye']);
  state = report(state, 'r1m2', 'A');
  assert.equal(get(state, 'l1m1').winner, 'T5');
  throwsCode(() => updateDoubleElimination(state, 'l1m1', { type: 'start' }), 'INVALID_STATE');
  throwsCode(() => updateDoubleElimination(state, 'l1m2', { type: 'start' }), 'NOT_FOUND');
  throwsCode(() => createDoubleElimination({ teams: teams(3) }), 'INVALID_CONFIG');
  throwsCode(() => createDoubleElimination({ teams: teams(65) }), 'INVALID_CONFIG');
});

test('korekta przesuwa obie drużyny, a rozpoczęte mecze w obu drabinkach ją blokują', () => {
  let state = createDoubleElimination({ teams: teams(4) });
  state = report(report(state, 'r1m1', 'A'), 'r1m2', 'A');
  const correct = (from: DoubleEliminationState) => updateDoubleElimination(from, 'r1m1', { type: 'correct', result: win('B') });
  assert.deepEqual([pairOf(correct(state), 'r2m1'), pairOf(correct(state), 'l1m1')], [['T4', 'T2'], ['T1', 'T3']]);
  const lower = updateDoubleElimination(state, 'l1m1', { type: 'start' });
  throwsCode(() => correct(lower), 'DEPENDENT_STARTED', ['l1m1']);
  throwsCode(() => correct(updateDoubleElimination(lower, 'r2m1', { type: 'start' })), 'DEPENDENT_STARTED', ['r2m1', 'l1m1']);
});

test('wycofana drużyna przegrywa w obu drabinkach, a cofnięcie przywraca stan', () => {
  const before = report(createDoubleElimination({ teams: teams(4) }), 'r1m2', 'A');
  const state = setDoubleEliminationWithdrawal(before, 'T1', true);
  assert.deepEqual([get(state, 'r1m1').winner, get(state, 'l1m1').winner, get(state, 'l1m1').automatic], ['T4', 'T3', true]);
  assert.deepEqual(setDoubleEliminationWithdrawal(state, 'T1', false), before);
  assert.equal(doubleEliminationPodium(finish(state)).finished, true);
});

test('playoffy po grupach mogą być Double Elimination', () => {
  let groups = createGroups({ teams: teams(8), groups: 2, advance: 2 });
  for (const match of groupMatches(groups)) {
    groups = updateGroups(groups, match.id, { type: 'report', result: win(seedOf(match.teamA) < seedOf(match.teamB) ? 'A' : 'B') });
  }
  const out = qualifiedTeams(groups)[0]!;
  const playoffs = createPlayoffs(setGroupsWithdrawal(groups, out, true), { format: 'double_elimination', finalBestOf: 5 });
  assert.ok(playoffs.format === 'double_elimination');
  assert.deepEqual([playoffs.finalBestOf, playoffs.withdrawn], [5, [out]]);
  assert.equal(playoffsMatchQualifier(groups, playoffs), true);
  assert.equal(createPlayoffs(groups).format, 'single_elimination');
});

test('losowe korekty, resety i wycofania nie psują drabinki', () => {
  for (let seed = 1; seed <= 600; seed++) {
    const rng = random(seed);
    let state = createDoubleElimination({ teams: teams(4 + (seed % 13)) });
    for (let step = 0; step < 80; step++) {
      const matches = doubleEliminationMatches(state);
      const match = matches[Math.floor(rng() * matches.length)]!;
      const side = rng() < 0.5 ? 'A' : 'B';
      try {
        if (rng() < 0.05) {
          const team = state.teams[Math.floor(rng() * state.teams.length)]!;
          state = setDoubleEliminationWithdrawal(state, team, !state.withdrawn.includes(team));
        } else if (match.status === 'finished') {
          state = updateDoubleElimination(state, match.id, rng() < 0.5 ? { type: 'reset' } : { type: 'correct', result: win(side) });
        } else {
          state = report(state, match.id, side);
        }
      } catch (error) {
        assert.equal((error as Error).name, 'EngineError', `ziarno ${seed}`);
      }
      const after = new Map(doubleEliminationMatches(state).map((entry) => [entry.id, entry]));
      for (const [id, record] of Object.entries(state.records)) {
        assert.deepEqual([record.teamA, record.teamB], [after.get(id)!.teamA, after.get(id)!.teamB], `ziarno ${seed}`);
      }
    }
    const { first, second, third } = doubleEliminationPodium(finish(state, () => (rng() < 0.5 ? 'A' : 'B')));
    assert.equal(new Set([first, second, third, null]).size, 4, `ziarno ${seed}`);
  }
});
