// Tests for the in-memory copy of a season's strength scores
// (services/strengthCache.js), with a fake clock and a fake computation.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createStrengthCache, strengthDataChanged } from './strengthCache.js';

const SEC = 1000, MIN = 60 * SEC;
const VRC = 204;

let cache, calls, data, logs;
/** `data` is what a computation reads when it starts, like a database snapshot. */
const compute = async (seasonId) => {
  const version = data;
  calls.push({ seasonId, at: Date.now() });
  if (version === 'fail') throw new Error('database down');
  await new Promise(r => setTimeout(r, 30));   // a computation takes 30 ms
  return ['2B', '1A', '3C'].map(teamNumber => ({ teamNumber, strength: version }));
};

/** Let the clock run, with the promises in between. */
async function pass(ms) {
  for (let left = ms; left > 0; left -= 10) {
    mock.timers.tick(Math.min(10, left));
    await new Promise(r => setImmediate(r));
  }
}
/** The strength 1A is answered with, letting a first computation finish. */
async function ask(seasonId = VRC, teams = ['1A']) {
  const answer = cache.get(teams, seasonId);
  answer.catch(() => {});
  await pass(50);
  return (await answer)[0]?.strength;
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date('2026-12-12T15:00:00Z') });
  calls = []; logs = []; data = 1;
  cache = createStrengthCache({ compute, logFn: (m) => logs.push(m) });
});
afterEach(() => { cache.close(); mock.timers.reset(); });

test('a season is computed once, also for requests arriving together', async () => {
  const answers = Promise.all([cache.get(['1A'], VRC), cache.get(['3C', '2B'], VRC), cache.get(['1A'], String(VRC))]);
  await pass(50);
  const [one, two, asText] = await answers;
  assert.deepEqual(one, [{ teamNumber: '1A', strength: 1 }]);
  assert.deepEqual(two.map(r => r.teamNumber), ['2B', '3C'], 'in the computed order, not the asked one');
  assert.deepEqual(asText, one, 'the season as text is the same season');
  assert.deepEqual((await cache.get(['1A', '1A', 'NOPE'], VRC)).map(r => r.teamNumber), ['1A']);
  assert.equal(calls.length, 1);
});

test('no season or no teams: nothing to compute', async () => {
  assert.deepEqual(await cache.get(['1A'], null), []);
  assert.deepEqual(await cache.get([], VRC), []);
  assert.equal(calls.length, 0);
});

test('a change is computed at once; until then requests get the old copy without waiting', async () => {
  await ask();
  await pass(2 * MIN);
  data = 2;
  strengthDataChanged(VRC);
  assert.equal((await cache.get(['1A'], VRC))[0].strength, 1, 'old copy, no wait');
  await pass(50);
  assert.equal(await ask(), 2, 'computed without a request asking for it');
  assert.equal(calls.length, 2);
});

test('many changes: at most one computation a minute, and the last change is in it', async () => {
  await ask();
  await pass(5 * MIN);
  const from = calls.length;
  for (let i = 0; i < 20; i++) {            // a change every 10 s for 200 s
    data = 100 + i;
    strengthDataChanged(VRC);
    await pass(10 * SEC);
  }
  await pass(MIN);
  const times = calls.slice(from).map(c => c.at);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= MIN, `gap ${times[i] - times[i - 1]}`);
  assert.equal(times.length, 5);             // 0, 60, 120, 180 s, and one more for the changes after 180 s
  assert.equal(await ask(), 119);
  const done = calls.length;
  await pass(5 * MIN);
  assert.equal(calls.length, done, 'nothing changed since: not computed again');
});

test('a change while a computation runs is not lost', async () => {
  await ask();
  await pass(2 * MIN);
  data = 2;
  strengthDataChanged(VRC);
  await pass(10);                            // running, on version 2
  data = 3;
  strengthDataChanged(VRC);
  await pass(50);
  assert.equal(await ask(), 2);
  await pass(MIN);
  assert.equal(await ask(), 3);
});

test('a change during the very first computation is not lost', async () => {
  const first = cache.get(['1A'], VRC);
  data = 2;
  strengthDataChanged(VRC);
  await pass(50);
  assert.equal((await first)[0].strength, 1);
  await pass(MIN);
  assert.equal(await ask(), 2);
});

test('without any change it is computed again after 10 minutes', async () => {
  await ask();
  data = 2;                                  // changed, but nobody said so
  await pass(9 * MIN);
  assert.equal(await ask(), 1);
  await pass(MIN + SEC);
  assert.equal(await ask(), 2);
  assert.equal(calls.length, 2);
});

test('a failed computation keeps the old copy, is logged, and is tried again a minute later', async () => {
  await ask();
  await pass(2 * MIN);
  data = 'fail';
  strengthDataChanged(VRC);
  await pass(50);
  assert.equal(await ask(), 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /season 204.*database down/);
  data = 4;
  await pass(30 * SEC);
  assert.equal(calls.length, 2, 'not hammered');
  await pass(31 * SEC);
  assert.equal(await ask(), 4);
});

test('a first computation that fails is an error, and the next request tries again', async () => {
  data = 'fail';
  await assert.rejects(ask(), /database down/);
  assert.equal(cache.size(), 0);
  data = 1;
  assert.equal(await ask(), 1);
});

test('only the season that changed is computed again; without a season, all of them', async () => {
  await ask(VRC);
  await ask(197);
  await pass(2 * MIN);
  calls = [];
  strengthDataChanged(197);
  strengthDataChanged(999);                  // not kept: nothing to do
  await pass(50);
  assert.deepEqual(calls.map(c => c.seasonId), [197]);
  await pass(2 * MIN);
  calls = [];
  strengthDataChanged();
  await pass(50);
  assert.deepEqual(calls.map(c => c.seasonId).sort(), [197, 204]);
});

test('a season nobody asks for is dropped after an hour, and computed fresh when asked again', async () => {
  await ask();
  await pass(71 * MIN);
  assert.equal(cache.size(), 0);
  const count = calls.length;
  await pass(30 * MIN);
  assert.equal(calls.length, count, 'no timers left');
  data = 9;
  assert.equal(await ask(), 9);
});

test('at most maxSeasons are kept: the one asked for longest ago goes', async () => {
  cache.close();
  cache = createStrengthCache({ compute, maxSeasons: 2 });
  await ask(1);
  await ask(2);
  await ask(1);
  await ask(3);                              // 2 goes
  assert.equal(cache.size(), 2);
  calls = [];
  await ask(1);
  await ask(3);
  assert.equal(calls.length, 0);
});
