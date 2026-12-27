import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cheapestAssignment, createGroups, createPlayoffs, groupMatches, groupStandings, isGroupsFinished, playoffsMatchQualifier,
  qualifiedTeams, setGroupsWithdrawal, singleEliminationMatches, splitIntoGroups, updateGroups,
} from '../src/engine/index.ts';
import type { GroupsState, MapScore, Match } from '../src/engine/index.ts';
import { random, teams, throwsCode, win } from './helpers.ts';

const seedOf = (team: string | null) => Number(team!.slice(1));
/** Rozgrywa wszystko; domyślnie wygrywa wyżej rozstawiony. */
const finish = (state: GroupsState, pick = (match: Match) => (seedOf(match.teamA) < seedOf(match.teamB) ? 'A' : 'B') as 'A' | 'B') =>
  groupMatches(state).filter((match) => match.status === 'ready').reduce((current, match) =>
    updateGroups(current, match.id, { type: 'report', result: win(pick(match), match.bestOf) }), state);
/** Wpisuje wynik pary podanej w dowolnej kolejności. */
const score = (state: GroupsState, a: string, b: string, maps: MapScore[]) => {
  const match = groupMatches(state).find((entry) => [entry.teamA, entry.teamB].toSorted().join() === [a, b].toSorted().join())!;
  const own = match.teamA === a ? maps : maps.map((map) => ({ a: map.b, b: map.a }));
  return updateGroups(state, match.id, { type: 'report', result: { kind: 'played', maps: own } });
};
const order = (state: GroupsState) => groupStandings(state).map((row) => row.team);

test('podział wężykiem i odrzucanie zbyt małych grup', () => {
  assert.deepEqual(splitIntoGroups([1, 2, 3, 4, 5, 6, 7, 8, 9], 4), [[1, 8, 9], [2, 7], [3, 6], [4, 5]]);
  const create = (count: number, groups: number, advance: number) => () => createGroups({ teams: teams(count), groups, advance });
  throwsCode(create(11, 4, 2), 'INVALID_CONFIG');
  throwsCode(create(12, 4, 3), 'INVALID_CONFIG');
  throwsCode(create(17, 1, 1), 'INVALID_CONFIG');
  throwsCode(create(8, 0, 1), 'INVALID_CONFIG');
  throwsCode(create(8, 1.5, 1), 'INVALID_CONFIG');
  throwsCode(create(8, 2, 0), 'INVALID_CONFIG');
  throwsCode(() => createGroups({ teams: ['a', 'a', 'b'], groups: 1, advance: 1 }), 'INVALID_CONFIG');
});

test('każdy gra z każdym dokładnie raz, a w kolejce najwyżej raz', () => {
  for (let count = 3; count <= 16; count++) {
    const matches = groupMatches(createGroups({ teams: teams(count), groups: 1, advance: 1 }));
    assert.equal(matches.length, count * (count - 1) / 2);
    assert.equal(new Set(matches.map((match) => [match.teamA, match.teamB].toSorted().join())).size, matches.length);
    assert.equal(new Set(matches.map((match) => match.id)).size, matches.length);
    for (const round of Map.groupBy(matches, (match) => match.round).values()) {
      const playing = round.flatMap((match) => [match.teamA, match.teamB]);
      assert.equal(new Set(playing).size, playing.length);
    }
    if (count % 2 === 0) {
      const last = matches.filter((match) => match.round === count - 1);
      assert.ok(last.some((match) => match.teamA === 'T1' && match.teamB === 'T2'));
    }
  }
});

test('przy dwóch remisujących decyduje ich mecz, a nie różnica rund', () => {
  let state = createGroups({ teams: teams(4), groups: 1, advance: 2 });
  state = score(state, 'T2', 'T1', [{ a: 13, b: 11 }]);
  state = score(state, 'T1', 'T3', [{ a: 13, b: 0 }]);
  state = score(state, 'T1', 'T4', [{ a: 13, b: 0 }]);
  state = score(state, 'T3', 'T2', [{ a: 13, b: 0 }]);
  state = score(state, 'T2', 'T4', [{ a: 13, b: 11 }]);
  assert.ok(groupStandings(state).every((row) => row.status === 'active'));
  state = score(state, 'T4', 'T3', [{ a: 13, b: 11 }]);
  // T1 i T2 mają 2:1, T3 i T4 po 1:2.
  assert.deepEqual(order(state), ['T2', 'T1', 'T4', 'T3']);
  assert.deepEqual(groupStandings(state).map((row) => row.status), ['advanced', 'advanced', 'eliminated', 'eliminated']);
});

test('remis trzech drużyn w kółko rozstrzygają mapy, potem rundy, na końcu rozstawienie', () => {
  const circle = (scores: MapScore[][], bestOf: 1 | 3 = 1) => {
    const [first, second, third] = scores as [MapScore[], MapScore[], MapScore[]];
    let state = createGroups({ teams: teams(3), groups: 1, advance: 1, bestOf });
    state = score(state, 'T1', 'T2', first);
    state = score(state, 'T2', 'T3', second);
    return score(state, 'T3', 'T1', third);
  };
  const close = [{ a: 13, b: 11 }];
  assert.deepEqual(order(circle([close, close, close])), ['T1', 'T2', 'T3']);
  assert.deepEqual(order(circle([close, close, [{ a: 13, b: 2 }]])), ['T3', 'T2', 'T1']);
  const clean = [{ a: 13, b: 11 }, { a: 13, b: 11 }];
  const long = [{ a: 13, b: 0 }, { a: 0, b: 13 }, { a: 13, b: 0 }];
  const state = circle([long, clean, long], 3);
  assert.deepEqual(groupStandings(state).map((row) => [row.team, row.mapDiff]), [['T2', 1], ['T1', 0], ['T3', -1]]);
});

test('po rozdzieleniu remisu bezpośrednie mecze liczą się od nowa', () => {
  let state = createGroups({ teams: teams(5), groups: 1, advance: 2 });
  const w = [{ a: 13, b: 11 }];
  for (const [a, b] of [['T1', 'T2'], ['T2', 'T3'], ['T3', 'T1'], ['T4', 'T1'], ['T4', 'T2'], ['T3', 'T4'], ['T1', 'T5'], ['T2', 'T5'], ['T3', 'T5'], ['T5', 'T4']] as const) {
    state = score(state, a, b, w);
  }
  // Wygrane: T3 3, a T1, T2 i T4 po 2. We własnym gronie T4 ma 2, T1 ma 1, T2 ma 0.
  assert.deepEqual(order(state), ['T3', 'T4', 'T1', 'T2', 'T5']);
});

test('wycofana drużyna przegrywa nierozegrane mecze, a rozegrane zostają', () => {
  let state = createGroups({ teams: teams(4), groups: 1, advance: 2, bestOf: 3 });
  state = score(state, 'T1', 'T4', [{ a: 13, b: 5 }, { a: 13, b: 5 }]);
  const before = state;
  state = setGroupsWithdrawal(state, 'T1', true);
  const row = groupStandings(state).find((entry) => entry.team === 'T1')!;
  assert.deepEqual([row.wins, row.losses, row.mapDiff, row.roundDiff], [1, 2, 2 - 4, 16]);
  assert.deepEqual(setGroupsWithdrawal(state, 'T1', false), before);
  assert.equal(isGroupsFinished(finish(state)), true);
});

test('awans do playoffów: drużyny z jednej grupy nie wpadają na siebie od razu', () => {
  for (const [count, groups, advance] of [[8, 2, 2], [16, 4, 2], [12, 3, 2], [16, 2, 4], [12, 4, 1], [15, 5, 2], [16, 4, 3], [16, 1, 8], [64, 16, 2], [64, 8, 4], [48, 12, 2], [50, 16, 1], [64, 16, 3], [64, 4, 8]] as const) {
    const state = finish(createGroups({ teams: teams(count), groups, advance }));
    const qualified = qualifiedTeams(state);
    assert.equal(new Set(qualified).size, groups * advance);
    // Zwycięzcy grup są rozstawieni najwyżej.
    assert.deepEqual(qualified.slice(0, groups), groupStandings(state).filter((_, index, rows) =>
      rows.findIndex((row) => row.group === rows[index]!.group) === index).map((row) => row.team));
    if (groups === 1) continue;
    const groupOf = new Map(groupStandings(state).map((row) => [row.team, row.group]));
    const playoffs = createPlayoffs(state);
    for (const { teamA, teamB, round } of singleEliminationMatches(playoffs)) {
      if (round === 1 && teamA && teamB) assert.notEqual(groupOf.get(teamA), groupOf.get(teamB), `${count}/${groups}/${advance}`);
    }
  }
  // Przy 4 grupach po 2 awansujące pierwsza i druga drużyna grupy są w różnych połówkach.
  const state = finish(createGroups({ teams: teams(16), groups: 4, advance: 2 }));
  const groupOf = new Map(groupStandings(state).map((row) => [row.team, row.group]));
  const opening = singleEliminationMatches(createPlayoffs(state)).filter((match) => match.round === 1);
  const half = opening.slice(0, 2).flatMap((match) => [groupOf.get(match.teamA!), groupOf.get(match.teamB!)]);
  assert.deepEqual(half.toSorted(), [1, 2, 3, 4]);
});

test('przypisanie jest najtańsze: tyle samo co przy sprawdzeniu wszystkich kolejności', () => {
  const orders = (items: number[]): number[][] => (items.length < 2 ? [items]
    : items.flatMap((item) => orders(items.filter((other) => other !== item)).map((rest) => [item, ...rest])));
  for (let seed = 1; seed <= 300; seed++) {
    const rng = random(seed);
    const size = 1 + (seed % 6);
    const costs = Array.from({ length: size }, () => Array.from({ length: size }, () => (rng() < 0.4 ? 0 : 100 ** Math.floor(rng() * 5))));
    const total = (columns: number[]) => columns.reduce((sum, column, row) => sum + costs[row]![column]!, 0);
    const found = cheapestAssignment(costs);
    assert.equal(new Set(found).size, size);
    assert.equal(total(found), Math.min(...orders(costs.map((_, index) => index)).map(total)), `ziarno ${seed}`);
  }
});

test('korekta w grupie zmienia zgodność z playoffami', () => {
  const state = finish(createGroups({ teams: teams(8), groups: 2, advance: 2 }));
  const playoffs = createPlayoffs(state);
  assert.equal(playoffsMatchQualifier(state, playoffs), true);
  // Grupa A to T1, T4, T5, T8. T5 wygrywa z T4 i wchodzi na jego miejsce.
  const match = groupMatches(state).find((entry) => [entry.teamA, entry.teamB].toSorted().join() === 'T4,T5')!;
  const corrected = updateGroups(state, match.id, { type: 'correct', result: win(match.teamA === 'T5' ? 'A' : 'B') });
  assert.equal(playoffsMatchQualifier(corrected, playoffs), false);
  throwsCode(() => createPlayoffs(updateGroups(state, match.id, { type: 'reset' })), 'INVALID_STATE');
});

test('losowe grupy: tabela jest spójna i zawsze da się zagrać playoffy', () => {
  for (let seed = 1; seed <= 500; seed++) {
    const rng = random(seed);
    const groups = 2 + (seed % 3);
    const state = finish(
      createGroups({ teams: teams(groups * 3 + Math.floor(rng() * (17 - groups * 3))), groups, advance: 2, bestOf: seed % 2 ? 1 : 3 }),
      () => (rng() < 0.5 ? 'A' : 'B'),
    );
    for (const rows of Map.groupBy(groupStandings(state), (row) => row.group).values()) {
      assert.ok(rows.every((row, index) => index === 0 || rows[index - 1]!.wins >= row.wins), `ziarno ${seed}`);
      assert.ok(rows.every((row) => row.wins + row.losses === rows.length - 1));
      assert.equal(rows.reduce((sum, row) => sum + row.roundDiff, 0), 0);
      assert.equal(rows.filter((row) => row.status === 'advanced').length, 2);
    }
    assert.equal(createPlayoffs(state).teams.length, groups * 2);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
  }
});
