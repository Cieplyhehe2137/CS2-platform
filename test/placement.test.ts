import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bracketPodium, createDoubleElimination, createGroups, createSingleElimination, createSwiss, doubleEliminationMatches, groupMatches,
  isSwissFinished, placesOf, proposeSwissRound, publishSwissRound, setSingleEliminationWithdrawal, singleEliminationMatches, swissMatches,
  swissStandings, updateDoubleElimination, updateGroups, updateSingleElimination, updateSwiss,
} from '../src/engine/index.ts';
import type { DoubleEliminationState, GroupsState, Place, SingleEliminationState, SwissState } from '../src/engine/index.ts';
import { pointsFor } from '../src/shared/ranking.ts';
import { createPlayoffs, random, teams, win } from './helpers.ts';

const show = (places: Map<string, Place>) =>
  Object.fromEntries([...places].map(([team, { from, to }]) => [team, from === to ? `${from}` : `${from}-${to}`]));

type Side = () => 'A' | 'B';
function finish<State extends SingleEliminationState | DoubleEliminationState | GroupsState | SwissState>(state: State, side: Side = () => 'A'): State {
  let current: SingleEliminationState | DoubleEliminationState | GroupsState | SwissState = state;
  for (;;) {
    const s = current;
    const matches = s.format === 'swiss' ? swissMatches(s) : s.format === 'groups' ? groupMatches(s)
      : s.format === 'single_elimination' ? singleEliminationMatches(s) : doubleEliminationMatches(s);
    const ready = matches.find((match) => match.status === 'ready');
    if (!ready) {
      if (s.format !== 'swiss' || isSwissFinished(s)) return s as State;
      current = publishSwissRound(s, proposeSwissRound(s).pairs);
      continue;
    }
    const action = { type: 'report', result: win(side()) } as const;
    current = s.format === 'swiss' ? updateSwiss(s, ready.id, action) : s.format === 'groups' ? updateGroups(s, ready.id, action)
      : s.format === 'single_elimination' ? updateSingleElimination(s, ready.id, action) : updateDoubleElimination(s, ready.id, action);
  }
}

/** Każde miejsce od 1 do n jest zajęte dokładnie raz, także gdy drużyny je dzielą. */
function assertComplete(places: Map<string, Place>, count: number) {
  assert.equal(places.size, count);
  const counts = Map.groupBy(places.values(), ({ from, to }) => `${from}/${to}`);
  let next = 1;
  for (const [{ from, to }, size] of [...counts.values()].map((group) => [group[0]!, group.length] as const).toSorted(([a], [b]) => a.from - b.from)) {
    assert.deepEqual([from, to - from + 1], [next, size]);
    next = to + 1;
  }
  assert.equal(next, count + 1);
}

test('miejsca: Single Elimination z meczem o trzecie miejsce i bez niego', () => {
  const bracket = (thirdPlace: boolean) => finish(createSingleElimination({ teams: teams(8), thirdPlace }));
  assert.deepEqual(show(placesOf([bracket(true)])),
    { T1: '1', T2: '2', T4: '3', T3: '4', T8: '5-8', T5: '5-8', T7: '5-8', T6: '5-8' });
  assert.deepEqual(new Set(Object.values(show(placesOf([bracket(false)])))), new Set(['1', '2', '3-4', '5-8']));
});

test('miejsca: zgodne z podium w każdym formacie i liczbie drużyn', () => {
  const next = random(7);
  const side = () => (next() < 0.5 ? 'A' : 'B');
  for (let count = 4; count <= 33; count++) {
    for (const state of [
      finish(createSingleElimination({ teams: teams(count), thirdPlace: true }), side), finish(createDoubleElimination({ teams: teams(count) }), side),
    ]) {
      const places = placesOf([state]);
      assertComplete(places, count);
      const { first, second, third } = bracketPodium(state);
      assert.deepEqual([first, second, third].map((team) => places.get(team!)), [1, 2, 3].map((place) => ({ from: place, to: place })), `${state.format} ${count}`);
    }
  }
});

test('miejsca: kto wszedł do następnej fazy, jest wyżej', () => {
  const swiss = finish(createSwiss({ teams: teams(16) }));
  const playoffs = finish(createPlayoffs(swiss));
  const places = placesOf([swiss, playoffs]);
  assertComplete(places, 16);
  for (const { team, status, wins } of swissStandings(swiss)) {
    const { from, to } = places.get(team)!;
    if (status === 'advanced') assert.ok(to <= 8);
    else assert.deepEqual([from, to], { 2: [9, 11], 1: [12, 14], 0: [15, 16] }[wins], team);
  }
  assertComplete(placesOf([swiss]), 16);
});

test('miejsca: grupy dzielą miejsca, jedna grupa je rozstrzyga', () => {
  const two = placesOf([finish(createGroups({ teams: teams(8), groups: 2, advance: 1 }))]);
  assertComplete(two, 8);
  assert.deepEqual(Object.values(show(two)).toSorted(), ['1-2', '1-2', '3-4', '3-4', '5-6', '5-6', '7-8', '7-8']);
  assert.deepEqual(Object.values(show(placesOf([finish(createGroups({ teams: teams(4), groups: 1, advance: 1 }))]))).toSorted(), ['1', '2', '3', '4']);
});

test('miejsca: wycofana drużyna ma miejsce wynikające z walkowera', () => {
  const state = finish(setSingleEliminationWithdrawal(createSingleElimination({ teams: teams(4) }), 'T1', true));
  assert.deepEqual(placesOf([state]).get('T1'), { from: 3, to: 4 });
});

test('punkty: zależą od miejsca i liczby drużyn, a bez wygranej nie ma ich wcale', () => {
  const at = (from: number, to: number, count: number, won = 1) => pointsFor({ from, to }, count, won);
  assert.deepEqual([at(1, 1, 16), at(2, 2, 16), at(3, 4, 16), at(5, 8, 16), at(9, 16, 16)], [160, 104, 64, 32, 16]);
  assert.deepEqual([at(1, 1, 4), at(3, 4, 4), at(3, 4, 4, 0), at(33, 64, 64)], [40, 16, 0, 13]);
});
