// Unit tests for the support reminder: `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_GAP_MS, QUIET_MS, REMIND_AFTER_MS, TICK_MS,
  addUse, answered, emptyReminder, isDue, isQuiet, parseReminder, showsReminder, type ReminderStore,
} from './supportReminder.ts';

const T0 = Date.UTC(2026, 11, 24, 12);
const MIN = 60 * 1000;

/** `ms` of use in one tab, tick by tick. */
function use(s: ReminderStore, start: number, ms: number): ReminderStore {
  for (let t = start; t < start + ms; t += TICK_MS) s = addUse(s, t, Math.min(t + TICK_MS, start + ms));
  return s;
}

test('due after 30 minutes of use, not before', () => {
  const almost = use(emptyReminder(), T0, REMIND_AFTER_MS - TICK_MS);
  assert.equal(isDue(almost, T0 + 30 * MIN), false);
  const s = use(almost, T0 + 40 * MIN, TICK_MS);
  assert.equal(s.usedMs, REMIND_AFTER_MS);
  assert.equal(isDue(s, T0 + 41 * MIN), true);
});

test('use adds up across visits on different days', () => {
  let s = use(emptyReminder(), T0, 12 * MIN);
  s = use(parseReminder(JSON.stringify(s)), T0 + 24 * 60 * MIN, 12 * MIN);
  assert.equal(s.usedMs, 24 * MIN, 'the time between visits is not counted');
  s = use(s, T0 + 48 * 60 * MIN, 6 * MIN);
  assert.equal(isDue(s, T0 + 49 * 60 * MIN), true);
});

test('a long gap between ticks (sleep) counts as one minute at most', () => {
  assert.equal(addUse(emptyReminder(), T0, T0 + 8 * 60 * MIN).usedMs, MAX_GAP_MS);
});

test('two windows side by side count the same minutes once', () => {
  let s = emptyReminder();
  for (let t = T0; t < T0 + 10 * MIN; t += TICK_MS) {
    if (t > T0) s = addUse(s, t - 5000, t + TICK_MS - 5000);   // window B ticks 5 s before
    s = addUse(s, t, t + TICK_MS);                             // window A
  }
  assert.equal(s.usedMs, 10 * MIN);
});

test('an answer keeps it quiet for 30 days, then 30 more minutes are needed', () => {
  const s = answered(T0);
  assert.equal(isQuiet(s, T0 + QUIET_MS - 1), true);
  assert.equal(use(s, T0 + MIN, 60 * MIN), s, 'nothing is counted while quiet');
  const later = T0 + QUIET_MS;
  assert.equal(isDue(s, later), false);
  assert.equal(isDue(use(s, later, 30 * MIN), later + 30 * MIN), true);
});

test('a changed clock neither silences it for good nor stops the counting', () => {
  const farQuiet = { usedMs: REMIND_AFTER_MS, at: 0, quietUntil: T0 + 5 * QUIET_MS };
  assert.equal(isQuiet(farQuiet, T0), false);
  assert.equal(addUse({ usedMs: 0, at: T0 + 100 * MIN, quietUntil: 0 }, T0, T0 + TICK_MS).usedMs, TICK_MS);
  assert.equal(addUse(emptyReminder(), T0, T0 - MIN).usedMs, 0, 'never negative');
});

test('parseReminder: anything unreadable counts as zero', () => {
  for (const raw of [null, '', 'x', 'null', '5', '[]', '{"usedMs":"9","at":-1,"quietUntil":null}']) {
    assert.deepEqual(parseReminder(raw), emptyReminder(), String(raw));
  }
  assert.equal(parseReminder(JSON.stringify({ usedMs: 1e12 })).usedMs, REMIND_AFTER_MS);
});

test('not on the support or admin pages', () => {
  for (const p of ['/support', '/support/thanks', '/admin', '/admin/users']) assert.equal(showsReminder(p), false, p);
  for (const p of ['/', '/rankings', '/team/1234A', '/supporters']) assert.equal(showsReminder(p), true, p);
});
