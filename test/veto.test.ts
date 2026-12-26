import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIVE_DUTY, MAPS } from '../src/shared/cs2.ts';
import { readVeto } from '../src/shared/veto.ts';

const pool = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7'];

test('domyślna pula to siedem znanych map', () => {
  assert.equal(new Set(ACTIVE_DUTY).size, 7);
  assert.ok(ACTIVE_DUTY.every((map) => MAPS.includes(map)));
});

test('BO1: bany 2-3-1, stronę wybiera drużyna, która nie banowała ostatnia', () => {
  const moves = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6'];
  const before = readVeto(1, pool, 'B', moves)!;
  assert.deepEqual(before.steps.map((step) => step.team).join(''), 'BBAAAB');
  assert.deepEqual(before.next, { team: 'A', type: 'side', map: 'M7' });
  const done = readVeto(1, pool, 'B', [...moves, 'T'])!;
  assert.equal(done.next, null);
  assert.deepEqual(done.maps, [{ map: 'M7', pickedBy: null, startsCt: 'B' }]);
});

test('BO3: ban, ban, wybór, wybór, ban, ban, a stronę wybiera rywal wybierającego', () => {
  const done = readVeto(3, pool, 'A', ['M1', 'M2', 'M3', 'CT', 'M4', 'T', 'M5', 'M6'])!;
  assert.equal(done.steps.map((step) => `${step.team}${step.type}`).join(' '),
    'Aban Bban Apick Bside Bpick Aside Bban Aban');
  assert.equal(done.next, null);
  assert.deepEqual(done.maps, [
    { map: 'M3', pickedBy: 'A', startsCt: 'B' },
    { map: 'M4', pickedBy: 'B', startsCt: 'B' },
    { map: 'M7', pickedBy: null, startsCt: null },
  ]);
});

test('BO5: ban, ban i cztery wybory, a strona zawsze dotyczy właśnie wybranej mapy', () => {
  const moves = ['M1', 'M2', 'M3', 'CT', 'M4', 'T', 'M5', 'T', 'M6'];
  const before = readVeto(5, pool, 'A', moves)!;
  assert.deepEqual(before.next, { team: 'A', type: 'side', map: 'M6' });
  const done = readVeto(5, pool, 'A', [...moves, 'CT'])!;
  assert.equal(done.next, null);
  assert.deepEqual(done.maps.map((entry) => [entry.map, entry.pickedBy, entry.startsCt]), [
    ['M3', 'A', 'B'], ['M4', 'B', 'B'], ['M5', 'A', 'A'], ['M6', 'B', 'A'], ['M7', null, null],
  ]);
});

test('odrzuca niedozwolone ruchy', () => {
  assert.equal(readVeto(1, pool, 'A', ['M1', 'M1']), null);
  assert.equal(readVeto(1, pool, 'A', ['CT']), null);
  assert.equal(readVeto(3, pool, 'A', ['M1', 'M2', 'M3', 'M4']), null);
  assert.equal(readVeto(1, pool, 'A', ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'CT', 'M7']), null);
  assert.equal(readVeto(1, pool.slice(1), 'A', []), null);
});
