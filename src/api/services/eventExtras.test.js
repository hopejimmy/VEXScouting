// Tests for an event's skills and awards (services/eventExtras.js): combining
// RobotEvents' skills rows, cache times, awards shapes, and when the VEX API
// is asked (fake client; the mirror's awards are tested in eventSync.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOREVER, MINUTE } from './reClient.js';
import {
  combineSkills, skillsTtl, slimEventAwards, groupAwardRows, maxAgeFor, createEventExtras, SKILLS_TTL, AWARDS_REFRESH,
} from './eventExtras.js';

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Rows as /events/65927/skills sends them (recorded 2026-12-17): two per team,
// both with the team's event skills rank; 98881F and 9317C share 16th.
const row = (type, rank, score, attempts, id, name) => ({ type, rank, score, attempts, team: { id, name, code: 'MS' } });
const SKILLS_65927 = [
  row('driver', 1, 147, 3, 192589, '6333B'), row('programming', 1, 104, 3, 192589, '6333B'),
  row('driver', 2, 120, 3, 199344, '8119K'), row('programming', 2, 92, 3, 199344, '8119K'),
  row('driver', 3, 88, 3, 144492, '779A'), row('programming', 3, 93, 3, 144492, '779A'),
  row('driver', 14, 18, 3, 191648, '3576H'), row('programming', 14, 0, 0, 191648, '3576H'),
  row('driver', 16, 6, 3, 203787, '9317C'), row('programming', 16, 0, 0, 203787, '9317C'),
  row('driver', 16, 6, 3, 204839, '98881F'), row('programming', 16, 0, 0, 204839, '98881F'),
];

// Event dates are the local midnight with the event's offset, as RobotEvents sends them
const day = (ms) => new Date(Date.now() + ms).toISOString().slice(0, 10);
const event = (startMs, endMs, id = 7) => ({ id, start: `${day(startMs)}T00:00:00+00:00`, end: `${day(endMs)}T00:00:00+00:00` });
const TODAY = event(0, 0);                       // live, an event day
const LIVE_NOT_TODAY = event(-2 * DAY, -DAY);    // ended yesterday: live for 3 days more, not an event day
const FINISHED = event(-10 * DAY, -10 * DAY);
const UPCOMING = event(5 * DAY, 5 * DAY);

test('combineSkills: one row per team with total, best of each kind and attempts, by the event\'s rank', () => {
  const rows = combineSkills(SKILLS_65927);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[0], {
    rank: 1, team: { id: 192589, number: '6333B', grade: 'MS' }, total: 251,
    driver: { score: 147, attempts: 3 }, programming: { score: 104, attempts: 3 },
  });
  assert.deepEqual(rows.map(r => r.team.number), ['6333B', '8119K', '779A', '3576H', '9317C', '98881F'],
    'by rank, equal ranks by total then number');
  assert.deepEqual(rows[3].programming, { score: 0, attempts: 0 }, 'not tried yet');
  assert.deepEqual(rows.slice(4).map(r => r.rank), [16, 16], 'equal ranks kept');
});

test('combineSkills: the best row of a kind wins; unknown kinds, missing teams and empty input are ignored', () => {
  const rows = combineSkills([
    row('driver', 2, 50, 1, 1, '1A'), row('driver', 2, 70, 2, 1, '1A'), row('driver', 2, 60, 3, 1, '1A'),
    row('teamwork', 1, 500, 1, 1, '1A'), { type: 'driver', rank: 1, score: 9 },
  ]);
  assert.deepEqual(rows, [{ rank: 2, team: { id: 1, number: '1A', grade: 'MS' }, total: 70,
    driver: { score: 70, attempts: 2 }, programming: { score: 0, attempts: 0 } }]);
  assert.deepEqual(combineSkills([]), []);
  assert.deepEqual(combineSkills(null), []);
});

test('skillsTtl / maxAgeFor: for good once finished, 5 min on an event day, else 30 min', () => {
  assert.equal(skillsTtl(FINISHED), FOREVER);
  assert.equal(skillsTtl(TODAY), SKILLS_TTL.eventDay);
  assert.equal(skillsTtl(LIVE_NOT_TODAY), SKILLS_TTL.live);
  assert.deepEqual([FINISHED, TODAY, LIVE_NOT_TODAY, UPCOMING].map(e => maxAgeFor(e)), [3600, 60, 300, 300]);
});

test('awards: only those with a team winner, numbers upper-cased, by order; mirror rows give the same shape', () => {
  const api = [
    { id: 12, title: 'Design Award', order: 3, qualifications: [], teamWinners: [{ team: { id: 5, name: '20371b' } }] },
    { id: 10, title: 'Excellence Award', order: 1, qualifications: ['State'], teamWinners: [{ team: { id: 6, name: '1565A' } }] },
    { id: 11, title: 'Volunteer of the Year', order: 2, qualifications: [], teamWinners: [], individualWinners: ['Ann'] },
  ];
  const slim = slimEventAwards(api);
  assert.deepEqual(slim, [
    { id: 10, title: 'Excellence Award', order: 1, qualifications: ['State'], teams: ['1565A'] },
    { id: 12, title: 'Design Award', order: 3, qualifications: [], teams: ['20371B'] },
  ]);
  const fromRows = groupAwardRows([
    { award_id: 10, title: 'Excellence Award', award_order: 1, qualifications: ['State'], team_number: '1565A' },
    { award_id: 12, title: 'Design Award', award_order: 3, qualifications: [], team_number: '20371B' },
    { award_id: 20, title: 'Tournament Champions', award_order: 1, qualifications: [], team_number: '1A' },
    { award_id: 20, title: 'Tournament Champions', award_order: 1, qualifications: [], team_number: '2A' },
    { award_id: null },   // the event row alone (no awards yet)
  ]);
  assert.deepEqual(fromRows.map(a => [a.id, a.teams]), [[10, ['1565A']], [20, ['1A', '2A']], [12, ['20371B']]]);
});

/** A fake shared client: get() caches per path and runs transform only when it "fetches". */
function fakeClient(routes) {
  const calls = [], gets = [], primed = [];
  const cache = new Map();
  return {
    calls, gets, primed,
    async get(path, opts) {
      gets.push({ path, ...opts });
      if (cache.has(path)) return cache.get(path);
      calls.push({ path, priority: opts.priority });
      const body = opts.transform(routes[path] ?? []);
      cache.set(path, body);
      return body;
    },
    async list(path, opts) {
      calls.push({ path, priority: opts.priority });
      return routes[path] ?? [];
    },
    async prime(path, body, ttl, opts) { primed.push({ path, body, ttl, ...opts }); },
    fetchedAt: () => 1_700_000_000_000,
  };
}

test('skills: no call before the event; a live event\'s calls are charged to the live budget, a finished one\'s not', async () => {
  const routes = {
    [`/events/${TODAY.id}/skills`]: SKILLS_65927,
    '/events/8/skills': SKILLS_65927,
  };
  const client = fakeClient(routes);
  const charged = [];
  const extras = createEventExtras({ client, charge: (n) => charged.push(n) });

  assert.deepEqual(await extras.skills(UPCOMING), { teams: [], checkedAt: null });
  assert.equal(client.calls.length, 0, 'nothing asked before the event');

  const live = await extras.skills(TODAY);
  assert.equal(live.teams[0].team.number, '6333B');
  assert.equal(live.checkedAt, 1_700_000_000_000);
  assert.deepEqual(client.calls, [{ path: `/events/${TODAY.id}/skills`, priority: 'live' }]);
  assert.equal(client.gets[0].ttl, SKILLS_TTL.eventDay);
  assert.equal(client.gets[0].all, true);
  assert.deepEqual(charged, [1]);

  await extras.skills(TODAY);
  assert.equal(client.calls.length, 1, 'a cached copy costs nothing');
  assert.deepEqual(charged, [1]);

  await extras.skills({ ...FINISHED, id: 8 });
  assert.deepEqual(client.calls[1], { path: '/events/8/skills', priority: 'user' });
  assert.equal(client.gets.at(-1).ttl, FOREVER);
  assert.deepEqual(charged, [1], 'finished: outside the live budget');
  assert.equal(extras.stats().skillsCalls, 2);
});

test('storeFinalSkills: fetched at background priority, combined and kept for good', async () => {
  const client = fakeClient({ '/events/9/skills': SKILLS_65927 });
  const extras = createEventExtras({ client });
  const teams = await extras.storeFinalSkills({ ...FINISHED, id: 9 });
  assert.equal(teams.length, 6);
  assert.deepEqual(client.calls, [{ path: '/events/9/skills', priority: 'background' }]);
  assert.deepEqual(client.primed.map(p => [p.path, p.ttl, p.all, p.background]), [['/events/9/skills', FOREVER, true, true]]);
  assert.equal(client.primed[0].body[0].total, 251);
});

test('awards without the mirror: from the API through the cache; nothing asked before the event', async () => {
  const client = fakeClient({
    '/events/8/awards': [{ id: 1, title: 'Excellence Award', order: 1, teamWinners: [{ team: { name: '1a' } }] }],
  });
  const extras = createEventExtras({ client });
  assert.deepEqual(await extras.awards(UPCOMING), { awards: [], syncedAt: null });
  assert.equal(client.calls.length, 0);
  const out = await extras.awards({ ...FINISHED, id: 8 });
  assert.deepEqual(out.awards, [{ id: 1, title: 'Excellence Award', order: 1, qualifications: [], teams: ['1A'] }]);
  assert.equal(out.syncedAt, new Date(1_700_000_000_000).toISOString());
  assert.equal(client.gets[0].ttl, FOREVER);
});

test('awards from the mirror: on an event day, a copy older than 10 min is refreshed in the background, at most every 10 min', async () => {
  let t = Date.now();
  let syncedAt = new Date(t - 20 * MINUTE);
  const pool = {
    async query() {
      return { rows: [{ awards_synced_at: syncedAt, award_id: 1, title: 'Excellence Award', award_order: 1, qualifications: [], team_number: '1A' }] };
    },
  };
  const client = fakeClient({ [`/events/${TODAY.id}/awards`]: [{ id: 1, title: 'Excellence Award', order: 1, teamWinners: [] }] });
  const stored = [], charged = [];
  const extras = createEventExtras({
    client, db: () => pool, now: () => t,
    charge: (n) => charged.push(n),
    storeAwards: async (id, items) => { stored.push([id, items.length]); },
  });

  const out = await extras.awards(TODAY);
  assert.deepEqual(out.awards.map(a => a.teams), [['1A']], 'served from the mirror at once');
  assert.equal(out.syncedAt, syncedAt.toISOString());
  await new Promise(r => setImmediate(r));
  assert.deepEqual(client.calls, [{ path: `/events/${TODAY.id}/awards`, priority: 'live' }]);
  assert.deepEqual(stored, [[TODAY.id, 1]]);
  assert.deepEqual(charged, [1]);

  t += 5 * MINUTE;               // still old in the mirror, but asked 5 min ago
  await extras.awards(TODAY);
  await new Promise(r => setImmediate(r));
  assert.equal(client.calls.length, 1);

  t += AWARDS_REFRESH;            // 10 min later: asked again
  await extras.awards(TODAY);
  await new Promise(r => setImmediate(r));
  assert.equal(client.calls.length, 2);

  t += AWARDS_REFRESH;
  syncedAt = new Date(t - 2 * MINUTE);   // fresh in the mirror: not asked
  await extras.awards(TODAY);
  await new Promise(r => setImmediate(r));
  assert.equal(client.calls.length, 2);

  // Not on other days, nor for finished events
  syncedAt = new Date(t - DAY);
  t += AWARDS_REFRESH;
  await extras.awards({ ...LIVE_NOT_TODAY, id: TODAY.id });
  await extras.awards({ ...FINISHED, id: TODAY.id });
  await new Promise(r => setImmediate(r));
  assert.equal(client.calls.length, 2);
  assert.equal(extras.stats().awardsRefreshes, 2);
});

test('awards refresh failures are counted and logged, the mirror copy is still served', async () => {
  const pool = { async query() { return { rows: [{ awards_synced_at: new Date(Date.now() - HOUR), award_id: null }] }; } };
  const client = fakeClient({});
  client.list = async () => { throw new Error('boom'); };
  const extras = createEventExtras({ client, db: () => pool, storeAwards: async () => {} });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const out = await extras.awards(TODAY);
    assert.deepEqual(out.awards, []);
    await new Promise(r => setImmediate(r));
    assert.equal(extras.stats().awardsRefreshErrors, 1);
  } finally {
    console.warn = warn;
  }
});
