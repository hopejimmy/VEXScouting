// Tests for the VEX API client (quota queue, cache, coalescing, stale-on-error)
// and the data layer's cache lifetimes. Run: npm test
// Persistence tests need a real Postgres: set TEST_DATABASE_URL (skipped otherwise).
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createReClient, FOREVER, MINUTE, DAY, ReError } from './reClient.js';
import { createReData, eventPhase } from './reData.js';

const BASE = 'https://vex.test/api/v2';
const DB_URL = process.env.TEST_DATABASE_URL;

/** Fake upstream: routes path -> body | (url) => body | { status, body, headers }. */
function fakeApi(routes) {
  const calls = [];
  const fetchImpl = async (url) => {
    const path = url.slice(BASE.length);
    calls.push(path);
    const key = Object.keys(routes).find(k => path === k || path.startsWith(k + '?') || path.startsWith(k + '&'));
    let r = key ? routes[key] : { status: 404, body: { message: 'not found' } };
    if (typeof r === 'function') r = r(path, calls.length);
    const res = r && r.status ? r : { status: 200, body: r };
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      headers: { 'content-type': 'application/json', ...(res.headers || {}) },
    });
  };
  return { calls, fetchImpl };
}

const client = (fetchImpl, opts = {}) =>
  createReClient({ fetchImpl, base: BASE, token: () => 't', perMinute: 6000, burst: 100, ...opts });

test('a cached answer is served without calling the API again', async () => {
  const api = fakeApi({ '/programs': { data: [{ id: 1 }] } });
  const re = client(api.fetchImpl);
  const a = await re.get('/programs', { ttl: MINUTE });
  const b = await re.get('/programs', { ttl: MINUTE });
  assert.deepEqual(a, b);
  assert.equal(api.calls.length, 1);
  assert.equal(re.stats().memHits, 1);
});

test('fetchedAt tells when the copy a page got was fetched; a stale copy keeps its time', async () => {
  let t = 1_000_000;
  let fail = false;
  const api = fakeApi({ '/programs': () => (fail ? { status: 500, body: {} } : { data: [] }) });
  const re = client(api.fetchImpl, { now: () => t });
  assert.equal(re.fetchedAt('/programs'), null);
  await re.get('/programs', { ttl: MINUTE });
  assert.equal(re.fetchedAt('/programs'), 1_000_000);
  t += 30_000;
  await re.get('/programs', { ttl: MINUTE });            // cache hit
  assert.equal(re.fetchedAt('/programs'), 1_000_000);
  t += MINUTE;
  fail = true;
  await re.get('/programs', { ttl: MINUTE });            // API fails: last copy served
  assert.equal(re.fetchedAt('/programs'), 1_000_000, 'not shown as fresh');
});

test('an expired answer is fetched again', async () => {
  let t = 1_000_000;
  const api = fakeApi({ '/programs': (p, n) => ({ data: [{ id: n }] }) });
  const re = client(api.fetchImpl, { now: () => t });
  assert.equal((await re.get('/programs', { ttl: MINUTE })).data[0].id, 1);
  t += MINUTE + 1;
  assert.equal((await re.get('/programs', { ttl: MINUTE })).data[0].id, 2);
});

test('simultaneous requests for the same thing share one API call', async () => {
  const api = fakeApi({ '/programs': { data: [] } });
  const re = client(api.fetchImpl);
  await Promise.all(Array.from({ length: 10 }, () => re.get('/programs', { ttl: MINUTE })));
  assert.equal(api.calls.length, 1);
  assert.equal(re.stats().coalesced, 9);
});

test('all: true follows pagination and caches the transformed items', async () => {
  const api = fakeApi({
    '/events/1/teams': (p) => {
      const page = Number(new URL('http://x' + p).searchParams.get('page'));
      return { meta: { current_page: page, last_page: 3 }, data: [{ number: `T${page}`, extra: 'x'.repeat(10) }] };
    },
  });
  const re = client(api.fetchImpl);
  const teams = await re.get('/events/1/teams', { all: true, ttl: MINUTE, transform: items => items.map(t => t.number) });
  assert.deepEqual(teams, ['T1', 'T2', 'T3']);
  assert.equal(api.calls.length, 3);
  assert.ok(api.calls.every(c => c.includes('per_page=250')));
});

test('calls are spaced out to stay under the quota', async () => {
  const api = fakeApi({ '/a': {}, '/b': {}, '/c': {} });
  const re = client(api.fetchImpl, { perMinute: 600, burst: 1 });   // 1 call per 100 ms
  const t0 = Date.now();
  await Promise.all(['/a', '/b', '/c'].map(p => re.get(p, { ttl: MINUTE })));
  assert.ok(Date.now() - t0 >= 180, `took ${Date.now() - t0} ms`);
});

test('a user call that cannot get a quota slot in time fails with 503', async () => {
  const api = fakeApi({ '/a': {}, '/b': {} });
  const re = client(api.fetchImpl, { perMinute: 1, burst: 1, userWaitMs: 50 });
  await re.get('/a', { ttl: MINUTE });
  await assert.rejects(re.get('/b', { ttl: MINUTE }), (err) => err instanceof ReError && err.status === 503);
  assert.equal(re.stats().busy, 1);
});

test('user calls are served before queued background work', async () => {
  const order = [];
  const api = fakeApi({ '/bg1': () => (order.push('bg1'), {}), '/bg2': () => (order.push('bg2'), {}), '/user': () => (order.push('user'), {}) });
  const re = client(api.fetchImpl, { perMinute: 1200, burst: 1 });   // 1 call per 50 ms
  const jobs = [
    re.get('/bg1', { ttl: MINUTE, priority: 'background' }),
    re.get('/bg2', { ttl: MINUTE, priority: 'background' }),
  ];
  await new Promise(r => setTimeout(r, 5));
  jobs.push(re.get('/user', { ttl: MINUTE }));
  await Promise.all(jobs);
  assert.deepEqual(order, ['bg1', 'user', 'bg2']);
});

test('live refreshes wait behind user calls and go before background work', async () => {
  const order = [];
  const route = (name) => () => (order.push(name), {});
  const api = fakeApi({ '/first': route('first'), '/bg': route('bg'), '/live': route('live'), '/user': route('user') });
  const re = client(api.fetchImpl, { perMinute: 1200, burst: 1 });   // 1 call per 50 ms
  const jobs = [re.get('/first', { ttl: MINUTE, priority: 'background' })];
  await new Promise(r => setTimeout(r, 5));
  jobs.push(re.get('/bg', { ttl: MINUTE, priority: 'background' }));
  jobs.push(re.get('/live', { ttl: MINUTE, priority: 'live' }));
  jobs.push(re.get('/user', { ttl: MINUTE }));
  await Promise.all(jobs);
  assert.deepEqual(order, ['first', 'user', 'live', 'bg']);
  assert.equal(re.stats().liveCalls, 1);
  assert.equal(re.stats().backgroundCalls, 2);
});

test('live division results: fetched fresh at live priority and stored where the pages read them', async () => {
  const ev = { id: 7, start: new Date(Date.now()).toISOString(), end: new Date(Date.now()).toISOString(), divisions: [{ id: 1 }] };
  let score = 10;
  const api = fakeApi({
    '/events/7': ev,
    '/events/7/divisions/1/matches': () => ({ meta: { last_page: 1 }, data: [{ id: 1, round: 2, scored: true, alliances: [{ color: 'red', score, teams: [] }] }] }),
    '/events/7/divisions/1/rankings': { meta: { last_page: 1 }, data: [{ rank: 1, team: { id: 5, name: '1A' }, wins: 1 }] },
  });
  const re = client(api.fetchImpl);
  const data = createReData(re);
  const live = await data.liveDivisionMatches(ev, 1);
  assert.equal(live[0].alliances[0].score, 10);
  score = 12;
  assert.equal((await data.liveDivisionMatches(ev, 1))[0].alliances[0].score, 12, 'never from the cache');
  const before = api.calls.length;
  assert.equal((await data.divisionMatches(7, 1))[0].alliances[0].score, 12, 'the page gets the live copy');
  assert.deepEqual(api.calls.slice(before), ['/events/7'], 'only the event details were asked for the matches page');
  await data.liveDivisionRankings(ev, 1);
  const afterLive = api.calls.length;
  assert.equal((await data.divisionRankings(7, 1))[0].team.name, '1A');
  assert.deepEqual(api.calls.slice(afterLive), [], 'the rankings page read the live copy');
  assert.equal(api.calls.filter(p => p.startsWith('/events/7/divisions/1/rankings')).length, 1, 'rankings asked once, by the live path');
  assert.equal(re.stats().liveCalls, 3);
});

test('a hung live call is aborted after liveTimeoutMs (504); page calls are not', async () => {
  let aborted = 0;
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    if (!init.signal) return resolve(new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } }));
    init.signal.addEventListener('abort', () => { aborted++; reject(init.signal.reason); });
  });
  const re = client(fetchImpl, { liveTimeoutMs: 30 });
  await assert.rejects(re.list('/events/1/divisions/1/matches', { priority: 'live' }), (err) => err instanceof ReError && err.status === 504);
  assert.equal(aborted, 1);
  assert.deepEqual(await re.list('/events/1/divisions/1/rankings'), [], 'a page call has no timeout signal');
});

test('when the API is over quota, the last known answer is served', async () => {
  let t = 1_000_000;
  let limited = false;
  const api = fakeApi({
    '/events/9': () => (limited ? { status: 429, body: { message: 'Too Many Attempts.' }, headers: { 'retry-after': '0' } } : { id: 9, name: 'Old name' }),
  });
  // minPauseMs 0: the retry itself gets the second 429 (not the busy timeout)
  const re = client(api.fetchImpl, { now: () => t, userWaitMs: 200, minPauseMs: 0 });
  await re.get('/events/9', { ttl: MINUTE });
  t += 2 * MINUTE;
  limited = true;
  const body = await re.get('/events/9', { ttl: MINUTE });
  assert.equal(body.name, 'Old name');
  assert.equal(re.stats().staleServed, 1);
  assert.ok(re.stats().rateLimited >= 1);
});

test('a 429 with nothing cached becomes a 503 error', async () => {
  const api = fakeApi({ '/x': { status: 429, body: {}, headers: { 'retry-after': '0' } } });
  const re = client(api.fetchImpl, { userWaitMs: 200, minPauseMs: 0 });
  await assert.rejects(re.get('/x', { ttl: MINUTE }), (err) => err.status === 503);
  assert.equal(api.calls.length, 2, 'tried, paused, retried once');
});

test('Retry-After: 0 still pauses (minPauseMs) and each pause is logged once', async () => {
  const times = [];
  const limited = () => { times.push(Date.now()); return { status: 429, body: {}, headers: { 'retry-after': '0' } }; };
  const api = fakeApi({ '/x': limited, '/y': limited });
  const re = client(api.fetchImpl, { minPauseMs: 150, userWaitMs: 2000 });
  const warn = console.warn;
  const logs = [];
  console.warn = (m) => logs.push(m);
  try {
    // Two calls hit the limit together: one pause, one log line; both retry once after it
    const results = await Promise.allSettled([re.get('/x', { ttl: MINUTE }), re.get('/y', { ttl: MINUTE })]);
    assert.ok(results.every(r => r.status === 'rejected' && r.reason.status === 503));
  } finally {
    console.warn = warn;
  }
  assert.equal(api.calls.length, 4);
  assert.ok(times[2] - times[0] >= 140, `retried after ${times[2] - times[0]} ms, not at once`);
  assert.equal(logs.length, 2, 'one line per pause (first hit, then the retry), not one per call');
  assert.match(logs[0], /rate limit hit; pausing \d+s/);
});

test('a 404 is passed on, not replaced by a stale copy', async () => {
  let t = 1_000_000;
  let gone = false;
  const api = fakeApi({ '/events/5': () => (gone ? { status: 404, body: {} } : { id: 5 }) });
  const re = client(api.fetchImpl, { now: () => t });
  await re.get('/events/5', { ttl: MINUTE });
  t += 2 * MINUTE;
  gone = true;
  await assert.rejects(re.get('/events/5', { ttl: MINUTE }), (err) => err.status === 404);
});

test('match lists: one copy per round-instance-number on every path (re-created between page requests)', async () => {
  const ev = { id: 8, start: new Date().toISOString(), end: new Date().toISOString(), divisions: [{ id: 1 }] };
  const m = (id, score) => ({ id, round: 2, instance: 1, matchnum: 1, scored: score != null, alliances: [{ color: 'red', score: score ?? 0, teams: [] }] });
  const other = { id: 2, round: 2, instance: 1, matchnum: 2, scored: false, alliances: [] };
  const api = fakeApi({
    '/events/8': ev,
    '/events/8/divisions/1/matches': () => ({ meta: { last_page: 1 }, data: [m(1, 30), other, m(1001, null)] }),
    '/events/8/divisions/1/rankings': { meta: { last_page: 1 }, data: [] },
  });
  const data = createReData(client(api.fetchImpl));
  const ids = (ms) => ms.map(x => x.id);
  assert.deepEqual(ids(await data.divisionMatches(8, 1)), [1, 2], 'pages: the scored copy');
  assert.deepEqual(ids(await data.liveDivisionMatches(ev, 1)), [1, 2], 'live');
  assert.deepEqual(ids((await data.refreshDivisionResults(ev, 1)).matches), [1, 2], 'event sync');
});

test('eventPhase: finished three days after the end, live from a day before the start', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  assert.equal(eventPhase({ start: '2026-11-01T09:00:00Z', end: '2026-11-02T18:00:00Z' }, now), 'finished');
  assert.equal(eventPhase({ start: '2026-12-05T09:00:00Z', end: '2026-12-05T18:00:00Z' }, now), 'live');
  assert.equal(eventPhase({ start: '2026-12-08T09:00:00Z', end: '2026-12-08T18:00:00Z' }, now), 'live');
  assert.equal(eventPhase({ start: '2026-12-20T09:00:00Z', end: '2026-12-20T18:00:00Z' }, now), 'upcoming');
});

test('team events prime the event cache, so an event page needs no extra call', async () => {
  const ev = { id: 77, name: 'Past Event', start: '2025-01-10T09:00:00Z', end: '2025-01-10T18:00:00Z', season: { id: 197, name: 'S' }, divisions: [{ id: 1, name: 'D1' }], location: {} };
  const api = fakeApi({
    '/teams/5/events': { meta: { current_page: 1, last_page: 1 }, data: [ev] },
    '/events/77/divisions/1/matches': { meta: { current_page: 1, last_page: 1 }, data: [{ id: 1, alliances: [{ color: 'red', teams: [{ team: { id: 5, name: '5A' } }] }], event: { big: 'x' } }] },
  });
  const data = createReData(client(api.fetchImpl));
  await data.teamEvents(5, 197, { isCurrentSeason: false });
  const matches = await data.divisionMatches(77, 1);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].event, undefined, 'match objects are slimmed before caching');
  assert.deepEqual(api.calls.map(c => c.split('?')[0]), ['/teams/5/events', '/events/77/divisions/1/matches']);
});

test('an unknown team number is cached briefly, a known one for long', async () => {
  let t = 1_000_000;
  const api = fakeApi({ '/teams': (p) => (p.includes('1A') ? { data: [{ id: 11, number: '1A' }] } : { data: [] }) });
  const data = createReData(client(api.fetchImpl, { now: () => t }));
  assert.deepEqual(await data.teamByNumber('1a', 'VRC'), { id: 11, number: '1A' });
  assert.equal(await data.teamByNumber('ZZZ', 'VRC'), null);
  t += 2 * 60 * MINUTE;
  await data.teamByNumber('1A', 'VRC');
  await data.teamByNumber('ZZZ', 'VRC');
  assert.equal(api.calls.filter(c => c.includes('1A')).length, 1);
  assert.equal(api.calls.filter(c => c.includes('ZZZ')).length, 2);
});

test('persistent cache (Postgres)', { skip: !DB_URL && 'set TEST_DATABASE_URL to run' }, async (t) => {
  const pool = new pg.Pool({ connectionString: DB_URL });
  t.after(() => pool.end());
  await pool.query('DROP TABLE IF EXISTS re_cache');

  const finished = { id: 31, name: 'Done', start: '2025-03-01T09:00:00Z', end: '2025-03-01T18:00:00Z', season: { id: 197 }, divisions: [{ id: 1, name: 'D' }] };
  const api = fakeApi({
    '/events/31': finished,
    '/events/31/divisions/1/matches': { meta: { current_page: 1, last_page: 1 }, data: [{ id: 1, alliances: [] }] },
    '/programs': { data: [] },
  });

  const first = client(api.fetchImpl);
  first.attachPool(pool);
  await first.ensureSchema();
  const data = createReData(first);
  await data.divisionMatches(31, 1);
  await first.get('/programs', { ttl: MINUTE });   // short-lived: memory only

  const { rows } = await pool.query('SELECT key, expires_at FROM re_cache ORDER BY key');
  assert.deepEqual(rows.map(r => [r.key, r.expires_at]), [
    ['all:/events/31/divisions/1/matches', null],
    ['get:/events/31', null],
  ]);

  // A new process (fresh memory) reads finished data from Postgres, not the API.
  const callsBefore = api.calls.length;
  const second = client(api.fetchImpl);
  second.attachPool(pool);
  const again = await createReData(second).divisionMatches(31, 1);
  assert.equal(again.length, 1);
  assert.equal(api.calls.length, callsBefore);
  assert.equal(second.stats().dbHits, 2);

  // Pruning drops only rows that expired more than a week ago.
  await pool.query(`INSERT INTO re_cache (key, body, expires_at) VALUES ('old', '{}', now() - interval '8 days'), ('recent', '{}', now() - interval '1 day')`);
  assert.equal(await second.pruneExpired(), 1);
  const keys = (await pool.query('SELECT key FROM re_cache ORDER BY key')).rows.map(r => r.key);
  assert.deepEqual(keys, ['all:/events/31/divisions/1/matches', 'get:/events/31', 'recent']);
  assert.equal(FOREVER, Infinity);
  assert.ok(DAY > 0);
});

test('a live call waiting longer than liveWaitMs for a quota slot gives up (503)', async () => {
  const api = fakeApi({ '/a': { data: [] } });
  const re = client(api.fetchImpl, { perMinute: 1, burst: 1, liveWaitMs: 30 });
  await re.list('/a', { priority: 'live' });             // takes the only slot
  await assert.rejects(re.list('/b', { priority: 'live' }), (err) => err instanceof ReError && err.status === 503);
  assert.equal(api.calls.length, 1);
});
