import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createSingleElimination, setSingleEliminationWithdrawal, singleEliminationMatches,
  singleEliminationPodium, updateSingleElimination, winningSide,
} from '../src/engine/index.ts';
import type { Side, SingleEliminationState } from '../src/engine/index.ts';
import { teams, throwsCode, win } from './helpers.ts';

const get = (state: SingleEliminationState, id: string) =>
  singleEliminationMatches(state).find((match) => match.id === id)!;
const report = (state: SingleEliminationState, id: string, side: Side) =>
  updateSingleElimination(state, id, { type: 'report', result: win(side, get(state, id).bestOf) });

test('rozstawia 8 drużyn tak, by 1 i 2 spotkały się najwcześniej w finale', () => {
  const pairs = singleEliminationMatches(createSingleElimination({ teams: teams(8) }))
    .filter((match) => match.round === 1)
    .map((match) => [match.teamA, match.teamB]);
  assert.deepEqual(pairs, [['T1', 'T8'], ['T4', 'T5'], ['T2', 'T7'], ['T3', 'T6']]);
});

test('wolne losy dostają najwyżej rozstawieni, dla każdej liczby drużyn 4-16', () => {
  for (let count = 4; count <= 16; count++) {
    const matches = singleEliminationMatches(createSingleElimination({ teams: teams(count) }));
    const byes = matches.filter((match) => match.status === 'bye').map((match) => match.winner);
    const expected = 2 ** Math.ceil(Math.log2(count)) - count;
    assert.deepEqual(new Set(byes), new Set(teams(expected)), `${count} drużyn`);
  }
  throwsCode(() => createSingleElimination({ teams: teams(3) }), 'INVALID_CONFIG');
  throwsCode(() => createSingleElimination({ teams: teams(17) }), 'INVALID_CONFIG');
  throwsCode(() => createSingleElimination({ teams: ['a', 'a', 'b', 'c'] }), 'INVALID_CONFIG');
});

test('prowadzi turniej do finału BO3 i meczu o trzecie miejsce', () => {
  let state = createSingleElimination({ teams: teams(4), finalBestOf: 3, thirdPlace: true });
  state = report(state, 'r1m1', 'A');
  assert.equal(get(state, 'r2m1').status, 'waiting');
  state = report(state, 'r1m2', 'B');
  assert.equal(get(state, 'r2m1').bestOf, 3);
  state = report(state, 'r2m1', 'B');
  assert.equal(singleEliminationPodium(state).finished, false);
  state = report(state, 'third', 'A');
  assert.deepEqual(singleEliminationPodium(state), {
    finished: true, first: 'T3', second: 'T1', third: 'T4',
  });
});

test('odrzuca wyniki, które nie rozstrzygają meczu', () => {
  const a = { a: 13, b: 5 };
  const b = { a: 5, b: 13 };
  assert.equal(winningSide({ kind: 'played', maps: [a, b, b] }, 3), 'B');
  throwsCode(() => winningSide({ kind: 'played', maps: [] }, 1), 'INVALID_RESULT');
  throwsCode(() => winningSide({ kind: 'played', maps: [a, b] }, 3), 'INVALID_RESULT');
  throwsCode(() => winningSide({ kind: 'played', maps: [a, a, b] }, 3), 'INVALID_RESULT');
  throwsCode(() => winningSide({ kind: 'played', maps: [{ a: 12, b: 12 }] }, 1), 'INVALID_RESULT');
  throwsCode(() => winningSide({ kind: 'played', maps: [{ a: -1, b: 13 }] }, 1), 'INVALID_RESULT');
});

test('korekta podmienia rywala, dopóki następny mecz nie ruszył', () => {
  let state = createSingleElimination({ teams: teams(4) });
  state = report(report(state, 'r1m1', 'A'), 'r1m2', 'A');
  state = updateSingleElimination(state, 'r1m1', { type: 'correct', result: win('B') });
  assert.equal(get(state, 'r2m1').teamA, 'T4');

  state = updateSingleElimination(state, 'r2m1', { type: 'start' });
  throwsCode(
    () => updateSingleElimination(state, 'r1m1', { type: 'correct', result: win('A') }),
    'DEPENDENT_STARTED', ['r2m1'],
  );
  // Ten sam zwycięzca, inny wynik map: nic zależnego się nie zmienia.
  updateSingleElimination(state, 'r1m1', {
    type: 'correct', result: { kind: 'played', maps: [{ a: 11, b: 13 }] },
  });
  state = updateSingleElimination(state, 'r2m1', { type: 'reset' });
  state = updateSingleElimination(state, 'r1m1', { type: 'correct', result: win('A') });
  assert.equal(get(state, 'r2m1').teamA, 'T1');
});

test('wycofanie daje walkower, nie rusza rozegranych meczów i da się cofnąć', () => {
  let state = createSingleElimination({ teams: teams(4) });
  state = report(state, 'r1m1', 'A');
  const before = state;
  state = setSingleEliminationWithdrawal(state, 'T1', true);
  assert.equal(get(state, 'r1m1').winner, 'T1');
  state = report(state, 'r1m2', 'A');
  assert.equal(get(state, 'r2m1').winner, 'T2');
  assert.equal(get(state, 'r2m1').automatic, true);
  assert.equal(get(setSingleEliminationWithdrawal(state, 'T1', false), 'r2m1').status, 'ready');
  assert.deepEqual(setSingleEliminationWithdrawal(
    setSingleEliminationWithdrawal(before, 'T2', true), 'T2', false), before);
});

test('późniejsze wycofanie rywala nie odwraca wcześniejszego walkowera', () => {
  let state = createSingleElimination({ teams: teams(4) });
  state = setSingleEliminationWithdrawal(state, 'T4', true);
  state = setSingleEliminationWithdrawal(state, 'T1', true);
  assert.equal(get(state, 'r1m1').winner, 'T1');
});

test('pilnuje kolejności akcji', () => {
  const state = createSingleElimination({ teams: teams(5) });
  throwsCode(() => report(state, 'r1m1', 'A'), 'INVALID_STATE'); // wolny los
  throwsCode(() => report(state, 'r2m1', 'A'), 'INVALID_STATE'); // brak rywala
  throwsCode(() => updateSingleElimination(state, 'x', { type: 'start' }), 'NOT_FOUND');
  throwsCode(() => updateSingleElimination(state, 'r1m2', { type: 'reset' }), 'INVALID_STATE');
});
