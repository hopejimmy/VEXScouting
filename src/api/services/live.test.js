// Tests for live results (live.js): tiers, rankings rule, shared refresh,
// prebuilt responses with ETag, watched-only timer refresh, the budget and
// its limits (first copies, per client, full), stuck refreshes, the finished
// events' cache, saved copies (deploys) and the copies lent to the sync.
// Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'zlib';
import pg from 'pg';
import {
  createLive, createLiveStore, classify, qualFingerprint, uniqueMatches, matchKey, rankingsDue, hotTtl, etagMatches, isEventDay, eventLocalDate, clientKey,
  LiveError, TTL,
} from './live.js';

const MIN = 60 * 1000;
const at = (s) => Date.parse(s);
// A one-day event in New York time, today
const EV = { id: 100, start: '2026-12-19T00:00:00-05:00', end: '2026-12-19T00:00:00-05:00', divisions: [{ id: 1, name: 'D1' }, { id: 2, name: 'D2' }] };
const T10 = at('2026-12-19T10:00:00-05:00');

const match = (id, red, blue, { round = 2, scheduled = null, started = null } = {}) => ({
  id, name: `M${id}`, round, instance: 1, matchnum: id, scheduled, started, field: 'F1', scored: red != null,
  alliances: [{ color: 'red', score: red ?? 0, teams: [] }, { color: 'blue', score: blue ?? 0, teams: [] }],
});
const iso = (t) => new Date(t).toISOString();

/**
 * Fake reData: matches and rankings the test changes (per division in
 * byDivision, else matches); calls and their divisions recorded. hang: a
 * function that returns a promise to wait on before answering.
 */
function fakeData(ev = EV) {
  const s = { matches: [], rankings: [], byDivision: {}, fail: false, calls: [], divs: [], events: 0, hang: null };
  s.delay = 0;
  const read = (kind, value) => async (_ev, divisionId) => {
    s.calls.push(kind);
    s.divs.push(divisionId);
    const snapshot = structuredClone(value(divisionId));
    if (s.hang) await s.hang();
    if (s.delay) await new Promise(r => setTimeout(r, s.delay));
    if (s.fail) throw new Error('VEX API 500');
    return snapshot;
  };
  s.data = {
    event: async () => (s.events++, ev),
    liveDivisionMatches: read('m', (d) => s.byDivision[d] ?? s.matches),
    liveDivisionRankings: read('r', () => s.rankings),
    divisionMatches: read('cm', (d) => s.byDivision[d] ?? s.matches),
    divisionRankings: read('cr', () => s.rankings),
  };
  return s;
}

function setup({ ev = EV, t = T10, budgetPerMin = 50, ...opts } = {}) {
  const clock = { t };
  const fake = fakeData(ev);
  const live = createLive({ data: fake.data, now: () => clock.t, budgetPerMin, log: { warn() {} }, ...opts });
  return { clock, fake, live };
}
const body = (out) => JSON.parse(out.json);
const settle = () => new Promise(r => setTimeout(r, 0));

test('event days follow the event\'s time zone; a league only on its session days', () => {
  assert.equal(eventLocalDate(EV, at('2026-12-20T03:00:00Z')), '2026-12-19', '10 pm in New York is still the 19th');
  assert.equal(isEventDay(EV, at('2026-12-20T03:00:00Z')), true);
  assert.equal(isEventDay(EV, at('2026-12-20T06:00:00Z')), false);
  const league = { start: '2026-11-01T00:00:00-07:00', end: '2027-02-01T00:00:00-07:00', sessions: ['2026-12-19'] };
  assert.equal(isEventDay(league, at('2026-12-19T12:00:00-07:00')), true);
  assert.equal(isEventDay(league, at('2026-12-20T12:00:00-07:00')), false);
});

test('tiers: hot near play, warm on the event day, cold before, done when final', () => {
  const c = (matches, t = T10, extra = {}) => classify(EV, matches, { now: t, ...extra });
  assert.equal(c([], at('2026-12-10T10:00:00-05:00')), 'cold', 'upcoming');
  assert.equal(c([], at('2026-12-18T12:00:00-05:00')), 'cold', 'the day before: no schedule yet');
  assert.equal(c([]), 'warm', 'event day, schedule not out yet');
  assert.equal(c([match(1, null, null, { scheduled: iso(T10 + 20 * MIN) })]), 'hot', 'a match due within 30 min');
  assert.equal(c([match(1, 30, 20, { started: iso(T10 - 10 * MIN) }), match(2, null, null, { scheduled: iso(T10 + 3 * 60 * MIN) })]), 'hot', 'scored 10 min ago');
  assert.equal(c([match(1, 30, 20, { started: iso(T10 - 2 * 60 * MIN) }), match(2, null, null, { scheduled: iso(T10 + 2 * 60 * MIN) })]), 'warm', 'lunch');
  assert.equal(c([match(1, 30, 20)], T10, { changedAt: T10 - 5 * MIN }), 'hot', 'results just changed (no times in the data)');
  assert.equal(c([match(1, 30, 20)], at('2026-12-20T10:00:00-05:00')), 'done', 'all played, day after');
  assert.equal(c([match(1, 30, 20), match(2, null, null)], at('2026-12-20T10:00:00-05:00')), 'cold', 'day after, results still missing');
  assert.equal(c([match(1, 30, 20)], at('2026-12-25T10:00:00-05:00')), 'done', 'finished');
});

test('qualification fingerprint: only scored qualifications, and corrections count', () => {
  const base = [match(1, 30, 20), match(2, null, null), match(3, 10, 5, { round: 1 }), match(4, 50, 40, { round: 3 })];
  const fp = qualFingerprint(base);
  assert.equal(fp, '2-1-1:30-20');
  assert.equal(qualFingerprint([...base, match(5, 70, 60, { round: 4 })]), fp, 'eliminations do not change it');
  assert.notEqual(qualFingerprint([match(1, 31, 20), ...base.slice(1)]), fp, 'a corrected score does');
  assert.equal(qualFingerprint([match(2, null, null)]), '', 'nothing scored');
});

test('match IDs re-created by RobotEvents: fingerprint unchanged; duplicates from overlapping pages dropped', () => {
  const base = [match(1, 30, 20), match(2, 10, 40), match(3, null, null)];
  const fresh = base.map(m => ({ ...m, id: m.id + 1000 }));
  assert.equal(qualFingerprint(fresh), qualFingerprint(base), 'same results, new IDs');
  assert.equal(matchKey(base[0]), '2-1-1');
  assert.equal(uniqueMatches(base), base, 'no duplicates: same array');
  const dup = { ...match(1, null, null), id: 1001 };
  assert.deepEqual(uniqueMatches([base[0], base[1], dup]).map(m => m.id), [1, 2], 'scored copy kept over a newer unscored one');
  assert.deepEqual(uniqueMatches([base[2], { ...base[2], id: 1003 }]).map(m => m.id), [1003], 'else the newer one');
});

test('a league: the same number in another session is another match, not a copy', () => {
  const q = (id, scheduled, red, blue, teams, o = {}) => ({ ...match(1, red, blue, o), id, matchnum: 1, scheduled,
    alliances: [{ color: 'red', score: red ?? 0, teams: teams.slice(0, 2).map(name => ({ team: { id: 1, name } })) },
      { color: 'blue', score: blue ?? 0, teams: teams.slice(2).map(name => ({ team: { id: 1, name } })) }] });
  const ids = (...ms) => uniqueMatches(ms).map(m => m.id);
  const A = ['1A', '2B', '3C', '4D'], B = ['1A', '3C', '2B', '5E'];
  const nov = q(1, '2026-11-05T18:00:00-05:00', 30, 20, A);
  const dec = q(2, '2026-12-03T18:00:00-05:00', 10, 40, B);
  const jan = q(3, '2027-01-07T18:00:00-05:00', null, null, A);
  assert.deepEqual(ids(nov, dec, jan), [1, 2, 3], 'three sessions, the last not played');
  assert.deepEqual(ids(nov, dec, { ...nov, id: 101 }, { ...dec, id: 102 }), [101, 102], 'copies in each session still dropped');
  assert.deepEqual(ids(nov, q(4, '2026-11-05T13:00:00-05:00', 9, 8, B)), [1, 4], 'two sessions on one day');
  assert.deepEqual(ids(nov, q(5, '2026-11-05T18:20:00-05:00', 30, 20, A)), [5], 'a copy with its time moved');
  assert.deepEqual(ids(nov, q(6, nov.scheduled, 30, 20, B)), [6], 'a copy with a team swapped');
  assert.deepEqual(ids(q(7, null, 30, 20, A), q(8, null, 10, 40, B)), [7, 8], 'no times: told apart by their teams');
  assert.deepEqual(ids(q(7, null, 30, 20, A), nov), [7], 'one time missing, same teams: a copy');
  assert.notEqual(qualFingerprint([nov, dec]), qualFingerprint([nov]), 'a new session changes the results');
});

test('rankings rule: on change, once more after, every 10 min while hot, never before the first result', () => {
  assert.equal(rankingsDue({}, '', T10, 'hot'), false);
  assert.equal(rankingsDue({ rankings: null }, 'a', T10, 'warm'), true);
  assert.equal(rankingsDue({ rankings: [], rankFp: 'a' }, 'b', T10, 'warm'), true);
  assert.equal(rankingsDue({ rankings: [], rankFp: 'a', recheck: true }, 'a', T10, 'warm'), true);
  assert.equal(rankingsDue({ rankings: [], rankFp: 'a', rankingsAt: T10 - 5 * MIN }, 'a', T10, 'hot'), false);
  assert.equal(rankingsDue({ rankings: [], rankFp: 'a', rankingsAt: T10 - 11 * MIN }, 'a', T10, 'hot'), true);
  assert.equal(rankingsDue({ rankings: [], rankFp: 'a', rankingsAt: T10 - 60 * MIN }, 'a', T10, 'warm'), false);
});

test('hot interval stretches when the budget cannot cover every hot division', () => {
  assert.equal(hotTtl(10, 50), MIN);
  assert.equal(hotTtl(100, 50), Math.ceil(100 * 1.2 / 50 * MIN));
});

test('ETag comparison is weak and handles lists', () => {
  assert.equal(etagMatches('W/"abc"', 'W/"abc"'), true);
  assert.equal(etagMatches('"abc"', 'W/"abc"'), true);
  assert.equal(etagMatches('W/"x", W/"abc"', 'W/"abc"'), true);
  assert.equal(etagMatches('*', 'W/"abc"'), true);
  assert.equal(etagMatches('W/"x"', 'W/"abc"'), false);
  assert.equal(etagMatches(undefined, 'W/"abc"'), false);
});

test('first request waits for the data; later ones are served from memory until it is due', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  const a = await live.get(100, 1);
  assert.equal(body(a).tier, 'hot');
  assert.equal(body(a).matches.length, 1);
  assert.deepEqual(body(a).rankings, []);
  assert.deepEqual(fake.calls, ['m'], 'no rankings before the first result');
  assert.equal(JSON.parse(gunzipSync(a.gzip)).eventId, 100);
  assert.equal(a.nextUpdateAt, T10 + MIN);
  assert.equal(a.maxAge, 60);
  clock.t += 30 * 1000;
  const b = await live.get(100, 1);
  assert.equal(b.etag, a.etag);
  assert.equal(b.maxAge, 30);
  assert.equal(fake.calls.length, 1, 'served from memory');
});

test('a due division serves its copy at once; the next tick runs one refresh for everyone', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  const first = await live.get(100, 1);
  clock.t += MIN;
  fake.matches = [match(1, 30, 20, { scheduled: iso(T10 + 5 * MIN), started: iso(T10 + 50 * 1000) })];
  const outs = await Promise.all([live.get(100, 1), live.get(100, 1), live.get(100, 1)]);
  assert.ok(outs.every(o => o.etag === first.etag), 'the old copy, without waiting');
  assert.equal(outs[0].maxAge, 10, 'poll again soon: a refresh is due');
  await settle();
  assert.deepEqual(fake.calls, ['m'], 'requests do not refresh by themselves');
  live.tick();
  live.tick();
  await settle();
  assert.deepEqual(fake.calls, ['m', 'm', 'r'], 'one refresh for three viewers; the first result brings rankings');
  const next = await live.get(100, 1);
  assert.notEqual(next.etag, first.etag);
  assert.equal(body(next).matches[0].alliances[0].score, 30);
  assert.ok(body(next).changedAt, 'when the results changed');
});

test('an unchanged refresh keeps the ETag, so polls get 304', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  const a = await live.get(100, 1);
  clock.t += MIN;
  live.tick();
  await settle();
  assert.equal(fake.calls.length, 2, 'refreshed by the timer');
  const b = await live.get(100, 1);
  assert.equal(b.etag, a.etag);
  assert.equal(live.notModified(`W/"other", ${a.etag}`, b.etag), true);
  assert.equal(live.notModified(undefined, b.etag), false);
  const s = live.stats();
  assert.equal(s.notModified, 1);
  assert.equal(s.requests, 2);
});

test('rankings: fetched when a qualification is scored, once more after, not for elimination results', async () => {
  const { fake, live, clock } = setup();
  const soon = { scheduled: iso(T10 + 5 * MIN) };
  const next = match(9, null, null, soon);   // a match due soon keeps the division hot
  fake.matches = [match(1, 30, 20, soon), next];
  fake.rankings = [{ rank: 1 }];
  await live.get(100, 1);
  assert.deepEqual(fake.calls, ['m', 'r']);
  const step = async () => { clock.t += MIN; await live.get(100, 1); live.tick(); await settle(); };
  await step();
  assert.deepEqual(fake.calls, ['m', 'r', 'm'], 'no change: no rankings');
  fake.matches = [match(1, 30, 20, soon), match(2, 15, 10, soon), next];
  await step();
  assert.deepEqual(fake.calls.slice(3), ['m', 'r'], 'a new result: rankings');
  await step();
  assert.deepEqual(fake.calls.slice(5), ['m', 'r'], 'once more, as RobotEvents publishes them a bit later');
  await step();
  assert.deepEqual(fake.calls.slice(7), ['m'], 'then not again');
  fake.matches.push(match(3, 80, 70, { round: 3, ...soon }));
  await step();
  assert.deepEqual(fake.calls.slice(8), ['m'], 'an elimination result does not ask for rankings');
});

test('only watched divisions are refreshed; forgotten after 30 min', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  await live.get(100, 1);
  clock.t += 2 * MIN;
  live.tick();
  await settle();
  assert.equal(fake.calls.length, 2, 'asked 2 min ago: still watched');
  clock.t += 2 * MIN;
  live.tick();
  await settle();
  assert.equal(fake.calls.length, 2, 'nobody asked for 4 min: not refreshed');
  assert.equal(live.stats().watched, 0);
  clock.t += 30 * MIN;
  live.tick();
  assert.equal(live.stats().divisions, 0);
});

test('a failed refresh keeps the old copy and backs off; a first fetch that fails is an error', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  const a = await live.get(100, 1);
  clock.t += MIN;
  fake.fail = true;
  live.tick();
  await settle();
  const b = await live.get(100, 1);
  assert.equal(b.etag, a.etag);
  assert.equal(b.checkedAt, T10, 'the age of the data stays true');
  assert.equal(b.nextUpdateAt, T10 + 2 * MIN, 'retry after a minute');
  clock.t += MIN;
  live.tick();
  await settle();
  assert.equal((await live.get(100, 1)).nextUpdateAt, T10 + 4 * MIN, 'then after 2');
  await assert.rejects(live.get(100, 2), /VEX API 500/);
  assert.equal(live.stats().refreshErrors, 3);
  const calls = fake.calls.length;
  await assert.rejects(live.get(100, 2), (e) => e instanceof LiveError && e.status === 503, 'within its back-off: not asked again');
  assert.equal(fake.calls.length, calls);
});

test('a slow first copy: the viewer gets 503 after the wait, the fetch goes on, and the next poll has it', async () => {
  const { fake, live } = setup({ firstWaitMs: 20 });
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  fake.delay = 60;
  await assert.rejects(live.get(100, 1), (e) => e instanceof LiveError && e.status === 503 && /Loading/.test(e.message));
  await new Promise(r => setTimeout(r, 80));
  const out = await live.get(100, 1);
  assert.equal(body(out).matches.length, 1);
  assert.deepEqual(fake.calls, ['m'], 'one fetch');
  assert.equal(live.stats().slowFirst, 1);
});

test('a finished event is read once through the cache and never refreshed', async () => {
  const { fake, live, clock } = setup({ t: at('2027-01-10T10:00:00-05:00') });
  fake.matches = [match(1, 30, 20)];
  fake.rankings = [{ rank: 1 }];
  const a = await live.get(100, 1);
  assert.deepEqual(fake.calls, ['cm', 'cr']);
  assert.equal(body(a).tier, 'done');
  assert.equal(a.nextUpdateAt, null);
  assert.equal(a.maxAge, 3600);
  clock.t += 20 * MIN;
  live.tick();
  await live.get(100, 1);
  await settle();
  assert.equal(fake.calls.length, 2);
});

test('unknown event or division: 404, and the event lookup is remembered for 5 min', async () => {
  const live = createLive({ data: fakeData().data, loadEvent: async (id) => (id === 100 ? EV : null), now: () => T10, log: { warn() {} } });
  await assert.rejects(live.get(5, 1), (e) => e instanceof LiveError && e.status === 404);
  await assert.rejects(live.get(100, 9), (e) => e instanceof LiveError && e.status === 404 && /Division/.test(e.message));
  let loads = 0;
  const { fake } = setup();
  const counted = createLive({ data: fake.data, loadEvent: async () => (loads++, EV), now: () => T10, log: { warn() {} } });
  fake.matches = [];
  await Promise.all([counted.get(100, 1), counted.get(100, 2), counted.get(100, 1)]);
  assert.equal(loads, 1);
});

test('budget: timer refreshes go hottest first and a deferred division is counted once', async () => {
  const { fake, live, clock } = setup({ budgetPerMin: 6 });   // main bucket of 1 call
  fake.data.event = async () => ({ ...EV, divisions: [1, 2, 3].map(id => ({ id })) });
  fake.byDivision = {
    1: [match(1, null, null, { scheduled: iso(T10 + 3 * 60 * MIN) })],   // warm
    2: [match(1, null, null, { scheduled: iso(T10 + 3 * 60 * MIN) })],   // warm
    3: [match(1, null, null, { scheduled: iso(T10 + 8 * MIN) })],        // hot
  };
  for (const d of [1, 2, 3]) await live.get(100, d);
  assert.deepEqual(fake.divs, [1, 2, 3]);
  clock.t += 5 * MIN;                                          // all due
  for (const d of [1, 2, 3]) await live.get(100, d);
  live.tick();
  await settle();
  assert.deepEqual(fake.divs.slice(3), [3], 'one call in the bucket: the hot division gets it');
  live.tick();
  live.tick();
  await settle();
  assert.equal(live.stats().deferred, 2, 'each waiting division counted once, not on every tick');
  assert.equal(TTL.hot, MIN);
});

test('budget: skills / awards calls (tryCharge) take a small allowance and leave a reserve, so watched divisions keep refreshing', async () => {
  const { fake, live, clock } = setup({ budgetPerMin: 50 });   // main bucket 8.3, reserve 4.2, extras 10 a minute
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 8 * MIN) })];   // hot
  await live.get(100, 1);
  let allowed = 0;
  for (let i = 0; i < 20; i++) if (live.tryCharge(1)) allowed++;
  assert.equal(allowed, 3, 'a burst stops at the reserve (the first copy took one call)');
  assert.equal(live.stats().extraRefused, 17);
  clock.t += MIN;                                // the watched division is due; extras try again first
  await live.get(100, 1);
  for (let i = 0; i < 20; i++) live.tryCharge(1);
  live.tick();
  await settle();
  assert.equal(fake.divs.length, 2, 'the hot division still refreshed');
  assert.equal(live.stats().deferred, 0);
  // Over 10 minutes the extras get about a fifth of the budget, never more
  let total = 0;
  for (let m = 0; m < 10; m++) {
    clock.t += MIN;
    for (let i = 0; i < 50; i++) if (live.tryCharge(1)) total++;
  }
  assert.ok(total <= 10 * 10 + 10, `extras within their allowance (${total})`);
});

test('budget: new divisions take at most their own allowance, so a watched division keeps refreshing', async () => {
  const { fake, live, clock } = setup({ budgetPerMin: 6 });
  fake.data.event = async () => ({ ...EV, divisions: Array.from({ length: 300 }, (_, i) => ({ id: i + 1 })) });
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 20 * MIN) })];   // hot
  await live.get(100, 1);
  let next = 2;
  let refused = 0;
  // A client opening a new division every 5 s for 6 minutes (no per-client limit: client unknown)
  for (let i = 0; i < 72; i++) {
    clock.t += 5000;
    await live.get(100, next).then(() => next++, (e) => { assert.equal(e.status, 503); refused++; });
    await live.get(100, 1);
    live.tick();
    await settle();
  }
  const firsts = next - 2;
  assert.ok(firsts <= 3 + 6 * 2, `first copies stay within their allowance (${firsts})`);
  assert.ok(refused > 0, 'the rest are refused (503, try again)');
  const watched = fake.divs.filter(d => d === 1).length - 1;
  assert.ok(watched >= 2, `the watched division still refreshed (${watched} times)`);
});

test('per client: at most clientFirstMax new divisions in 5 min; divisions already loaded are free', async () => {
  const { fake, live, clock } = setup({ clientFirstMax: 2 });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2, 3, 4].map(id => ({ id })) });
  await live.get(100, 1, { client: 'a' });
  await live.get(100, 2, { client: 'a' });
  await assert.rejects(live.get(100, 3, { client: 'a' }), (e) => e instanceof LiveError && e.status === 429 && e.retryAfter >= 5);
  await live.get(100, 1, { client: 'a' });
  await live.get(100, 3, { client: 'b' });
  await live.get(100, 3, { client: 'a' });
  clock.t += 5 * MIN;
  await live.get(100, 4, { client: 'a' });
  assert.equal(live.stats().clientLimited, 1);
});

test('when full, unwatched divisions are forgotten first; watched ones are never dropped for a new one', async () => {
  const { fake, live, clock } = setup({ maxDivisions: 2 });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2, 3, 4].map(id => ({ id })) });
  await live.get(100, 1);
  clock.t += 4 * MIN;
  await live.get(100, 2);
  await live.get(100, 3);                                      // 1 is unwatched: forgotten
  assert.equal(live.stats().divisions, 2);
  await assert.rejects(live.get(100, 4), (e) => e instanceof LiveError && e.status === 503 && e.retryAfter === 30);
  assert.equal(live.stats().full, 1);
  const calls = fake.calls.length;
  await live.get(100, 2);
  await live.get(100, 3);
  assert.equal(fake.calls.length, calls, 'the watched divisions kept their copies');
});

test('a refresh with no answer for a minute is given up; its late answer is ignored', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  const a = await live.get(100, 1);
  clock.t += MIN;
  let release;
  fake.matches = [match(1, 1, 0, { scheduled: iso(T10 + 5 * MIN) })];   // what the hung call will bring
  fake.hang = () => new Promise(r => { release = r; });
  live.tick();
  await settle();
  clock.t += 61 * 1000;
  await live.get(100, 1);
  live.tick();
  const s = live.stats();
  assert.equal(s.stuck, 1);
  assert.equal(s.refreshErrors, 1);
  assert.equal((await live.get(100, 1)).etag, a.etag, 'the old copy stays served');
  fake.hang = null;
  fake.matches = [match(1, 30, 20, { scheduled: iso(T10 + 5 * MIN) })];
  clock.t += MIN;
  live.tick();
  await settle();
  release();
  await settle();
  const out = await live.get(100, 1);
  assert.equal(body(out).matches[0].alliances[0].score, 30, 'the new refresh wins over the late answer');
});

test('done before the event is finished: all played, rechecked every 30 min on the live path', async () => {
  const { fake, live } = setup({ t: at('2026-12-21T10:00:00-05:00') });   // two days after
  fake.matches = [match(1, 30, 20)];
  fake.rankings = [{ rank: 1 }];
  const out = await live.get(100, 1);
  assert.equal(body(out).tier, 'done');
  assert.equal(out.nextUpdateAt, at('2026-12-21T10:00:00-05:00') + 30 * MIN);
  assert.deepEqual(fake.calls, ['m', 'r']);
});

test('changedAt moves on results, not on schedule changes', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  await live.get(100, 1);
  clock.t += MIN;
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 9 * MIN) })];
  live.tick();
  await settle();
  const moved = await live.get(100, 1);
  assert.equal(body(moved).matches[0].scheduled, iso(T10 + 9 * MIN));
  assert.equal(body(moved).changedAt, null);
  clock.t += MIN;
  fake.matches = [match(1, 30, 20, { scheduled: iso(T10 + 9 * MIN) })];
  live.tick();
  await settle();
  assert.equal(body(await live.get(100, 1)).changedAt, iso(clock.t));
  // An upload that only re-creates the IDs is not a change, and costs no rankings call
  const scoredAt = clock.t;
  clock.t += 2 * MIN;                        // the one rankings recheck after a change
  live.tick();
  await settle();
  await settle();                            // matches, then rankings
  await live.get(100, 1);                    // still watched
  const ranksBefore = fake.calls.filter(c => c === 'r').length;
  clock.t += 2 * MIN;
  fake.matches = fake.matches.map(m => ({ ...m, id: m.id + 1000 }));
  live.tick();
  await settle();
  const after = body(await live.get(100, 1));
  assert.equal(after.matches[0].id, 1001, 'the answer carries the new IDs');
  assert.equal(after.changedAt, iso(scoredAt), 'new IDs alone do not move changedAt');
  assert.equal(fake.calls.filter(c => c === 'r').length, ranksBefore, 'and fetch no rankings');
});

test('a list with a match twice (re-created between page requests) is served once', async () => {
  const { fake, live } = setup();
  fake.matches = [match(1, 30, 20), match(2, null, null), { ...match(1, null, null), id: 1001 }];
  const out = body(await live.get(100, 1));
  assert.deepEqual(out.matches.map(m => m.id), [1, 2]);
});

test('client key: IPv4 as is, IPv4-mapped unwrapped, IPv6 by /64', () => {
  assert.equal(clientKey('203.0.113.7'), '203.0.113.7');
  assert.equal(clientKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(clientKey('2001:db8:aa:bb:1:2:3:4'), '2001:db8:aa:bb::/64');
  assert.equal(clientKey('2001:db8:aa:bb::9'), '2001:db8:aa:bb::/64');
  assert.equal(clientKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(clientKey('2001:0db8:00aa:00bb::1'), clientKey('2001:db8:aa:bb::2'));
  assert.equal(clientKey(null), null);
});

test('per client: IPv6 addresses of one /64 share the limit', async () => {
  const { fake, live } = setup({ clientFirstMax: 1 });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2].map(id => ({ id })) });
  await live.get(100, 1, { client: '2001:db8:aa:bb::1' });
  await assert.rejects(live.get(100, 2, { client: '2001:db8:aa:bb::2' }), (e) => e.status === 429);
});

test('a first copy waiting on a refresh that is given up gets 503, not a crash', async () => {
  const { fake, live, clock } = setup({ firstWaitMs: 50 });
  let release;
  fake.hang = () => new Promise(r => { release = r; });
  const waiting = live.get(100, 1);
  await settle();
  clock.t += 61 * 1000;
  live.tick();                                           // given up
  release();                                             // the late answer settles the wait
  await assert.rejects(waiting, (e) => e instanceof LiveError && e.status === 503);
});

test('finished events: own cache, least recently asked dropped, outside the first-copy allowance and live slots', async () => {
  const { fake, live } = setup({ t: at('2027-01-10T10:00:00-05:00'), budgetPerMin: 2, maxFinished: 2, maxDivisions: 1 });   // allowance of 1
  fake.data.event = async () => ({ ...EV, divisions: [1, 2, 3].map(id => ({ id })) });
  fake.matches = [match(1, 30, 20)];
  await live.get(100, 1, { client: 'a' });
  await live.get(100, 2, { client: 'a' });                     // no allowance needed, no live slot taken
  await live.get(100, 1, { client: 'a' });                     // 1 asked last: 2 is dropped next
  await live.get(100, 3, { client: 'a' });
  assert.equal(live.stats().finished, 2);
  assert.equal(live.stats().divisions, 0, 'live slots untouched');
  assert.equal(live.stats().busy, 0);
  const calls = fake.calls.length;
  await live.get(100, 1);
  assert.equal(fake.calls.length, calls, '1 kept');
  await live.get(100, 2);
  assert.equal(fake.calls.length, calls + 2, '2 read again (cache)');
  assert.deepEqual(fake.calls.slice(-2), ['cm', 'cr']);
});

test('finished events still count toward the client\'s new-division limit', async () => {
  const { fake, live } = setup({ t: at('2027-01-10T10:00:00-05:00'), clientFirstMax: 1 });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2].map(id => ({ id })) });
  await live.get(100, 1, { client: 'a' });
  await assert.rejects(live.get(100, 2, { client: 'a' }), (e) => e.status === 429);
});

test('per client: at most clientWatchMax divisions watched at once; free again once one goes unwatched', async () => {
  const { fake, live, clock } = setup({ clientWatchMax: 2 });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2, 3].map(id => ({ id })) });
  await live.get(100, 1, { client: 'a' });
  clock.t += MIN;
  await live.get(100, 2, { client: 'a' });
  await live.get(100, 1, { client: 'a' });                     // already watched: fine
  await assert.rejects(live.get(100, 3, { client: 'a' }), (e) => e instanceof LiveError && e.status === 429 && e.retryAfter >= 5);
  await live.get(100, 3, { client: 'b' });                     // another client
  await live.get(100, 3);                                      // unknown client: not limited
  assert.equal(live.stats().watchLimited, 1);
  clock.t += 3.1 * MIN;                                        // a last asked for 2 over 3 min ago
  await live.get(100, 1, { client: 'a' });
  await live.get(100, 3, { client: 'a' });
  clock.t += 10 * MIN;
  live.tick();
  assert.equal(live.stats().watchers, 0, 'idle clients forgotten');
});

/** A store kept in memory, with JSON round trips like Postgres; load can be held back. */
function memStore() {
  const rows = new Map();
  return {
    rows,
    saves: 0,
    touched: [],
    hold: null,
    async save(list, touched = []) {
      this.saves++;
      for (const r of JSON.parse(JSON.stringify(list))) rows.set(r.key, r.body);
      for (const [key, checkedAt] of touched) {
        this.touched.push(key);
        if (rows.has(key) && checkedAt != null) rows.get(key).checkedAt = checkedAt;
      }
    },
    async load() {
      if (this.hold) await this.hold;
      return [...rows].map(([key, body]) => ({ key, body: JSON.parse(JSON.stringify(body)) }));
    },
  };
}

test('saved copies: watched live divisions saved every 5 min; a new run serves them at once', async () => {
  const store = memStore();
  const { fake, live, clock } = setup({ store });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2, 3].map(id => ({ id })) });
  fake.matches = [match(1, 30, 20, { started: iso(T10 - 5 * MIN) }), match(2, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  fake.rankings = [{ rank: 1, team: { name: '1A' } }];
  const first = await live.get(100, 1);
  await live.get(100, 2);
  clock.t += 4 * MIN;
  await live.get(100, 1);                                      // 2 goes unwatched
  live.tick();
  await settle();
  assert.equal(store.saves, 0, 'not before 5 min');
  clock.t += MIN;
  await live.get(100, 1);
  live.tick();
  await settle();
  assert.deepEqual([...store.rows.keys()], ['100:1'], 'only the watched division');
  assert.equal(live.stats().saved, 1);
  clock.t += 5 * MIN;
  await live.get(100, 1);
  live.tick();
  await settle();
  assert.equal(live.stats().saved, 1, 'unchanged: not written again');
  assert.deepEqual(store.touched, ['100:1'], 'but its time is updated (still recent)');
  assert.equal(store.rows.get('100:1').checkedAt, clock.t - 5 * MIN + 0, 'with when RobotEvents last confirmed it');

  // A new run (deploy): loads the copy and serves it without a first copy
  const next = setup({ store, t: clock.t + MIN });
  next.fake.data.event = fake.data.event;
  next.fake.matches = fake.matches;
  next.fake.rankings = fake.rankings;
  assert.equal(await next.live.restore(), 1);
  assert.equal(next.live.stats().watched, 0, 'loaded, not watched yet');
  const served = await next.live.get(100, 1, { client: 'a' });
  assert.equal(served.etag, first.etag, 'same ETag: polls keep getting 304');
  assert.deepEqual(body(served).rankings, fake.rankings);
  assert.deepEqual(next.fake.calls, [], 'no VEX call to serve it');
  assert.equal(next.live.stats().clientLimited + next.live.stats().busy, 0);
  assert.equal(served.nextUpdateAt, next.clock.t + 10 * 1000, 'due: the client comes back soon');
  next.live.tick();
  await settle();
  assert.deepEqual(next.fake.calls, ['m', 'r'], 'refreshed by the tick (rankings 11 min old while hot: due anyway)');
  assert.equal(next.live.stats().restored, 1);
});

test('saved copies: the rankings state is kept, so a restart costs no extra rankings call', async () => {
  const store = memStore();
  const { fake, live, clock } = setup({ store });
  fake.matches = [match(1, 30, 20, { started: iso(T10 - 5 * MIN) }), match(2, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  fake.rankings = [{ rank: 1 }];
  const first = await live.get(100, 1);
  assert.equal(await live.save(), 1);
  const next = setup({ store, t: clock.t + 2 * MIN });
  next.fake.matches = fake.matches;
  await next.live.restore();
  await next.live.get(100, 1);
  next.live.tick();
  await settle();
  assert.deepEqual(next.fake.calls, ['m'], 'matches only');
  assert.equal((await next.live.get(100, 1)).etag, first.etag, 'nothing changed: same ETag');
});

test('saved copies: a division asked for before the load finished takes the saved copy', async () => {
  const store = memStore();
  const { fake, live } = setup({ store });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2].map(id => ({ id })) });
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  await live.get(100, 1);
  await live.save();
  // New run with a first-copy allowance of 1, and the load held back
  const next = setup({ store, budgetPerMin: 2 });
  next.fake.data.event = fake.data.event;
  let release;
  store.hold = new Promise(r => { release = r; });
  const loading = next.live.restore();
  await next.live.get(100, 2);                                 // takes the only first copy
  await assert.rejects(next.live.get(100, 1), (e) => e.status === 503 && /busy/.test(e.message));
  release();
  assert.equal(await loading, 1);
  const served = await next.live.get(100, 1);
  assert.equal(body(served).matches.length, 1, 'served from the saved copy');
  assert.deepEqual(next.fake.divs, [2], 'no first copy for division 1');
});

test('saved copies: unreadable rows are skipped; an unknown tier counts as warm', async () => {
  const { gzipSync } = await import('zlib');
  const good = gzipSync(JSON.stringify({ tier: 'weird', matches: [], rankings: [] })).toString('base64');
  const store = {
    async load() {
      return [
        { key: '100:1', body: { v: 1, etag: 'W/"x"', gzip: 'bm90IGd6aXA=' } },   // not gzip
        { key: 'live:100:1', body: { v: 1, etag: 'W/"x"', gzip: good } },          // bad key
        { key: '100:1', body: { v: 2, etag: 'W/"x"', gzip: good } },               // unknown version
        { key: '100:1', body: null },
        { key: '100:2', body: { v: 1, etag: 'W/"y"', gzip: good } },
      ];
    },
    async save() {},
  };
  const { live } = setup({ store });
  assert.equal(await live.restore(), 1);
  const out = await live.get(100, 2);
  assert.equal(out.etag, 'W/"y"');
  assert.equal(live.stats().byTier.warm, 1);
});

test('saved copies: nobody watching them after a restart means no calls, and they are forgotten', async () => {
  const store = memStore();
  const { fake, live, clock } = setup({ store });
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  await live.get(100, 1);
  clock.t += 5 * MIN;
  await live.get(100, 1);
  live.tick();
  await settle();
  const next = setup({ store, t: clock.t });
  await next.live.restore();
  for (let i = 0; i < 6; i++) {
    next.clock.t += 5 * MIN;
    next.live.tick();
  }
  await settle();
  assert.deepEqual(next.fake.calls, []);
  assert.equal(next.live.stats().divisions, 0);
});

test('saved copies: a failed save is counted and tried again next time', async () => {
  const store = memStore();
  const realSave = store.save;
  store.save = async () => { throw new Error('db down'); };
  const { fake, live, clock } = setup({ store });
  fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
  await live.get(100, 1);
  clock.t += 5 * MIN;
  await live.get(100, 1);
  live.tick();
  await settle();
  assert.equal(live.stats().saveErrors, 1);
  store.save = realSave;
  assert.equal(await live.save(), 1);
});

test('limits leave no trace: a watch-cap 429 creates no division, a full 503 is not counted as watched', async () => {
  const { fake, live } = setup({ clientWatchMax: 1, maxDivisions: 1 });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2].map(id => ({ id })) });
  await live.get(100, 1, { client: 'b' });
  await assert.rejects(live.get(100, 2, { client: 'a' }), (e) => e.status === 503);   // every slot watched
  await live.get(100, 1, { client: 'a' });                     // a's refused try didn't count
  await assert.rejects(live.get(100, 2, { client: 'a' }), (e) => e.status === 503);
  assert.equal(live.stats().divisions, 1);
  const cap = setup({ clientWatchMax: 1 });
  cap.fake.data.event = fake.data.event;
  await cap.live.get(100, 1, { client: 'a' });
  await assert.rejects(cap.live.get(100, 2, { client: 'a' }), (e) => e.status === 429);
  assert.equal(cap.live.stats().divisions, 1, 'no state for the refused division');
});

test('a division seen while its event was live stays with the live ones once the event is finished', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, 30, 20)];
  await live.get(100, 1);
  clock.t = at('2026-12-22T23:00:00-05:00');                   // finished (3 days after)
  await live.get(100, 1);
  assert.deepEqual([live.stats().divisions, live.stats().finished], [1, 0]);
});

test('finished cache: a first copy stuck for a minute is given up and can be dropped', async () => {
  const { fake, live, clock } = setup({ t: at('2027-01-10T10:00:00-05:00'), maxFinished: 1, firstWaitMs: 20 });
  fake.data.event = async () => ({ ...EV, divisions: [1, 2, 3].map(id => ({ id })) });
  let release;
  fake.hang = () => new Promise(r => { release = r; });
  await assert.rejects(live.get(100, 1), (e) => e.status === 503);
  fake.hang = null;
  await live.get(100, 2);                                      // 1 still loading: kept, cache over its size
  assert.equal(live.stats().finished, 2);
  clock.t += 61 * 1000;
  await live.get(100, 3);                                      // room: 1 is given up, then dropped with 2
  assert.equal(live.stats().finished, 1, 'the stuck one was given up and dropped');
  assert.equal(live.stats().stuck, 1);
  release();
});

test('recent matches for the background sync: only when RobotEvents was asked in the last 5 min', async () => {
  const { fake, live, clock } = setup();
  fake.matches = [match(1, 30, 20), match(2, null, null, { scheduled: iso(T10 + 3 * 60 * MIN) })];   // warm: every 5 min
  assert.equal(live.recentMatches(100, 1), null, 'not loaded');
  await live.get(100, 1);
  assert.deepEqual(live.recentMatches(100, 1).map(m => m.id), [1, 2]);
  clock.t += 6 * MIN;
  assert.equal(live.recentMatches(100, 1), null, 'too old');
  assert.equal(live.stats().syncReused, 1);
});

// Needs a throwaway Postgres (TEST_DATABASE_URL), like eventSync.test.js
test('saved copies in Postgres: written, re-stamped, loaded again when recent; old ones left out and deleted', {
  skip: process.env.TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL not set',
}, async () => {
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.connect();
  await admin.query('CREATE SCHEMA IF NOT EXISTS live_test');
  await admin.end();
  const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: '-c search_path=live_test' });
  try {
    await pool.query('DROP TABLE IF EXISTS re_live_copies');
    const store = createLiveStore(pool);
    await store.ensureSchema();
    await store.ensureSchema();                                // idempotent
    await pool.query(`INSERT INTO re_live_copies (key, body, saved_at) VALUES
      ('9:9', '{"v":1}', now() - interval '40 minutes'),
      ('8:8', '{"v":1}', now() - interval '2 days')`);
    const { fake, live, clock } = setup({ store });
    fake.matches = [match(1, null, null, { scheduled: iso(T10 + 5 * MIN) })];
    const first = await live.get(100, 1);
    clock.t += 5 * MIN;
    await live.get(100, 1);
    assert.equal(await live.save(), 1);
    assert.deepEqual((await pool.query('SELECT key FROM re_live_copies ORDER BY key')).rows.map(r => r.key), ['100:1', '9:9'],
      'a day old: deleted');
    await pool.query(`UPDATE re_live_copies SET saved_at = now() - interval '20 minutes' WHERE key = '100:1'`);
    live.tick();                                               // refreshed, nothing changed
    await settle();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(await live.save(), 0, 'unchanged: not written');
    const [{ age, checked }] = (await pool.query(
      `SELECT extract(epoch FROM now() - saved_at) AS age, body->>'checkedAt' AS checked FROM re_live_copies WHERE key = '100:1'`)).rows;
    assert.ok(Number(age) < 60, 're-stamped');
    assert.equal(Number(checked), clock.t, 'checkedAt updated with it');
    clock.t += MIN;                                            // due again
    fake.matches =[match(1, 30, 20, { started: iso(T10 + 4 * MIN) })];
    live.tick();
    await settle();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(await live.save(), 1, 'changed: written again (upsert)');
    assert.deepEqual((await store.load()).map(r => r.key), ['100:1'], '40 min old: not loaded');
    const next = setup({ store, t: clock.t });
    assert.equal(await next.live.restore(), 1);
    const served = await next.live.get(100, 1);
    assert.notEqual(served.etag, first.etag);
    assert.equal(body(served).matches[0].alliances[0].score, 30, 'the latest copy');
  } finally {
    await pool.end();
  }
});
