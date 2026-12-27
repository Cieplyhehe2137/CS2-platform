import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arrangeTeams, createDoubleElimination, createGroups, createSingleElimination, doubleEliminationMatches, groupMatches,
  setSingleEliminationWithdrawal, singleEliminationMatches, updateDoubleElimination, updateGroups, updateSingleElimination,
} from '../src/engine/index.ts';
import { teams, throwsCode, win } from './helpers.ts';

const swap = (order: readonly string[], a: string, b: string) => order.map((team) => (team === a ? b : team === b ? a : team));
const pairOf = (matches: { id: string; teamA: string | null; teamB: string | null }[], id: string) => {
  const { teamA, teamB } = matches.find((match) => match.id === id)!;
  return [teamA, teamB];
};
const report = { type: 'report', result: win('A') } as const;

test('drabinka: zamienia drużyny, które jeszcze nie grały, także z wolnym losem', () => {
  let state = createSingleElimination({ teams: teams(7) });
  assert.deepEqual(['r1m1', 'r1m2', 'r1m3', 'r1m4'].map((id) => pairOf(singleEliminationMatches(state), id)),
    [['T1', null], ['T4', 'T5'], ['T2', 'T7'], ['T3', 'T6']]);
  state = arrangeTeams(state, swap(state.teams, 'T1', 'T6'));
  assert.deepEqual(pairOf(singleEliminationMatches(state), 'r1m4'), ['T3', 'T1']);
  assert.deepEqual(pairOf(singleEliminationMatches(state), 'r2m1'), ['T6', null]);

  state = updateSingleElimination(state, 'r1m4', { type: 'start' });
  throwsCode(() => arrangeTeams(state, swap(state.teams, 'T1', 'T2')), 'DEPENDENT_STARTED', ['r1m4']);
  state = arrangeTeams(state, swap(state.teams, 'T2', 'T5'));
  assert.deepEqual(pairOf(singleEliminationMatches(state), 'r1m3'), ['T5', 'T7']);

  // Drużyna z wolnym losem gra już w drugiej rundzie.
  state = updateSingleElimination(state, 'r1m2', report);
  state = updateSingleElimination(state, 'r2m1', { type: 'start' });
  throwsCode(() => arrangeTeams(state, swap(state.teams, 'T6', 'T7')), 'DEPENDENT_STARTED', ['r2m1']);
});

test('walkower po wycofaniu przechodzi razem z drużyną, o ile zwycięzca jeszcze nie gra dalej', () => {
  let state = setSingleEliminationWithdrawal(createSingleElimination({ teams: teams(4) }), 'T4', true);
  const next = arrangeTeams(state, swap(state.teams, 'T4', 'T3'));
  assert.deepEqual(singleEliminationMatches(next).slice(0, 2).map(({ status, winner }) => [status, winner]), [['ready', null], ['finished', 'T2']]);
  state = updateSingleElimination(updateSingleElimination(state, 'r1m2', report), 'r2m1', report);
  throwsCode(() => arrangeTeams(state, swap(state.teams, 'T4', 'T3')), 'DEPENDENT_STARTED');
});

test('Double Elimination: zmiana miejsc nie rusza rozpoczętych meczów', () => {
  let state = createDoubleElimination({ teams: teams(8) });
  state = updateDoubleElimination(state, 'r1m1', report);
  const [a, b] = pairOf(doubleEliminationMatches(state), 'r1m2') as [string, string];
  const [c] = pairOf(doubleEliminationMatches(state), 'r1m3') as [string, string];
  const next = arrangeTeams(state, swap(state.teams, b, c));
  assert.deepEqual(pairOf(doubleEliminationMatches(next), 'r1m2'), [a, c]);
  assert.deepEqual(next.records, state.records);
  throwsCode(() => arrangeTeams(state, swap(state.teams, 'T1', b)), 'DEPENDENT_STARTED', ['r1m1']);
});

test('grupy: drużyna zmienia grupę tylko przed swoim pierwszym meczem', () => {
  let state = createGroups({ teams: teams(8), groups: 2, advance: 2 });
  const groupOf = (team: string) => groupMatches(state).find((match) => match.teamA === team || match.teamB === team)!.group;
  assert.deepEqual([groupOf('T1'), groupOf('T2')], [1, 2]);
  state = arrangeTeams(state, swap(state.teams, 'T1', 'T2'));
  assert.deepEqual([groupOf('T1'), groupOf('T2')], [2, 1]);
  const first = groupMatches(state)[0]!;
  state = updateGroups(state, first.id, report);
  const free = state.teams.filter((team) => team !== first.teamA && team !== first.teamB);
  throwsCode(() => arrangeTeams(state, swap(state.teams, first.teamA!, free[0]!)), 'DEPENDENT_STARTED', [first.id]);
  const next = arrangeTeams(state, swap(state.teams, free[0]!, free.at(-1)!));
  assert.deepEqual(groupMatches(next)[0], groupMatches(state)[0]);
});

test('lista miejsc musi zawierać dokładnie te same drużyny', () => {
  const state = createSingleElimination({ teams: teams(4) });
  for (const order of [teams(3), teams(5), ['T1', 'T1', 'T2', 'T3'], ['T1', 'T2', 'T3', 'X']]) {
    throwsCode(() => arrangeTeams(state, order), 'INVALID_CONFIG');
  }
});
