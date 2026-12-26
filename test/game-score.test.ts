import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEvent, gameResult, gameView } from '../src/server/game-score.ts';
import type { GameState } from '../src/server/game-score.ts';
import { chatText } from '../src/server/game-server.ts';

const start: GameState = { phase: 'loaded', paused: 0, maps: [] };
const round = (a: number, b: number, map = 0, event = 'round_end') =>
  ({ event, map_number: map, team1: { score: a }, team2: { score: b } });
const play = (events: Record<string, unknown>[], from = start) => events.reduce(applyEvent, from);

test('cofnięcie rundy skreśla późniejsze wyniki, a zgubione zdarzenie zostawia dziurę', () => {
  const state = play([{ event: 'going_live' }, round(1, 0), round(2, 0), round(2, 2), round(3, 2)]);
  assert.deepEqual(state.maps[0]!.rounds, [[1, 0], [2, 0], null, [2, 2], [3, 2]]);
  const back = play([{ event: 'backup_loaded', map_number: 0, round_number: 2 }], state);
  assert.deepEqual(gameView(back, ['Nuke'], true), {
    phase: 'live', paused: false, maps: [{ map: 'Nuke', a: 2, b: 0 }],
    restorable: [{ round: 0, a: 0, b: 0 }, { round: 1, a: 1, b: 0 }, { round: 2, a: 2, b: 0 }],
  });
  assert.deepEqual(gameView(back, ['Nuke'], false)!.restorable, []);
  // Bez zdarzenia o cofnięciu wystarczy pierwsza runda po nim.
  assert.deepEqual(play([round(2, 1)], state).maps[0]!.rounds, [[1, 0], [2, 0], [2, 1]]);
  // Runda bez zwycięzcy powtarza stary wynik.
  assert.deepEqual(play([round(3, 2)], state), state);
});

test('wynik powstaje tylko wtedy, gdy jasno rozstrzyga mecz', () => {
  const names = ['Nuke', 'Mirage', 'Dust II'];
  const after = (...events: Record<string, unknown>[]) => gameResult(play(events).maps, names, 3);
  assert.equal(after(round(13, 7)), null);
  assert.deepEqual(after(round(13, 7), round(14, 16, 1), round(13, 2, 2)), {
    kind: 'played', maps: [{ map: 'Nuke', a: 13, b: 7 }, { map: 'Mirage', a: 14, b: 16 }, { map: 'Dust II', a: 13, b: 2 }],
  });
  assert.equal(after(round(13, 7), round(9, 5, 1)), null); // przerwany mecz
  assert.equal(after(round(13, 7), round(13, 2, 2)), null); // zgubiona cała mapa
  assert.equal(gameResult(play([round(13, 7)]).maps, [], 1), null);
});

test('między mapami trwa rozgrzewka, więc można wymusić start, a nie można cofać', () => {
  const between = play([{ event: 'going_live' }, round(12, 7), round(13, 7), round(13, 7, 0, 'map_result')]);
  assert.equal(between.phase, 'loaded');
  assert.deepEqual(gameView(between, ['Nuke', 'Mirage'], true)!.restorable, []);
  assert.equal(play([round(13, 7)], between).phase, 'loaded'); // spóźniona ostatnia runda
  assert.equal(play([{ event: 'going_live' }], between).phase, 'live');
  assert.equal(play([round(1, 0, 1)], between).phase, 'live');
  assert.equal(play([{ event: 'series_end' }], between).phase, 'ended');
});

test('śmieci z serwera niczego nie zmieniają', () => {
  for (const event of [
    { event: 'x' }, round(-1, 0), round(1e9, 0), round(1, 0, 9), { event: 'round_end', map_number: 0, team1: null },
    { event: 'round_end', map_number: 0, team1: { score: '1' }, team2: { score: 0 } }, { event: 'backup_loaded', map_number: 0 },
  ]) assert.deepEqual(applyEvent(start, event), start, JSON.stringify(event));
});

test('wiadomość na czat nie przemyci komendy', () => {
  assert.equal(chatText('Pauza: 5 minut, żółci!'), 'Pauza: 5 minut, żółci!');
  assert.equal(chatText('x; quit\nquit // "y" {z} $a \\ %s'), 'x quit quit y z a s');
  assert.equal(chatText('ą'.repeat(500)).length, 120);
});
