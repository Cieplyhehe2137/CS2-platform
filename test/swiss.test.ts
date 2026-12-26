import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPlayoffs, createSwiss, isSwissFinished, playoffsMatchQualifier, proposeSwissRound,
  publishSwissRound, qualifiedTeams, setSwissWithdrawal, singleEliminationMatches, swissMatches,
  swissStandings, updateSwiss,
} from '../src/engine/index.ts';
import type { Match, Pairing, Side, SwissState } from '../src/engine/index.ts';
import { teams, throwsCode, win } from './helpers.ts';

const next = (state: SwissState) => publishSwissRound(state, proposeSwissRound(state).pairs);
const playRound = (state: SwissState, pick: (match: Match) => Side = () => 'A') =>
  swissMatches(state).filter((match) => match.status === 'ready').reduce(
    (current, match) => updateSwiss(current, match.id, {
      type: 'report', result: win(pick(match), match.bestOf),
    }), state);
const finish = (state: SwissState) => {
  let current = state;
  while (!isSwissFinished(current)) current = playRound(next(current));
  return current;
};

test('pierwsza runda łączy górną połowę rozstawienia z dolną', () => {
  assert.deepEqual(proposeSwissRound(createSwiss({ teams: teams(8) })).pairs,
    [['T1', 'T5'], ['T2', 'T6'], ['T3', 'T7'], ['T4', 'T8']]);
  throwsCode(() => createSwiss({ teams: teams(12) }), 'INVALID_CONFIG');
});

test('druga runda: ten sam bilans, najwyższy z najniższym', () => {
  const state = playRound(next(createSwiss({ teams: teams(8) })));
  assert.deepEqual(proposeSwissRound(state).pairs,
    [['T1', 'T4'], ['T2', 'T3'], ['T5', 'T8'], ['T6', 'T7']]);
});

test('Buchholz sumuje bilans rywali', () => {
  const state = playRound(next(playRound(next(createSwiss({ teams: teams(8) })))));
  const row = (team: string) => swissStandings(state).find((entry) => entry.team === team)!;
  // T1 pokonał T5 (teraz 1-1) i T4 (teraz 1-1); T5 grał z T1 (2-0) i T8 (0-2).
  assert.equal(row('T1').buchholz, 0);
  assert.equal(row('T5').buchholz, 0);
  // T4 pokonał T8 (0-2) i przegrał z T1 (2-0).
  assert.equal(row('T4').buchholz, 0);
  assert.equal(row('T8').buchholz, 0);
});

test('Buchholz rozróżnia drużyny z tym samym bilansem', () => {
  let state = playRound(next(createSwiss({ teams: teams(8) })));
  // T1 pokonał T5, które przegra ponownie; T2 pokonał T6, które się odbije.
  state = publishSwissRound(state, [['T1', 'T4'], ['T2', 'T3'], ['T8', 'T5'], ['T6', 'T7']]);
  state = playRound(state);
  const row = (team: string) => swissStandings(state).find((entry) => entry.team === team)!;
  assert.equal(row('T1').buchholz, -2); // T5 0-2, T4 1-1
  assert.equal(row('T2').buchholz, 0); // T6 1-1, T3 1-1
  assert.equal(swissStandings(state)[0]!.team, 'T2');
});

test('mecze o awans i o odpadnięcie używają osobnego BO', () => {
  let state = createSwiss({ teams: teams(16), decidingBestOf: 3 });
  state = playRound(next(playRound(next(state))));
  state = next(state);
  const third = swissMatches(state).filter((match) => match.round === 3);
  assert.equal(third.filter((match) => match.bestOf === 3).length, 4);
});

test('organizator może zmienić pary tylko w obrębie bilansu', () => {
  const state = playRound(next(createSwiss({ teams: teams(8) })));
  const bad: Pairing[] = [['T1', 'T5'], ['T2', 'T3'], ['T4', 'T8'], ['T6', 'T7']];
  throwsCode(() => publishSwissRound(state, bad), 'INVALID_PAIRING');
  throwsCode(() => publishSwissRound(state, [['T1', 'T2']]), 'INVALID_PAIRING');
  const own: Pairing[] = [['T1', 'T2'], ['T3', 'T4'], ['T5', 'T6'], ['T7', 'T8']];
  assert.deepEqual(publishSwissRound(state, own).rounds[1], own);
});

test('nie układa rundy, gdy poprzednia trwa', () => {
  const state = next(createSwiss({ teams: teams(8) }));
  throwsCode(() => proposeSwissRound(state), 'INVALID_STATE', ['r1m1', 'r1m2', 'r1m3', 'r1m4']);
});

test('korekta zwycięzcy usuwa nierozpoczętą rundę, a rozpoczęta ją blokuje', () => {
  const paired = next(playRound(next(createSwiss({ teams: teams(8) }))));
  const correct = { type: 'correct', result: win('B') } as const;
  assert.equal(updateSwiss(paired, 'r1m1', correct).rounds.length, 1);
  const sameWinner = { type: 'correct', result: { kind: 'walkover', winner: 'A' } } as const;
  assert.equal(updateSwiss(paired, 'r1m1', sameWinner).rounds.length, 2);
  const live = updateSwiss(paired, 'r2m3', { type: 'start' });
  throwsCode(() => updateSwiss(live, 'r1m1', correct), 'DEPENDENT_STARTED', ['r2m3']);
});

test('wycofana drużyna przegrywa walkowerami i Swiss kończy się normalnie', () => {
  let state = playRound(next(createSwiss({ teams: teams(16) })));
  state = finish(setSwissWithdrawal(state, 'T1', true));
  const row = swissStandings(state).find((entry) => entry.team === 'T1')!;
  assert.deepEqual([row.wins, row.losses, row.status], [1, 3, 'eliminated']);
  assert.equal(qualifiedTeams(state).length, 8);
});

test('playoffy biorą awansujących i przenoszą wycofania', () => {
  const swiss = finish(createSwiss({ teams: teams(16) }));
  const qualified = qualifiedTeams(swiss);
  const playoffs = createPlayoffs(swiss, { finalBestOf: 3 });
  assert.deepEqual(playoffs.teams, qualified);
  assert.equal(playoffsMatchQualifier(swiss, playoffs), true);
  assert.deepEqual(createPlayoffs(swiss, { teams: qualified.toReversed() }).teams,
    qualified.toReversed());
  throwsCode(() => createPlayoffs(swiss, { teams: teams(8).map((t) => `${t}x`) }), 'INVALID_CONFIG');
  throwsCode(() => createPlayoffs(createSwiss({ teams: teams(8) })), 'INVALID_STATE');

  const out = createPlayoffs(setSwissWithdrawal(swiss, qualified[0]!, true));
  assert.equal(singleEliminationMatches(out)[0]!.winner, qualified[7]);

  const last = swissMatches(swiss).at(-1)!;
  const corrected = updateSwiss(swiss, last.id, { type: 'correct', result: win('B', last.bestOf) });
  assert.equal(playoffsMatchQualifier(corrected, playoffs), false);
});
