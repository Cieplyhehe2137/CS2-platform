import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSnapshot, summarize, withRound } from '../src/server/player-stats.ts';
import type { Roster, Snapshot, Snapshots } from '../src/server/player-stats.ts';
import { adr, headshotRate, mvpOf, rating } from '../src/shared/stats.ts';
import type { StatLine } from '../src/shared/stats.ts';

const line = (changes: Partial<StatLine>): StatLine =>
  ({ rounds: 0, kills: 0, deaths: 0, assists: 0, damage: 0, headshots: 0, k2: 0, k3: 0, k4: 0, k5: 0, ...changes });
const at = (user: number, kills: number, side: 'A' | 'B' = 'A'): Snapshot => [user, side, kills, 0, 0, kills * 100, 0, 0, 0, 0, 0];

test('rating, ADR i procent strzałów w głowę', () => {
  // 20 rund, 20 zabójstw (12 pojedynczych, 4 podwójne), 14 śmierci, policzone ręcznie:
  // 1/0,679 = 1,4728; 0,3/0,317 = 0,9464; (12 + 16)/20/1,277 = 1,0963; razem (1,4728 + 0,6625 + 1,0963)/2,7.
  const player = line({ rounds: 20, kills: 20, deaths: 14, damage: 1710, headshots: 9, k2: 4 });
  assert.equal(rating(player).toFixed(3), '1.197');
  assert.equal(adr(player), 85.5);
  assert.equal(headshotRate(player), 0.45);
  assert.deepEqual([rating(line({})), adr(line({})), headshotRate(line({}))], [0, 0, 0]);
});

test('MVP musi zagrać co najmniej połowę rund', () => {
  const regular = line({ rounds: 60, kills: 45, deaths: 40 });
  const short = line({ rounds: 20, kills: 30, deaths: 2 });
  assert.equal(mvpOf([regular, short]), regular);
  assert.equal(mvpOf([regular, { ...short, rounds: 30 }])!.rounds, 30);
  assert.equal(mvpOf([]), null);
});

test('kto wyszedł, zostaje z ostatnim stanem i swoimi rundami, a rezerwowy ma tylko swoje', () => {
  let rounds: Snapshots = [];
  rounds = withRound(rounds, 1, [at(1, 1), at(2, 0)]);
  rounds = withRound(rounds, 2, [at(1, 1), at(2, 3)]);
  rounds = withRound(rounds, 4, [at(1, 2), at(3, 1)]); // zdarzenie trzeciej rundy zginęło
  assert.equal(rounds[2], null);
  const sum = summarize(rounds).map(({ id, rounds: count, kills }) => [id, count, kills]);
  assert.deepEqual(sum, [[1, 4, 2], [2, 3, 3], [3, 2, 1]]);
  // Cofnięcie mapy cofa statystyki i skreśla rezerwowego.
  assert.deepEqual(summarize(withRound(rounds, 2, [at(1, 1), at(2, 2)])).map(({ id, kills }) => [id, kills]), [[1, 1], [2, 2]]);
});

test('ze zdarzenia czytamy tylko graczy ze składów i tylko sensowne liczby', () => {
  const roster: Roster = new Map([['111', { id: 1, side: 'A' }], ['222', { id: 2, side: 'B' }]]);
  const stats = { kills: 3, deaths: 1, assists: 0, damage: 300, headshot_kills: 2, '2k': 1, '3k': 0, '4k': 0, '5k': 0, kast: 0 };
  const event = {
    team1: { players: [{ steamid: '111', name: 'x', stats }, { steamid: '999', stats }] },
    // Strona ze zgłoszenia, a nie z listy, na której akurat stał.
    team2: { players: [{ steamid: '222', stats: { ...stats, kills: -1 } }, null, 5] },
  };
  assert.deepEqual(readSnapshot(event, roster), [[1, 'A', 3, 1, 0, 300, 2, 1, 0, 0, 0]]);
  assert.deepEqual(readSnapshot({ team1: { players: 'x' }, team2: null }, roster), []);
});
