import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPossibleScore } from '../src/shared/cs2.ts';

test('wynik mapy zgodny z MR12 i dogrywkami MR3', () => {
  const possible = [[13, 0], [13, 11], [16, 12], [16, 14], [19, 15], [19, 17], [22, 20]];
  const impossible = [[13, 12], [12, 12], [15, 13], [16, 11], [16, 15], [17, 15], [19, 14], [5, 3], [0, 0], [13, -1], [13.5, 2]];
  for (const [a, b] of possible) {
    assert.ok(isPossibleScore({ a: a!, b: b! }), `${a}:${b}`);
    assert.ok(isPossibleScore({ a: b!, b: a! }), `${b}:${a}`);
  }
  for (const [a, b] of impossible) assert.ok(!isPossibleScore({ a: a!, b: b! }), `${a}:${b}`);
});
