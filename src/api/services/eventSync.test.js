// Tests for the background event sync (services/eventSync.js): what each round
// fetches by event phase, where it stores it, the call budget, and back-off.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://... node --test
// The VEX API is a fake fetch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createReClient, MINUTE } from './reClient.js';
import { createReData } from './reData.js';
import { createEventSync } from './eventSync.js';
import { createMirror, teamsMaxAgeMs } from './mirror.js';
import { createEventExtras } from './eventExtras.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const skip = DB_URL ? false : 'TEST_DATABASE_URL not set';
const BASE = 'https://vex.test/api/v2';
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// ---- fake VEX API ----------------------------------------------------------
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const ev = (id, start, end, divisions = [1], season = 204) => ({
  id, sku: `RE-${id}`, name: `Event ${id}`, start: iso(start), end: iso(end),
  season: { id: season, name: 'S' }, program: { id: 1, code: 'V5RC' }, location: { city: 'X' },
  divisions: divisions.map(d => ({ id: d, name: `Div ${d}` })), level: 'Other', event_type: 'tournament',
});
const EVENTS = {
  204: [
    ev(1001, -12 * DAY, -10 * DAY),          // finished
    ev(1002, -2 * HOUR, DAY, [1, 2]),        // live, two divisions
    ev(1003, 3 * DAY, 3 * DAY),              // starts within 7 days
    ev(1004, 60 * DAY, 60 * DAY),            // starts in two months
    ev(1005, -20 * DAY, -20 * DAY),          // finished, gone from the API
  ],
  196: [ev(2001, -300 * DAY, -300 * DAY, [1], 196)],
  205: [
    ev(3001, -40 * DAY, 60 * DAY, [1], 205),   // a league: live for months
    ev(3002, -HOUR, DAY, [1], 205),            // a weekend event, live now
  ],
};
const team = (id, number) => ({ id, number, team_name: `T${number}`, organization: 'Org', grade: 'High School' });
const routes = {};
let failing = {};   // path prefix -> HTTP status
for (const [season, events] of Object.entries(EVENTS)) {
  routes[`/events?season[]=${season}`] = events;
  for (const e of events) {
    routes[`/events/${e.id}/teams`] = [team(e.id * 10 + 1, `${e.id}a`), team(e.id * 10 + 2, `${e.id}B`)];
    routes[`/events/${e.id}/awards`] = [
      { id: e.id * 100 + 1, title: 'Excellence Award', order: 1, qualifications: ['World Championship'],
        teamWinners: [{ team: { id: e.id * 10 + 1, name: `${e.id}a` } }, { team: { id: e.id * 10 + 2, name: `${e.id}B` } }] },
      { id: e.id * 100 + 2, title: 'Volunteer Award', order: 2, qualifications: [], teamWinners: [] },
    ];
    for (const d of e.divisions) {
      routes[`/events/${e.id}/divisions/${d.id}/rankings`] = [{ rank: 1, team: { id: e.id * 10 + 1, name: `${e.id}a` }, wins: 3 }];
      routes[`/events/${e.id}/divisions/${d.id}/matches`] = [{ id: e.id * 1000 + d.id, name: 'Q1', alliances: [] }];
    }
  }
}
routes['/events/1005/teams'] = { status: 404 };
// Per-team endpoints, used only when the mirror cannot answer
routes['/teams/10011/events?season[]=204'] = [EVENTS[204][0]];
routes['/teams/10011/awards?season[]=204'] = [];

const calls = [];
async function fetchImpl(url) {
  const path = url.slice(BASE.length).replace(/[?&]per_page=250&page=\d+$/, '');
  calls.push(path);
  const failed = Object.keys(failing).find(p => path.startsWith(p));
  const r = failed ? { status: failing[failed] } : routes[path];
  if (!r) return new Response('{"message":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } });
  if (r.status) return new Response('{"message":"x"}', { status: r.status, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify({ meta: { current_page: 1, last_page: 1 }, data: r }),
    { status: 200, headers: { 'content-type': 'application/json' } });
}

// ---- setup -------------------------------------------------------------------
let pool;
before(async () => {
  if (skip) return;
  // Own schema: test files run in parallel, and reClient.test.js also
  // recreates re_cache.
  const admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  await admin.query('CREATE SCHEMA IF NOT EXISTS event_sync_test');
  await admin.end();
  pool = new pg.Pool({ connectionString: DB_URL, options: '-c search_path=event_sync_test' });
});
after(async () => { if (pool) await pool.end(); });

const rows = async (sql, params) => (await pool.query(sql, params)).rows;

async function setup({ budget = 1000, current = { VRC: 204, VEXIQ: null }, onResults = null, liveMatches = null, finalSkills = null } = {}) {
  for (const t of ['re_cache', 're_events', 're_event_teams', 're_event_awards', 're_sync_seasons']) {
    await pool.query(`DROP TABLE IF EXISTS ${t}`);
  }
  calls.length = 0;
  failing = {};
  const client = createReClient({ fetchImpl, base: BASE, token: () => 't', perMinute: 60000, burst: 1000 });
  client.attachPool(pool);
  await client.ensureSchema();
  const data = createReData(client);
  const sync = createEventSync({ pool, client, data, currentSeasons: async () => current, budget, onResults, liveMatches, finalSkills });
  await sync.ensureSchema();
  return { client, data, sync };
}

// ---- tests -------------------------------------------------------------------
test('first round: lists the season and syncs each event by its phase, live first', { skip }, async () => {
  const { client, sync } = await setup();
  const summary = await sync.tick();
  assert.equal(summary.stoppedBy, 'done');
  assert.equal(summary.lists, 1);
  assert.equal(summary.events, 5);
  assert.equal(summary.calls, calls.length, 'every call counted as background');
  assert.equal(client.stats().backgroundCalls, calls.length);

  // Live event first
  const firstEventCall = calls.findIndex(c => /^\/events\/\d+\//.test(c));
  assert.match(calls[firstEventCall], /^\/events\/1002\//);

  const state = Object.fromEntries((await rows(`
    SELECT id, teams_synced_at IS NOT NULL AS teams, results_synced_at IS NOT NULL AS results,
           awards_synced_at IS NOT NULL AS awards, final_at IS NOT NULL AS final, last_error
      FROM re_events ORDER BY id`)).map(r => [r.id, r]));
  assert.deepEqual(state[1001], { id: 1001, teams: true, results: true, awards: true, final: true, last_error: null });
  assert.deepEqual(state[1002], { id: 1002, teams: true, results: true, awards: true, final: false, last_error: null });
  assert.deepEqual(state[1003], { id: 1003, teams: true, results: false, awards: false, final: false, last_error: null });
  assert.deepEqual(state[1004], { id: 1004, teams: true, results: false, awards: false, final: false, last_error: null });
  assert.equal(state[1005].final, true, 'a 404 event is not asked for again');
  assert.match(state[1005].last_error, /^404/);

  // Upcoming events: teams only
  assert.ok(!calls.some(c => /^\/events\/100[34]\/(awards|divisions)/.test(c)));
  // Both divisions of the live event
  assert.ok(calls.includes('/events/1002/divisions/2/matches'));

  // Teams and awards tables (numbers upper-cased; awards without a team left out)
  assert.deepEqual(await rows(`SELECT team_id, team_number, program FROM re_event_teams WHERE event_id = 1001 ORDER BY team_id`),
    [{ team_id: 10011, team_number: '1001A', program: 'VRC' }, { team_id: 10012, team_number: '1001B', program: 'VRC' }]);
  assert.deepEqual(await rows(`SELECT award_id, team_number, title, qualifications FROM re_event_awards WHERE event_id = 1001 ORDER BY team_id`), [
    { award_id: 100101, team_number: '1001A', title: 'Excellence Award', qualifications: ['World Championship'] },
    { award_id: 100101, team_number: '1001B', title: 'Excellence Award', qualifications: ['World Championship'] },
  ]);

  // The sync put nothing into the memory cache: long-lived copies go to
  // Postgres, short-lived ones nobody is looking at are not kept.
  assert.equal(client.stats().memEntries, 0);

  // Finished results are stored for good in Postgres and read with the
  // pages' key without calling the API.
  assert.deepEqual(await rows(`SELECT expires_at FROM re_cache WHERE key = 'all:/events/1001/divisions/1/matches'`), [{ expires_at: null }]);
  let before = calls.length;
  const finished = await client.get('/events/1001/divisions/1/matches', { all: true, ttl: MINUTE });
  assert.equal(finished[0].id, 1001001);
  assert.equal(calls.length, before, 'served from the synced copy');

  // A short-lived (live) copy someone is looking at is refreshed in place.
  await client.get('/events/1002/divisions/2/rankings', { all: true, ttl: MINUTE });
  routes['/events/1002/divisions/2/rankings'] = [{ rank: 1, team: { id: 1, name: 'NEW1' } }];
  await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '20 minutes' WHERE id = 1002`);
  await sync.tick();
  before = calls.length;
  const live = await client.get('/events/1002/divisions/2/rankings', { all: true, ttl: MINUTE });
  assert.equal(live[0].team.name, 'NEW1');
  assert.equal(calls.length, before, 'served from the refreshed copy');
  routes['/events/1002/divisions/2/rankings'] = [{ rank: 1, team: { id: 10021, name: '1002a' }, wins: 3 }];
});

test('onResults gets every synced event\'s matches, all divisions; a failing hook does not fail the sync', { skip }, async () => {
  const seen = [];
  const { sync } = await setup({
    onResults: async (ev, program, matches) => {
      seen.push({ id: ev.id, program, matches: matches.map(m => m.id) });
      if (ev.id === 1001) throw new Error('boom');
    },
  });
  await sync.tick();
  assert.deepEqual(seen.sort((a, b) => a.id - b.id), [
    { id: 1001, program: 'VRC', matches: [1001001] },
    { id: 1002, program: 'VRC', matches: [1002001, 1002002] },   // both divisions
  ]);
  const [r] = await rows('SELECT final_at IS NOT NULL AS final, last_error FROM re_events WHERE id = 1001');
  assert.deepEqual(r, { final: true, last_error: null });
});

test('a live division the live results just refreshed is not fetched; its matches count as synced', { skip }, async () => {
  const asked = [];
  const seen = {};
  const liveCopy = [{ id: 7, name: 'Q1', scored: false, alliances: [{ color: 'red', score: 30 }, { color: 'blue', score: 20 }] }];
  const { sync } = await setup({
    // Live has 1002 division 1, and (ignored: final sync) the finished 1001
    liveMatches: (eventId, divisionId) => {
      asked.push(`${eventId}:${divisionId}`);
      return (eventId === 1002 && divisionId === 1) || eventId === 1001 ? liveCopy : null;
    },
    onResults: async (ev, program, matches) => { seen[ev.id] = matches.map(m => m.id); },
  });
  const summary = await sync.tick();
  assert.equal(summary.liveReused, 1);
  assert.deepEqual(asked.sort(), ['1002:1', '1002:2'], 'asked only for the live event\'s divisions');
  assert.ok(!calls.some(c => c.startsWith('/events/1002/divisions/1/')), 'division 1 not fetched');
  assert.ok(calls.includes('/events/1002/divisions/2/matches'), 'division 2 fetched');
  assert.ok(calls.includes('/events/1001/divisions/1/matches'), 'the finished event\'s final sync fetches');
  assert.deepEqual(seen[1002], [7, 1002002], 'live copy + fetched division');
  assert.deepEqual(seen[1001], [1001001]);
  const [r] = await rows('SELECT results_synced_at IS NOT NULL AS synced, scored_matches FROM re_events WHERE id = 1002');
  assert.deepEqual(r, { synced: true, scored_matches: 1 });
});

test('a live copy that cannot be read is fetched instead; the event syncs normally', { skip }, async () => {
  const { sync } = await setup({ liveMatches: () => { throw new Error('bad gzip'); } });
  const summary = await sync.tick();
  assert.deepEqual([summary.errors, summary.liveReused], [0, 0]);
  assert.ok(calls.includes('/events/1002/divisions/1/matches'));
  const [r] = await rows('SELECT results_synced_at IS NOT NULL AS synced, last_error FROM re_events WHERE id = 1002');
  assert.deepEqual(r, { synced: true, last_error: null });
});

test('later rounds: nothing is due right away; only what went stale is fetched again', { skip }, async () => {
  const { sync } = await setup();
  await sync.tick();

  calls.length = 0;
  let summary = await sync.tick();
  assert.deepEqual([summary.lists, summary.events, summary.calls], [0, 0, 0]);

  // Live results 20 minutes old (due every 15); teams of the event in 3 days
  // 2 hours old (due hourly); teams of the event in 2 months 2 days old (due weekly)
  await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '20 minutes' WHERE id = 1002`);
  await pool.query(`UPDATE re_events SET teams_synced_at = now() - interval '2 hours' WHERE id = 1003`);
  await pool.query(`UPDATE re_events SET teams_synced_at = now() - interval '2 days' WHERE id = 1004`);
  summary = await sync.tick();
  assert.equal(summary.events, 2);
  assert.deepEqual(calls.sort(), [
    '/events/1002/divisions/1/matches', '/events/1002/divisions/1/rankings',
    '/events/1002/divisions/2/matches', '/events/1002/divisions/2/rankings',
    '/events/1003/teams',
  ]);

  // The current season's list is refreshed hourly
  await pool.query(`UPDATE re_sync_seasons SET list_synced_at = now() - interval '2 hours'`);
  calls.length = 0;
  summary = await sync.tick();
  assert.equal(summary.lists, 1);
  assert.deepEqual(calls, ['/events?season[]=204']);
});

test('a finished event without results is asked again weekly for a month, results only', { skip }, async () => {
  const seen = [];
  const { sync } = await setup({ onResults: async (ev, program, matches) => { seen.push([ev.id, matches.length]); } });
  await sync.tick();
  // Fixture matches are unplayed: 1001 is final with no scored match
  assert.deepEqual(await rows('SELECT scored_matches, final_at IS NOT NULL AS final FROM re_events WHERE id = 1001'),
    [{ scored_matches: 0, final: true }]);

  // Not before a week has passed
  calls.length = 0;
  await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '6 days' WHERE id = 1001`);
  assert.equal((await sync.tick()).events, 0);

  // A week later: results again, not teams or awards; still nothing scored
  await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '8 days' WHERE id = 1001`);
  seen.length = 0;
  let summary = await sync.tick();
  assert.equal(summary.events, 1);
  assert.deepEqual(calls, ['/events/1001/divisions/1/rankings', '/events/1001/divisions/1/matches']);
  assert.deepEqual(seen, [[1001, 1]]);

  // The results arrive: the next re-check stores them, then no more re-checks
  const saved = routes['/events/1001/divisions/1/matches'];
  routes['/events/1001/divisions/1/matches'] = [{ id: 1, name: 'Q1', scored: true,
    alliances: [{ color: 'red', score: 30, teams: [] }, { color: 'blue', score: 20, teams: [] }] }];
  try {
    await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '8 days' WHERE id = 1001`);
    await sync.tick();
    assert.equal((await rows('SELECT scored_matches FROM re_events WHERE id = 1001'))[0].scored_matches, 1);
    calls.length = 0;
    await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '8 days' WHERE id = 1001`);
    assert.equal((await sync.tick()).events, 0);
  } finally {
    routes['/events/1001/divisions/1/matches'] = saved;
  }

  // Over a month after the end: given up
  await pool.query(`UPDATE re_events SET scored_matches = 0, results_synced_at = now() - interval '8 days',
    end_at = now() - interval '32 days' WHERE id = 1001`);
  assert.equal((await sync.tick()).events, 0);
});

test('a late re-check that finds the event gone (404) asks once, then never again', { skip }, async () => {
  const { sync } = await setup({ budget: 60 });
  await sync.tick();
  await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '8 days' WHERE id = 1001`);
  failing = { '/events/1001/': 404 };
  calls.length = 0;
  const summary = await sync.tick();
  assert.equal(summary.events, 1, 'synced once, not again and again until the budget is gone');
  assert.equal(calls.length, 1);
  assert.match((await rows('SELECT last_error FROM re_events WHERE id = 1001'))[0].last_error, /^404/);
  calls.length = 0;
  assert.equal((await sync.tick()).events, 0);
  assert.equal(calls.length, 0);
});

test('leagues (live for months) are refreshed far less often than weekend events', { skip }, async () => {
  const { sync } = await setup({ current: { VRC: 205, VEXIQ: null } });
  await sync.tick();
  assert.equal((await rows(`SELECT COUNT(*)::int n FROM re_events WHERE results_synced_at IS NOT NULL`))[0].n, 2);

  // 20 minutes on: the weekend event's results are due (every 15 min), the league's are not (every 2 h)
  await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '20 minutes',
    awards_synced_at = now() - interval '20 minutes', teams_synced_at = now() - interval '20 minutes'`);
  calls.length = 0;
  await sync.tick();
  assert.deepEqual(calls.sort(), ['/events/3002/divisions/1/matches', '/events/3002/divisions/1/rankings']);

  // 3 hours on: the league's results are due; its awards (6 h) and teams (1 day) are not
  await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '3 hours',
    awards_synced_at = now() - interval '3 hours', teams_synced_at = now() - interval '3 hours' WHERE id = 3001`);
  calls.length = 0;
  await sync.tick();
  assert.deepEqual(calls.sort(), ['/events/3001/divisions/1/matches', '/events/3001/divisions/1/rankings']);
});

test('a round stops at its call budget; a failing event backs off', { skip }, async () => {
  const { sync } = await setup({ budget: 4 });
  let summary = await sync.tick();
  assert.equal(summary.stoppedBy, 'budget');
  assert.ok(summary.calls >= 4 && summary.calls <= 8, `calls ${summary.calls}`);

  // Finish the backfill, then make one event fail
  const { sync: big } = await setup();
  failing = { '/events/1003/teams': 500 };
  summary = await big.tick();
  assert.equal(summary.errors, 1);
  const [r] = await rows(`SELECT error_count, last_error, retry_after > now() + interval '4 minutes' AS backs_off FROM re_events WHERE id = 1003`);
  assert.equal(r.error_count, 1);
  assert.match(r.last_error, /500/);
  assert.equal(r.backs_off, true);

  // Not retried before retry_after, even though its teams are due
  failing = {};
  calls.length = 0;
  summary = await big.tick();
  assert.ok(!calls.includes('/events/1003/teams'));

  // Retried once retry_after has passed; success clears the error
  await pool.query(`UPDATE re_events SET retry_after = now() - interval '1 second' WHERE id = 1003`);
  await big.tick();
  assert.deepEqual(await rows(`SELECT error_count, last_error, retry_after FROM re_events WHERE id = 1003`),
    [{ error_count: 0, last_error: null, retry_after: null }]);
});

test('a season whose list fails waits an hour and does not stop the round', { skip }, async () => {
  const { sync } = await setup({ current: { VRC: 204, VEXIQ: null } });
  await sync.addSeason('VEXIQ', 196);
  failing = { '/events?season[]=196': 500 };
  let summary = await sync.tick();
  assert.equal(summary.stoppedBy, 'done');
  assert.equal(summary.lists, 1);
  assert.deepEqual([summary.listErrors, summary.errors], [1, 0]);
  assert.ok(summary.events > 0, 'events of the listed season still synced');
  const [s] = await rows(`SELECT list_error IS NOT NULL AS err, list_failed_at IS NOT NULL AS failed
    FROM re_sync_seasons WHERE season_id = 196`);
  assert.deepEqual(s, { err: true, failed: true });

  calls.length = 0;
  summary = await sync.tick();
  assert.ok(!calls.includes('/events?season[]=196'), 'not tried again within the hour');

  failing = {};
  await pool.query(`UPDATE re_sync_seasons SET list_failed_at = now() - interval '2 hours'`);
  summary = await sync.tick();
  assert.equal(summary.lists, 1);
  assert.deepEqual(await rows(`SELECT list_error, list_failed_at, list_shape FROM re_sync_seasons WHERE season_id = 196`),
    [{ list_error: null, list_failed_at: null, list_shape: 2 }]);
});

test('the current season is tried again 10 minutes after its list failed', { skip }, async () => {
  const { sync } = await setup({ current: { VRC: 204, VEXIQ: null } });
  failing = { '/events?season[]=204': 500 };
  let summary = await sync.tick();
  assert.equal(summary.listErrors, 1);
  failing = {};
  await pool.query(`UPDATE re_sync_seasons SET list_failed_at = now() - interval '5 minutes'`);
  calls.length = 0;
  await sync.tick();
  assert.ok(!calls.includes('/events?season[]=204'), 'not within 10 minutes');
  await pool.query(`UPDATE re_sync_seasons SET list_failed_at = now() - interval '11 minutes'`);
  summary = await sync.tick();
  assert.equal(summary.lists, 1);
});

test('an earlier season added by the admin is listed once and its events synced once', { skip }, async () => {
  const { sync } = await setup({ current: { VRC: null, VEXIQ: null } });
  await sync.addSeason('VEXIQ', 196);
  await assert.rejects(sync.addSeason('VEXU', 1), /program must be/);

  let summary = await sync.tick();
  assert.equal(summary.lists, 1);
  assert.deepEqual(await rows(`SELECT id, program, final_at IS NOT NULL AS final FROM re_events`),
    [{ id: 2001, program: 'VEXIQ', final: true }]);

  await pool.query(`UPDATE re_sync_seasons SET list_synced_at = now() - interval '2 days'`);
  calls.length = 0;
  summary = await sync.tick();
  assert.deepEqual([summary.lists, summary.events, calls.length], [0, 0, 0], 'not a current season: not listed again');

  // stored with an older event shape (before coordinates / sessions): listed again, once
  await pool.query(`UPDATE re_sync_seasons SET list_shape = NULL`);
  summary = await sync.tick();
  assert.deepEqual([summary.lists, summary.events, calls.length], [1, 0, 1], 'older shape: listed again');
  calls.length = 0;
  summary = await sync.tick();
  assert.deepEqual([summary.lists, calls.length], [0, 0]);

  const status = await sync.status();
  assert.deepEqual(status.seasons.map(s => [s.program, s.seasonId, s.events, s.final]), [['VEXIQ', 196, 1, 1]]);
  assert.equal(status.teamRows, 2);
  assert.equal(status.awardRows, 2);
});

// ---- reads from the mirror (step 2) -------------------------------------------
test('mirror: a complete season answers team IDs, events, awards and event details without the API', { skip }, async () => {
  const { data, sync } = await setup();
  await sync.tick();
  const mirror = createMirror({ pool, enabled: () => true });
  data.attachMirror(mirror);

  assert.deepEqual(await mirror.seasonCoverage(204), { teams: true, awards: true });
  assert.equal(await mirror.seasonCoverage(999), null, 'a season that is not mirrored');

  calls.length = 0;
  assert.deepEqual(await data.teamByNumber('1001a', 'VRC'), { id: 10011, number: '1001A' });
  const events = await data.teamEvents(10011, 204, { isCurrentSeason: true });
  assert.deepEqual(events.map(e => e.id), [1001]);
  assert.deepEqual(await data.teamSeasonAwards(10011, 204, { isCurrentSeason: true }), [
    { id: 100101, title: 'Excellence Award', qualifications: ['World Championship'], order: 1, event: { id: 1001, name: 'Event 1001' } },
  ]);
  assert.equal((await data.event(1003)).name, 'Event 1003');
  // A team in a complete season with no events: an empty list, not a fallback
  assert.deepEqual(await data.teamEvents(424242, 204, { isCurrentSeason: true }), []);
  assert.deepEqual(calls, [], 'no API calls');

  // Unknown here: falls back to the API
  assert.equal(await mirror.teamByNumber('NOPE1', 'VRC'), null);
  assert.equal(await mirror.teamByNumber('1001A', 'VEXIQ'), null, 'program must match');
});

test('mirror: an incomplete season falls back to the API; events failing for good do not hold it back', { skip }, async () => {
  const { data, sync } = await setup();
  await sync.tick();
  await pool.query(`UPDATE re_events SET teams_synced_at = NULL, awards_synced_at = NULL WHERE id = 1001`);
  await pool.query(`UPDATE re_events SET final_at = NULL WHERE id = 1001`);
  let t = Date.now();
  const mirror = createMirror({ pool, enabled: () => true, now: () => t });
  data.attachMirror(mirror);

  assert.deepEqual(await mirror.seasonCoverage(204), { teams: false, awards: false });
  calls.length = 0;
  const events = await data.teamEvents(10011, 204, { isCurrentSeason: true });
  assert.deepEqual(events.map(e => e.id), [1001]);
  assert.deepEqual(calls, ['/teams/10011/events?season[]=204'], 'fetched from the API');

  // The one missing event keeps failing: after 5 failures it no longer counts
  await pool.query(`UPDATE re_events SET error_count = 5 WHERE id = 1001`);
  t += 61 * 1000;   // coverage is re-checked after a minute
  assert.deepEqual(await mirror.seasonCoverage(204), { teams: true, awards: true });
});

test('teamsMaxAgeMs: about twice the sync interval for the event phase', () => {
  const t = Date.UTC(2026, 11, 15);
  const at = (days) => new Date(t + days * DAY);
  const e = (startDays, endDays) => ({ start_at: at(startDays), end_at: at(endDays) });
  assert.equal(teamsMaxAgeMs(e(-10, -9), t), 0, 'finished: only a settled copy is used (eventTeams)');
  assert.equal(teamsMaxAgeMs({ start_at: null, end_at: null }, t), 14 * DAY, 'no dates: weekly, like the sync');
  assert.equal(teamsMaxAgeMs(e(0, 1), t), 2 * HOUR, 'live weekend event');
  assert.equal(teamsMaxAgeMs(e(-1, -1), t), 2 * HOUR, 'ended yesterday: still live for 3 days');
  assert.equal(teamsMaxAgeMs(e(-40, 60), t), 2 * DAY, 'league (synced daily)');
  assert.equal(teamsMaxAgeMs(e(3, 4), t), 2 * HOUR, 'starts within 7 days');
  assert.equal(teamsMaxAgeMs(e(20, 21), t), 2 * DAY, 'within 30 days');
  assert.equal(teamsMaxAgeMs(e(60, 61), t), 14 * DAY, 'later');
  assert.equal(teamsMaxAgeMs({ start_at: at(0.5), end_at: null }, t), 2 * HOUR, 'no end date');
});

test('mirror: event teams come from the DB when the synced copy is recent, else from the API', { skip }, async () => {
  const { data, sync } = await setup();
  await sync.tick();
  const mirror = createMirror({ pool, enabled: () => true });
  data.attachMirror(mirror);
  calls.length = 0;

  // Live event, synced just now: from the DB, same shape as the API's slim teams
  const live = await data.eventTeamsWithTime(1002);
  assert.deepEqual(live.teams, [
    { id: 10021, number: '1002A', team_name: 'T1002a', organization: 'Org', grade: 'High School' },
    { id: 10022, number: '1002B', team_name: 'T1002B', organization: 'Org', grade: 'High School' },
  ]);
  const [{ teams_synced_at: syncedAt }] = await rows('SELECT teams_synced_at FROM re_events WHERE id = 1002');
  assert.equal(live.updatedAt, syncedAt.toISOString());
  assert.deepEqual(await data.eventTeams(1003), (await data.eventTeamsWithTime(1003)).teams);
  assert.deepEqual(calls, [], 'no API calls');

  // Finished (final) event: any age is fine
  await pool.query(`UPDATE re_events SET teams_synced_at = now() - interval '200 days' WHERE id = 1001`);
  assert.equal((await data.eventTeamsWithTime(1001)).teams.length, 2);
  assert.deepEqual(calls, []);

  // Live event whose copy is 3 h old (sync stalled): asked from the API
  await pool.query(`UPDATE re_events SET teams_synced_at = now() - interval '3 hours' WHERE id = 1002`);
  const fresh = await data.eventTeamsWithTime(1002);
  assert.deepEqual(calls, ['/events/1002/teams']);
  assert.equal(fresh.teams.length, 2);
  assert.ok(Date.now() - Date.parse(fresh.updatedAt) < 60_000, 'the API copy\'s own time');

  // Finished but its final sync never happened, copy from before the event:
  // not settled, so the API is asked
  await pool.query(`UPDATE re_events SET final_at = NULL, teams_synced_at = start_at - interval '20 days' WHERE id = 1001`);
  assert.equal(await mirror.eventTeams(1001), null);
  // ...but a copy synced after the event's last day is settled even without the final sync
  await pool.query(`UPDATE re_events SET teams_synced_at = end_at + interval '25 hours' WHERE id = 1001`);
  assert.equal((await mirror.eventTeams(1001)).teams.length, 2);

  // Live event marked final by a 404 elsewhere in its sync (final_at + last_error):
  // not settled, the age limit still applies
  await pool.query(`UPDATE re_events SET final_at = now(), last_error = '404: division gone',
                    teams_synced_at = now() - interval '3 hours' WHERE id = 1002`);
  assert.equal(await mirror.eventTeams(1002), null);

  // Teams never synced / unknown event: null, so reData falls back
  await pool.query('UPDATE re_events SET teams_synced_at = NULL WHERE id = 1004');
  assert.equal(await mirror.eventTeams(1004), null);
  assert.equal(await mirror.eventTeams(999999), null);
  assert.equal(await mirror.eventTeams('abc'), null);
});

test('mirror: EVENT_SYNC_READS=off sends every read to the API', { skip }, async () => {
  const { data, sync } = await setup();
  await sync.tick();
  const off = createMirror({ pool, enabled: () => false });
  data.attachMirror(off);
  calls.length = 0;
  await data.teamEvents(10011, 204, { isCurrentSeason: true });
  assert.deepEqual(calls, ['/teams/10011/events?season[]=204']);
  assert.equal(await off.eventTeams(1002), null);
});

test('the final sync keeps a finished event\'s skills for good; live and upcoming events and late re-checks do not fetch them', { skip }, async () => {
  routes['/events/1001/skills'] = [
    { type: 'driver', rank: 1, score: 50, attempts: 2, team: { id: 10011, name: '1001a', code: 'HS' } },
    { type: 'programming', rank: 1, score: 20, attempts: 1, team: { id: 10011, name: '1001a', code: 'HS' } },
  ];
  let extras;
  const { client, sync } = await setup({ finalSkills: (ev) => extras.storeFinalSkills(ev) });
  extras = createEventExtras({ client, db: () => pool });
  await sync.tick();
  assert.deepEqual(calls.filter(c => c.endsWith('/skills')), ['/events/1001/skills', '/events/1005/skills'],
    'only the finished events (1005 is gone: asked first, logged), once each');
  assert.deepEqual(await rows(`SELECT expires_at FROM re_cache WHERE key = 'all:/events/1001/skills'`), [{ expires_at: null }]);

  // Viewing it costs no call
  calls.length = 0;
  const out = await extras.skills(EVENTS[204][0]);
  assert.equal(out.teams[0].total, 70);
  assert.deepEqual(calls, []);

  // The weekly late-results re-check does not fetch skills again
  await pool.query(`UPDATE re_events SET results_synced_at = now() - interval '8 days' WHERE id = 1001`);
  calls.length = 0;
  await sync.tick();
  assert.ok(calls.length && !calls.some(c => c.endsWith('/skills')));
  delete routes['/events/1001/skills'];
});

test('a failing skills fetch at the final sync is logged; the event is still final', { skip }, async () => {
  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(String(m));
  try {
    const { sync } = await setup({ finalSkills: async () => { throw Object.assign(new Error('no skills'), { status: 500 }); } });
    const summary = await sync.tick();
    assert.equal(summary.errors, 0);
    assert.deepEqual(await rows('SELECT final_at IS NOT NULL AS final, last_error FROM re_events WHERE id = 1001'),
      [{ final: true, last_error: null }]);
    assert.ok(warned.some(m => m.includes('1001') && m.includes('skills not stored')));
  } finally {
    console.warn = warn;
  }
});

test('event awards come from the mirror without the API; an event not in the mirror is read from the API', { skip }, async () => {
  const { client, sync } = await setup();
  await sync.tick();
  const extras = createEventExtras({ client, db: () => pool, storeAwards: sync.storeAwards });
  calls.length = 0;
  const out = await extras.awards(EVENTS[204][0]);
  assert.deepEqual(out.awards, [{ id: 100101, title: 'Excellence Award', order: 1, qualifications: ['World Championship'], teams: ['1001A', '1001B'] }]);
  assert.ok(out.syncedAt);
  assert.deepEqual(calls, []);

  // An earlier season's event, not mirrored: the API, cached for good
  const old = EVENTS[196][0];
  const first = await extras.awards(old);
  assert.deepEqual(first.awards.map(a => a.teams), [['2001A', '2001B']]);
  assert.deepEqual(calls, ['/events/2001/awards']);
  await extras.awards(old);
  assert.equal(calls.length, 1);

  // storeAwards (used by the refresh on view) replaces the event's rows
  await sync.storeAwards(1001, [{ id: 9, title: 'Design Award', order: 2, qualifications: [], teamWinners: [{ team: { id: 10012, name: '1001b' } }] }]);
  assert.deepEqual((await extras.awards(EVENTS[204][0])).awards.map(a => [a.title, a.teams]), [['Design Award', ['1001B']]]);
});

test('finished leagues stored with one session per match number are fetched again, once', { skip }, async () => {
  const { sync } = await setup();
  await sync.tick();
  const [shape] = await rows('SELECT results_shape FROM re_events WHERE id = 1001');
  assert.equal(shape.results_shape, 2, 'the sync notes the version');

  const add = (id, days, resultsAt, o = {}) => pool.query(`
    INSERT INTO re_events (id, season_id, program, start_at, end_at, body, teams_synced_at, results_synced_at, awards_synced_at,
        final_at, scored_matches, results_shape, last_error)
    SELECT $1, season_id, program, end_at - make_interval(days => $2), end_at, jsonb_set(jsonb_set(body, '{id}', to_jsonb($1::int)), '{event_type}', to_jsonb($5::text)),
        now(), $3::timestamptz, now(), now(), $4, $6, $7 FROM re_events WHERE id = 1001`,
    [id, days, resultsAt, o.scored ?? 20, o.type ?? 'tournament', o.shape ?? null, o.error ?? null]);
  await add(4001, 40, '2026-12-20T00:00:00Z');                       // a league, final sync under the old rule
  await add(4002, 1, '2026-12-20T00:00:00Z', { type: 'League' });    // a short one, by its type
  await add(4003, 40, '2026-12-10T00:00:00Z');                       // stored before the old rule existed
  await add(4004, 1, '2026-12-20T00:00:00Z');                        // a tournament
  await add(4005, 40, '2026-12-20T00:00:00Z', { shape: 2 });         // stored under the new rule
  await add(4006, 40, '2026-12-20T00:00:00Z', { error: '404: gone' });
  await add(4007, 40, '2026-12-20T00:00:00Z', { scored: 0 });        // no results: nothing was lost

  await sync.ensureSchema();
  const open = async () => (await rows('SELECT id FROM re_events WHERE id > 4000 AND final_at IS NULL ORDER BY id')).map(r => r.id);
  assert.deepEqual(await open(), [4001, 4002]);
  for (const id of [4001, 4002]) {
    routes[`/events/${id}/teams`] = [];
    routes[`/events/${id}/awards`] = [];
    routes[`/events/${id}/divisions/1/rankings`] = [];
    routes[`/events/${id}/divisions/1/matches`] = [];
  }
  calls.length = 0;
  await sync.tick();
  assert.ok(calls.includes('/events/4001/divisions/1/matches') && calls.includes('/events/4002/divisions/1/matches'));
  assert.deepEqual(await open(), []);
  await sync.ensureSchema();
  assert.deepEqual(await open(), [], 'not again at the next start');
});
