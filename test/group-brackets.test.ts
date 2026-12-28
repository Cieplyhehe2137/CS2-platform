import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arrangeTeams, createGroupBrackets, EngineError, groupBracketMatches, groupBracketStandings, isGroupBracketsFinished, placesOf,
  qualifiedTeams, setGroupBracketsWithdrawal, singleEliminationMatches, updateGroupBrackets,
} from '../src/engine/index.ts';
import type { GroupBracketsOptions, GroupBracketsState } from '../src/engine/index.ts';
import { createPlayoffs, random, teams, throwsCode, win } from './helpers.ts';

const seedOf = (team: string | null) => Number(team!.slice(1));
const ready = (state: GroupBracketsState) => groupBracketMatches(state).filter((match) => match.status === 'ready');
/** Domyślnie wygrywa wyżej rozstawiony. */
function finish(state: GroupBracketsState, rng?: () => number): GroupBracketsState {
  let current = state;
  for (let [match] = ready(current); match; [match] = ready(current)) {
    const side = (rng ? rng() < 0.5 : seedOf(match.teamA) < seedOf(match.teamB)) ? 'A' : 'B';
    current = updateGroupBrackets(current, match.id, { type: 'report', result: win(side, match.bestOf) });
  }
  return current;
}
function tryCreate(options: GroupBracketsOptions): GroupBracketsState | null {
  try {
    return createGroupBrackets(options);
  } catch (error) {
    if (error instanceof EngineError) return null;
    throw error;
  }
}

test('GSL: pięć meczów, wygrany z meczu wygranych pierwszy, a drugi po meczu decydującym', () => {
  const start = createGroupBrackets({ teams: teams(4), groups: 1, advance: 2, openingBestOf: 1, bestOf: 3 });
  assert.deepEqual(groupBracketMatches(start).map(({ id, bestOf }) => [id, bestOf]),
    [['g1r1m1', 1], ['g1r1m2', 1], ['g1r2m1', 3], ['g1l1m1', 3], ['g1l2m1', 3]]);
  let state = start;
  for (const id of ['g1r1m1', 'g1r1m2', 'g1r2m1']) {
    const { bestOf } = groupBracketMatches(state).find((match) => match.id === id)!;
    state = updateGroupBrackets(state, id, { type: 'report', result: win('A', bestOf) });
  }
  // Awans widać od razu, mimo że grupa jeszcze gra.
  assert.deepEqual(groupBracketStandings(state).map(({ team, status }) => [team, status]),
    [['T1', 'advanced'], ['T2', 'active'], ['T3', 'active'], ['T4', 'active']]);
  assert.equal(isGroupBracketsFinished(state), false);
  state = finish(state);
  assert.deepEqual(groupBracketStandings(state).map(({ team, place, wins, losses, status }) => [team, place, wins, losses, status]),
    [['T1', 1, 2, 0, 'advanced'], ['T2', 2, 2, 1, 'advanced'], ['T3', 3, 1, 2, 'eliminated'], ['T4', 4, 0, 2, 'eliminated']]);
  throwsCode(() => updateGroupBrackets(state, 'g1r1m1', { type: 'correct', result: win('B') }), 'DEPENDENT_STARTED');
});

test('grupy IEM: osiem drużyn i trzy awanse, a zwycięzcy grup czekają w półfinale', () => {
  const state = finish(createGroupBrackets({ teams: teams(16), groups: 2, advance: 3 }));
  const qualified = qualifiedTeams(state);
  assert.deepEqual(qualified.slice(0, 2), ['T1', 'T2']);
  assert.equal(qualified.length, 6);
  const groupOf = new Map(groupBracketStandings(state).map((row) => [row.team, row.group]));
  const opening = singleEliminationMatches(createPlayoffs(state)).filter((match) => match.round === 1);
  assert.deepEqual(opening.filter((match) => match.status === 'bye').map((match) => match.teamA), ['T1', 'T2']);
  for (const { teamA, teamB } of opening) if (teamB) assert.notEqual(groupOf.get(teamA!), groupOf.get(teamB));
});

test('każdy dopuszczony układ daje dokładnie tylu awansujących, a odpada się po właściwej liczbie porażek', () => {
  const accepted = { single: new Set<number>(), double: new Set<number>() };
  for (const elimination of ['single', 'double'] as const) {
    for (let count = 4; count <= 33; count++) {
      for (const groups of [1, 2, 3, 4]) {
        for (let advance = 1; advance <= 16; advance++) {
          const start = tryCreate({ teams: teams(count), elimination, groups, advance });
          if (!start) continue;
          accepted[elimination].add(advance);
          const label = `${elimination} ${count}/${groups}/${advance}`;
          const state = finish(start, random(count * advance));
          assert.ok(isGroupBracketsFinished(state), label);
          assert.equal(new Set(groupBracketMatches(state).map((match) => match.id)).size, groupBracketMatches(state).length);
          const rows = groupBracketStandings(state);
          for (const group of Map.groupBy(rows, (row) => row.group).values()) {
            assert.deepEqual(group.map((row) => row.status === 'advanced'), group.map((_, index) => index < advance), label);
          }
          const limit = elimination === 'single' ? 1 : 2;
          for (const row of rows) {
            // Finał grupy to jeden mecz bez przewagi, więc jego przegrany mógł mieć tylko jedną porażkę.
            if (row.status === 'eliminated') assert.ok(row.losses === limit || (advance === 1 && row.place === 2), label);
            else assert.ok(row.losses < limit, label);
          }
          assert.equal(new Set(qualifiedTeams(state)).size, groups * advance, label);
          const places = [...placesOf([state]).values()];
          assert.equal(places.reduce((sum, { from, to }) => sum + (from + to) / 2, 0), count * (count + 1) / 2, label);
        }
      }
    }
  }
  assert.deepEqual([...accepted.single].toSorted((a, b) => a - b), [1, 2, 4, 8, 16]);
  assert.deepEqual([...accepted.double].toSorted((a, b) => a - b), [1, 2, 3, 4, 6, 8, 12, 16]);
});

test('odrzuca układy, w których nie wyjdzie tylu awansujących', () => {
  for (const [count, groups, advance] of [[4, 1, 4], [8, 1, 5], [8, 2, 0], [16, 1.5, 2], [9, 4, 2], [3, 1, 1]] as const) {
    throwsCode(() => createGroupBrackets({ teams: teams(count), groups, advance }), 'INVALID_CONFIG');
  }
});

test('losowe wycofania i poprawki nie psują grup', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const rng = random(seed);
    const pick = <T>(items: readonly T[]) => items[Math.floor(rng() * items.length)]!;
    let state = createGroupBrackets({ teams: teams(8 + (seed % 9)), groups: 2, advance: 2, elimination: seed % 3 === 0 ? 'single' : 'double' });
    for (let step = 0; step < 60; step++) {
      const match = pick(groupBracketMatches(state));
      const team = pick(state.teams);
      try {
        if (rng() < 0.1) state = setGroupBracketsWithdrawal(state, team, !state.withdrawn.includes(team));
        else if (match.status === 'finished') state = updateGroupBrackets(state, match.id, rng() < 0.5 ? { type: 'reset' } : { type: 'correct', result: win(pick(['A', 'B'])) });
        else state = updateGroupBrackets(state, match.id, { type: 'report', result: win(pick(['A', 'B'])) });
      } catch (error) {
        assert.ok(error instanceof EngineError, String(error));
      }
    }
    state = finish(state, rng);
    assert.equal(qualifiedTeams(state).length, 4, `ziarno ${seed}`);
  }
});

test('zamiana drużyn między grupami działa, dopóki nie zaczęły grać', () => {
  const state = createGroupBrackets({ teams: teams(8), groups: 2, advance: 2 });
  const swapped = arrangeTeams(state, ['T2', 'T1', ...teams(8).slice(2)]);
  assert.equal(groupBracketStandings(swapped).find((row) => row.team === 'T1')!.group, 2);
  const started = updateGroupBrackets(state, 'g1r1m1', { type: 'start' });
  throwsCode(() => arrangeTeams(started, swapped.teams), 'DEPENDENT_STARTED');
});
