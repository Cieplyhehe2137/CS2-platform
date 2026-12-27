import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayOf, isDay, monthGrid, shiftMonth, startingDay } from '../web/src/calendar.ts';

test('kalendarz: miesiąc w pełnych tygodniach od poniedziałku', () => {
  // 1 stycznia 2027 to piątek.
  const january = monthGrid('2027-01');
  assert.equal(january.length, 35);
  assert.deepEqual(january.slice(0, 5), [null, null, null, null, '2027-01-01']);
  assert.equal(january.at(-1), '2027-01-31');
  // Luty 2027 zaczyna się w poniedziałek i zajmuje równo cztery tygodnie.
  assert.deepEqual([monthGrid('2027-02').length, monthGrid('2027-02').includes(null)], [28, false]);
  // 1 sierpnia 2027 to niedziela, czyli ostatni dzień tygodnia.
  assert.equal(monthGrid('2027-08').indexOf('2027-08-01'), 6);
  assert.equal(monthGrid('2028-02').filter(Boolean).length, 29);
});

test('kalendarz: zmiana miesiąca przechodzi przez rok', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2027-01', -1), '2026-12');
});

test('kalendarz: dzień liczy się w strefie patrzącego, także tuż przed północą', () => {
  assert.equal(dayOf(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
  assert.equal(dayOf(new Date(2027, 0, 1, 0, 0)), '2027-01-01');
});

test('kalendarz: dzień z adresu musi istnieć', () => {
  for (const value of ['2026-12-30', '2028-02-29']) assert.ok(isDay(value));
  for (const value of [null, '', 'jutro', '2026-13-01', '2027-02-29', '2026-1-1']) assert.ok(!isDay(value));
});

test('kalendarz: zaczyna od dziś lub najbliższych meczów, a po turnieju od ostatnich', () => {
  const days = ['2027-01-09', '2027-01-02'];
  assert.equal(startingDay(days, '2026-12-27'), '2027-01-02');
  assert.equal(startingDay(days, '2027-01-02'), '2027-01-02');
  assert.equal(startingDay(days, '2027-01-05'), '2027-01-09');
  assert.equal(startingDay(days, '2027-02-01'), '2027-01-09');
  assert.equal(startingDay([], '2027-02-01'), undefined);
});
