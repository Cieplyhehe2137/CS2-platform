import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createGroups, createNextStage, createSingleElimination, createSwiss, groupMatches, groupStandings, isQualifierFinished,
  matchesQualifier, proposeSwissRound, publishSwissRound, qualifiedTeams, setGroupsWithdrawal, splitIntoGroups,
  swissMatches, updateGroups, updateSwiss,
} from '../src/engine/index.ts';
import type { GroupsState, SwissState } from '../src/engine/index.ts';
import { PRESETS } from '../src/shared/presets.ts';
import { allowedTeamCounts, findMisfit, MAX_STAGES, splitByStage, stuckStage } from '../src/shared/tournament.ts';
import type { StageConfig } from '../src/shared/tournament.ts';
import { random, teams, throwsCode, win } from './helpers.ts';

const swiss: StageConfig = { format: 'swiss', bestOf: 1, decidingBestOf: 1 };
const groups = (count: number, advance: number): StageConfig => ({ format: 'groups', bestOf: 1, groups: count, advance });
const single: StageConfig = { format: 'single_elimination', bestOf: 1, finalBestOf: 1, thirdPlace: false };

function playGroups(state: GroupsState, rng: () => number): GroupsState {
  let next = state;
  for (const { id, status } of groupMatches(state)) {
    if (status === 'ready') next = updateGroups(next, id, { type: 'report', result: win(rng() < 0.5 ? 'A' : 'B') });
  }
  return next;
}

function playSwiss(state: SwissState, rng: () => number): SwissState {
  let next = state;
  while (!isQualifierFinished(next)) {
    next = publishSwissRound(next, proposeSwissRound(next).pairs);
    for (const { id, status } of swissMatches(next)) {
      if (status === 'ready') next = updateSwiss(next, id, { type: 'report', result: win(rng() < 0.5 ? 'A' : 'B') });
    }
  }
  return next;
}

test('liczba drużyn musi pasować do każdej kolejnej fazy', () => {
  assert.deepEqual(allowedTeamCounts([swiss, swiss, single]), [16]);
  assert.deepEqual(allowedTeamCounts([swiss, swiss]), [16]);
  assert.deepEqual(allowedTeamCounts([swiss, swiss, swiss]), []);
  assert.deepEqual(allowedTeamCounts([swiss, groups(2, 1)]), [16]);
  const counts = allowedTeamCounts([groups(4, 2), swiss, single]);
  assert.deepEqual([counts[0], counts.at(-1)], [12, 64]);
  assert.deepEqual(allowedTeamCounts([groups(8, 2), groups(4, 2), single])[0], 24);
  assert.deepEqual(findMisfit([groups(3, 2), swiss, single], 12), { position: 2, teams: 6 });
  assert.deepEqual(findMisfit([groups(4, 2), swiss, single], 8), { position: 1, teams: 8 });
  assert.deepEqual(stuckStage([swiss, swiss, swiss]), { position: 3, teams: 4 });
  assert.equal(stuckStage([groups(4, 2), swiss, single]), null);
});

test('drużyny dochodzące w późniejszych fazach: układ Majora', () => {
  const major = [swiss, { ...swiss, joining: 8 }, { ...swiss, joining: 8 }, single];
  assert.deepEqual(allowedTeamCounts(major), [32]);
  assert.deepEqual(splitByStage(major, teams(32)).map((entries) => [entries[0], entries.length]), [['T17', 16], ['T9', 8], ['T1', 8], [undefined, 0]]);
  assert.deepEqual(findMisfit([swiss, { ...single, joining: 8 }], 9), { position: 1, teams: 1 });
  for (const { name, teams: count, stages } of PRESETS) {
    assert.equal(findMisfit(stages, count), null, name);
    assert.ok(stages.length <= MAX_STAGES);
  }
});

test('dochodzący są w następnej fazie najwyżej, a drużyny z jednej grupy dalej się omijają', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const state = playGroups(createGroups({ teams: teams(16).map((team) => `Q${team}`), groups: 4, advance: 2 }), random(seed));
    const group = new Map(groupStandings(state).map((row) => [row.team, row.group]));
    const joiners = teams(8);
    const next = createNextStage(state, { format: 'groups', groups: 4, joining: 8 }, (order) => createGroups({ teams: order, groups: 4, advance: 1 }), undefined, joiners);
    assert.deepEqual(next.teams.slice(0, 8), joiners);
    assert.equal(matchesQualifier(state, next, joiners), true);
    assert.equal(matchesQualifier(state, next), false);
    for (const entries of splitIntoGroups(next.teams, 4)) {
      const known = entries.filter((team) => group.has(team)).map((team) => group.get(team));
      assert.equal(new Set(known).size, 2, `ziarno ${seed}`);
    }
  }
});

test('po grupach Swiss nie zaczyna się od pary z tej samej grupy', () => {
  for (const [count, size, advance] of [[4, 4, 2], [2, 6, 4], [8, 3, 2], [4, 6, 4], [2, 10, 8], [8, 4, 2], [16, 3, 1]] as const) {
    for (let seed = 1; seed <= 40; seed++) {
      const state = playGroups(createGroups({ teams: teams(count * size), groups: count, advance }), random(seed));
      const group = new Map(groupStandings(state).map((row) => [row.team, row.group]));
      const next = createNextStage(state, { format: 'swiss' }, (order) => createSwiss({ teams: order }));
      for (const [a, b] of proposeSwissRound(next).pairs) assert.notEqual(group.get(a), group.get(b), `${count}x${size}, ziarno ${seed}`);
    }
  }
});

test('po grupach kolejne grupy mieszają drużyny, a miejsca zostają w kolejności', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const state = playGroups(createGroups({ teams: teams(16), groups: 4, advance: 2 }), random(seed));
    const rows = groupStandings(state);
    const order = qualifiedTeams(state, { format: 'groups', groups: 2 });
    const winners = [0, 4, 8, 12].map((index) => rows[index]!.team);
    assert.deepEqual(order.slice(0, 4).toSorted(), winners.toSorted());
    for (const group of splitIntoGroups(order, 2)) {
      assert.equal(new Set(group.map((team) => rows.find((row) => row.team === team)!.group)).size, 4, `ziarno ${seed}`);
    }
  }
});

test('grupy, Swiss i playoffy: wycofanie przechodzi dalej, a korekta unieważnia następną fazę', () => {
  const rng = random(7);
  const first = playGroups(createGroups({ teams: teams(16), groups: 4, advance: 2 }), rng);
  const make = (order: string[]) => createSwiss({ teams: order });
  const out = qualifiedTeams(first)[0]!;
  const second = createNextStage(setGroupsWithdrawal(first, out, true), { format: 'swiss' }, make);
  assert.deepEqual(second.withdrawn, [out]);
  assert.equal(matchesQualifier(first, second), true);
  throwsCode(() => createNextStage(second, single, (order) => createSingleElimination({ teams: order })), 'INVALID_STATE');
  throwsCode(() => createNextStage(first, { format: 'swiss' }, make, teams(8).map((team) => `${team}x`)), 'INVALID_CONFIG');

  const done = playSwiss(second, rng);
  const third = createNextStage(done, single, (order) => createSingleElimination({ teams: order }));
  assert.deepEqual(third.teams, qualifiedTeams(done));
  assert.ok(!third.teams.includes(out));
  const last = swissMatches(done).findLast((match) => !match.automatic)!;
  const flipped = updateSwiss(done, last.id, { type: 'correct', result: win(last.winner === last.teamA ? 'B' : 'A') });
  assert.equal(matchesQualifier(flipped, third), false);
});
