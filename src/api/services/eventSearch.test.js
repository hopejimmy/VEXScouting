// Tests for the event search (services/eventSearch.js): query checks, the
// request-log redaction, the event fields it relies on (reData.slimEvent), and
// the searches themselves on a few stored events.
//
// The search tests need a throwaway Postgres: TEST_DATABASE_URL=postgres://... node --test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  parseSearch, searchEvents, searchKey, createSearchCache, redactUrl, SearchError, LIMITS,
} from './eventSearch.js';
import { slimEvent, sessionDates } from './reData.js';
import { createEventSync } from './eventSync.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const skip = DB_URL ? false : 'TEST_DATABASE_URL not set';

const bad = (query, pattern) => assert.throws(() => parseSearch(query), (err) => {
  assert.ok(err instanceof SearchError, `not a SearchError: ${err}`);
  assert.equal(err.status, 400);
  if (pattern) assert.match(err.message, pattern);
  return true;
});

// ---- parseSearch ---------------------------------------------------------------
test('a search must be narrowed', () => {
  bad({}, /Narrow the search/);
  bad({ program: 'VRC', area: 'all' }, /Narrow the search/);
  bad({ teams: '1234A' }, /Narrow the search/);   // teams alone only label rows
  assert.equal(parseSearch({ date: '2026-12-13' }).from, '2026-12-13');
  assert.deepEqual(parseSearch({ q: 'Toronto Cup' }).words, ['toronto', 'cup']);
  assert.equal(parseSearch({ teams: '1234a', mine: '1' }).mine, true);
});

test('dates: real dates, one form at a time, ranges of at most 31 days', () => {
  bad({ date: '2026-02-30' }, /not a real date/);
  bad({ date: '13/12/2026' }, /must be a date/);
  bad({ date: '2026-12-13', from: '2026-12-01' }, /not both/);
  bad({ from: '2026-12-01' }, /go together/);
  bad({ from: '2026-12-10', to: '2026-12-01' }, /before/);
  bad({ from: '2026-12-01', to: '2027-01-01' }, /at most 31 days/);
  const p = parseSearch({ from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual([p.from, p.to], ['2026-12-01', '2026-12-31']);
});

test('text, teams, program, area and paging are checked', () => {
  bad({ q: 'a' }, /at least 2/);
  bad({ q: 'x'.repeat(LIMITS.maxQuery + 1) }, /longer than/);
  assert.equal(parseSearch({ q: 'vex a b c d e' }).words.length, LIMITS.maxWords);
  bad({ q: 'vex a b c d e f' }, /at most 6 words/);
  bad({ q: '- -' }, /a word of at least 2 letters or digits/);
  bad({ q: 'a b' }, /a word of at least 2 letters or digits/);
  assert.deepEqual(parseSearch({ q: '江苏 -' }).words, ['江苏', '-']);
  bad({ teams: '1234A,12-34', mine: '1' }, /Not a team number/);
  bad({ teams: Array.from({ length: 101 }, (_, i) => `${i}A`).join(','), mine: '1' }, /At most 100/);
  bad({ mine: '1', date: '2026-12-13' }, /needs teams/);
  assert.deepEqual(parseSearch({ teams: '1234a, 1234A ,99X', date: '2026-12-13' }).teams, ['1234A', '99X']);
  bad({ date: '2026-12-13', program: 'VEXU' }, /VRC or VEXIQ/);
  bad({ date: '2026-12-13', area: 'EU' }, /NA or all/);
  bad({ date: '2026-12-13', limit: '51' }, /between 1 and 50/);
  bad({ date: '2026-12-13', limit: '-1' }, /whole number/);
  bad({ date: '2026-12-13', offset: '1001' }, /between 0 and 1000/);
  const p = parseSearch({ date: '2026-12-13' });
  assert.deepEqual([p.area, p.limit, p.offset], ['NA', 25, 0]);
  const c = parseSearch({ date: '2026-12-13', country: 'Canada', area: 'all' });
  assert.deepEqual([c.country, c.area], ['Canada', null]);   // a country overrides the area
});

test('today defaults to the UTC date and must be a real date', () => {
  const now = Date.parse('2026-12-15T03:00:00Z');
  assert.equal(parseSearch({ q: 'cup' }, now).today, '2026-12-15');
  assert.equal(parseSearch({ q: 'cup', today: '2026-12-14' }, now).today, '2026-12-14');
  bad({ q: 'cup', today: '2026-13-01' }, /not a real date/);
});

test('near: rounded to about 1 km, range-checked, and switches the default area to all', () => {
  const p = parseSearch({ date: '2026-12-13', near: '43.65329,-79.38318' });
  assert.deepEqual(p.near, { lat: 43.65, lon: -79.38 });
  assert.equal(p.area, 'all');
  assert.equal(parseSearch({ date: '2026-12-13', near: '43.6,-79.3', area: 'NA' }).area, 'NA');
  assert.equal(parseSearch({ date: '2026-12-13' }).near, undefined);
  bad({ date: '2026-12-13', near: '91,0' }, /latitude,longitude/);
  bad({ date: '2026-12-13', near: '0,181' }, /latitude,longitude/);
  bad({ date: '2026-12-13', near: 'Toronto' }, /latitude,longitude/);
  bad({ date: '2026-12-13', near: '43.6' }, /latitude,longitude/);
  // near[]= and near[x]= reach req.query.near as an array / object (and could slip past the log redaction)
  bad({ date: '2026-12-13', near: ['43.65,-79.38'] }, /latitude,longitude/);
  bad({ date: '2026-12-13', near: { a: '43.65,-79.38' } }, /latitude,longitude/);
});

test('within: whole km from 1 to 5000, only with near', () => {
  assert.equal(parseSearch({ date: '2026-12-13', near: '43.65,-79.38', within: '250' }).within, 250);
  assert.equal(parseSearch({ date: '2026-12-13', near: '43.65,-79.38' }).within, undefined);
  bad({ date: '2026-12-13', within: '250' }, /within needs near/);
  bad({ date: '2026-12-13', near: '43.65,-79.38', within: '0' }, /between 1 and 5000/);
  bad({ date: '2026-12-13', near: '43.65,-79.38', within: '5001' }, /between 1 and 5000/);
  bad({ date: '2026-12-13', near: '43.65,-79.38', within: '2.5' }, /whole number/);
  bad({ date: '2026-12-13', near: '43.65,-79.38', within: 'far' }, /whole number/);
});

test('searchKey tells searches apart, including by position', () => {
  const a = parseSearch({ date: '2026-12-13' });
  const b = parseSearch({ date: '2026-12-13', near: '43.65,-79.38' });
  const c = parseSearch({ date: '2026-12-13', near: '43.66,-79.38' });
  const d = parseSearch({ date: '2026-12-13', near: '43.6512,-79.381' });   // same after rounding
  assert.notEqual(searchKey(a), searchKey(b));
  assert.notEqual(searchKey(b), searchKey(c));
  assert.equal(searchKey(b), searchKey(d));
  const e = parseSearch({ date: '2026-12-13', near: '43.65,-79.38', within: '250' });
  assert.notEqual(searchKey(b), searchKey(e));
  assert.notEqual(searchKey(e), searchKey(parseSearch({ date: '2026-12-13', near: '43.65,-79.38', within: '500' })));
  // today only matters without dates
  assert.equal(searchKey(parseSearch({ date: '2026-12-13', today: '2026-12-12' })), searchKey(a));
  assert.notEqual(searchKey(parseSearch({ q: 'cup', today: '2026-12-12' })), searchKey(parseSearch({ q: 'cup', today: '2026-12-13' })));
});

test('redactUrl keeps the position out of the request log', () => {
  assert.equal(redactUrl('/api/events?date=2026-12-13&near=43.65,-79.38&limit=5'),
    '/api/events?date=2026-12-13&near=-&limit=5');
  assert.equal(redactUrl('/api/events?NEAR=43.65%2C-79.38'), '/api/events?NEAR=-');
  assert.equal(redactUrl('/api/events?date=2026-12-13'), '/api/events?date=2026-12-13');
  assert.equal(redactUrl('/api/teams/1234A?nearby=1'), '/api/teams/1234A?nearby=1');
  // spellings Express also reads as near
  assert.equal(redactUrl('/api/events?near[]=43.65,-79.38&date=x'), '/api/events?near[]=-&date=x');
  assert.equal(redactUrl('/api/events?near%5B%5D=43.65,-79.38'), '/api/events?near%5B%5D=-');
  assert.equal(redactUrl('/api/events?%6Eear=43.65,-79.38'), '/api/events?%6Eear=-');
  assert.equal(redactUrl('/api/events?near.lat=43.65'), '/api/events?near.lat=-');
  assert.equal(redactUrl('/api/events?near'), '/api/events?near=-');
  assert.equal(redactUrl('/api/events?q=%E0%A4%A&near=1,2'), '/api/events?q=%E0%A4%A&near=-');   // bad escapes elsewhere
  assert.equal(redactUrl('/api/events'), '/api/events');
});

test('the search cache expires entries and keeps at most max', () => {
  let t = 0;
  const cache = createSearchCache({ ttlMs: 1000, max: 2, now: () => t });
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  assert.equal(cache.get('a'), null);   // the oldest went
  assert.equal(cache.get('c'), 3);
  t = 1000;
  assert.equal(cache.get('c'), null);
  assert.equal(cache.size(), 1);
  // the least recently used goes first: a shared entry outlives one-off keys
  t = 0;
  cache.set('shared', 1);
  cache.set('x', 2);
  cache.get('shared');
  cache.set('y', 3);
  assert.equal(cache.get('shared'), 1);
  assert.equal(cache.get('x'), null);
});

// ---- slimEvent: coordinates and session dates ------------------------------------
test('slimEvent keeps real coordinates only', () => {
  const at = (coordinates) => slimEvent({ id: 1, location: { city: 'X', coordinates } }).location;
  assert.deepEqual(at({ lat: 40.364008, lon: -79.788604 }).coordinates, { lat: 40.364008, lon: -79.788604 });
  assert.equal(at({ lat: 0, lon: 0 }).coordinates, undefined);
  assert.equal(at({ lat: 95, lon: 10 }).coordinates, undefined);
  assert.equal(at({ lat: null, lon: 10 }).coordinates, undefined);
  assert.equal(at(undefined).coordinates, undefined);
  assert.deepEqual(slimEvent({ id: 1 }).location, {});
});

test('session dates: only for events longer than 3 days that list at least two', () => {
  const ev = (start, end, keys) => ({ start, end, locations: Object.fromEntries(keys.map(k => [k, {}])) });
  // a league with its session days (out of order, one repeated)
  assert.deepEqual(
    sessionDates(ev('2026-11-05T00:00:00-05:00', '2027-02-26T00:00:00-05:00', ['2026-12-10', '2026-11-05', '2027-02-26', '2026-12-10T00:00:00'])),
    ['2026-11-05', '2026-12-10', '2027-02-26']);
  // a week-long tournament lists only its start date: runs every day
  assert.equal(sessionDates(ev('2026-11-24T00:00:00+08:00', '2026-11-30T00:00:00+08:00', ['2026-11-24'])), null);
  // a weekend event with a key per day: start to end is enough
  assert.equal(sessionDates(ev('2026-12-12T00:00:00-05:00', '2026-12-13T00:00:00-05:00', ['2026-12-12', '2026-12-13'])), null);
  assert.equal(sessionDates(ev('2026-11-01', '2027-02-01', ['junk', 'later'])), null);
  assert.equal(sessionDates({ start: 'x', end: 'y' }), null);
  assert.equal(slimEvent(ev('2026-12-12T00:00:00-05:00', '2026-12-13T00:00:00-05:00', [])).sessions, undefined);
  assert.deepEqual(
    slimEvent(ev('2026-11-05T00:00:00-05:00', '2027-02-26T00:00:00-05:00', ['2026-11-05', '2026-12-10'])).sessions,
    ['2026-11-05', '2026-12-10']);
});

// ---- searches on stored events ----------------------------------------------------
let pool;
before(async () => {
  if (skip) return;
  // Own schema: test files run in parallel
  const admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  await admin.query('CREATE SCHEMA IF NOT EXISTS event_search_test');
  await admin.end();
  pool = new pg.Pool({ connectionString: DB_URL, options: '-c search_path=event_search_test' });
  for (const t of ['re_events', 're_event_teams', 're_event_awards', 're_sync_seasons']) {
    await pool.query(`DROP TABLE IF EXISTS ${t}`);
  }
  await createEventSync({ pool, currentSeasons: async () => ({}) }).ensureSchema();

  const TORONTO = { lat: 43.6532, lon: -79.3832 };
  const PITTSBURGH = { lat: 40.364008, lon: -79.788604 };
  const DALLAS = { lat: 32.7767, lon: -96.797 };
  const SHANGHAI = { lat: 31.2304, lon: 121.4737 };
  const T = (d, off = '-05:00') => `${d}T00:00:00${off}`;
  const raw = (id, name, program, start, end, place, extra = {}) => ({
    id, sku: `RE-V5RC-26-${id}`, name, start: T(start), end: T(end),
    season: { id: 204, name: 'S' }, program: { id: program === 'VRC' ? 1 : 41, code: program },
    location: { venue: `${name} Hall`, ...place }, divisions: [{ id: 1, name: 'Div 1' }], level: 'Signature',
    ...extra,
  });
  const keys = (...d) => ({ locations: Object.fromEntries(d.map(k => [k, {}])) });
  const events = [
    raw(101, 'Toronto Snow Cup', 'VRC', '2026-12-13', '2026-12-13',
      { city: 'Toronto', region: 'Ontario', country: 'Canada', coordinates: TORONTO }),
    raw(102, 'Pittsburgh Steel Open', 'VEXIQ', '2026-12-12', '2026-12-13',
      { city: 'Pittsburgh', region: 'Pennsylvania', country: 'United States', coordinates: PITTSBURGH }),
    raw(103, 'Dallas Winter League', 'VRC', '2026-11-05', '2027-02-26',
      { city: 'Dallas', region: 'Texas', country: 'United States', coordinates: DALLAS },
      keys('2026-11-05', '2026-12-13', '2027-02-26')),
    raw(104, 'Austin League', 'VRC', '2026-11-01', '2027-02-28',
      { city: 'Austin', region: 'Texas', country: 'United States' }, keys('2026-11-01')),
    raw(105, 'Shanghai Open', 'VRC', '2026-12-13', '2026-12-13',
      { city: 'Shanghai', region: 'Shanghai', country: 'China', coordinates: SHANGHAI }),
    raw(106, 'Robo 50%_Cup', 'VRC', '2026-12-13', '2026-12-13',
      { city: 'Buffalo', region: 'New York', country: 'United States' }),
    raw(107, 'Ohio Week of Robots', 'VRC', '2026-12-10', '2026-12-16',
      { city: 'Columbus', region: 'Ohio', country: 'United States' }, keys('2026-12-10')),
    raw(108, 'Toronto Fall Classic', 'VRC', '2026-10-03', '2026-10-03',
      { city: 'Toronto', region: 'Ontario', country: 'Canada', coordinates: TORONTO }),
    raw(109, 'Toronto Winter Classic', 'VRC', '2027-01-23', '2027-01-23',
      { city: 'Toronto', region: 'Ontario', country: 'Canada', coordinates: TORONTO }),
    raw(110, 'Robo 5000 Cup', 'VRC', '2026-09-01', '2026-09-01',
      { city: 'Buffalo', region: 'New York', country: 'United States' }),
  ].map(slimEvent);
  for (const e of events) {
    await pool.query(
      `INSERT INTO re_events (id, season_id, program, start_at, end_at, body, listed_at, teams_synced_at)
       VALUES ($1, 204, $2, $3, $4, $5, now(), $6)`,
      [e.id, e.program.code === 'VRC' ? 'VRC' : 'VEXIQ', e.start, e.end, e, e.id === 102 ? null : new Date()]);
  }
  await pool.query(`INSERT INTO re_event_teams (event_id, team_id, team_number, program)
    VALUES (101, 1, '1234A', 'VRC'), (101, 2, '5678B', 'VRC'), (103, 1, '1234A', 'VRC'), (108, 3, '99X', 'VRC')`);
});
after(async () => { if (pool) await pool.end(); });

const search = (query) => searchEvents(pool, parseSearch(query, Date.parse('2026-12-15T12:00:00Z')));
const ids = (r) => r.events.map(e => e.id);

test('a day: events running that day in North America, short ones first, then long ones', { skip }, async () => {
  const r = await search({ date: '2026-12-13' });
  // 102 starts a day earlier, 106 / 101 by name; then the long ones by start: the league
  // without listed sessions, the league with a session that day, the week-long tournament
  assert.deepEqual(ids(r), [102, 106, 101, 104, 103, 107]);
  assert.equal(r.total, 6);
  assert.equal(r.nextOffset, null);
  const toronto = r.events.find(e => e.id === 101);
  assert.equal(toronto.startDate, '2026-12-13');
  assert.equal(toronto.country, 'Canada');
  assert.equal(toronto.long, false);
  assert.equal(toronto.teamCount, 2);
  assert.equal(r.events.find(e => e.id === 102).teamCount, null);   // never synced
  assert.deepEqual(r.events.find(e => e.id === 103).sessions, ['2026-11-05', '2026-12-13', '2027-02-26']);
  assert.equal(toronto.distanceKm, undefined);
  assert.equal(toronto.seasonId, 204);
  assert.deepEqual(toronto.divisions, [{ id: 1, name: 'Div 1' }]);
});

test('a league with listed sessions only shows on a session day', { skip }, async () => {
  assert.deepEqual(ids(await search({ date: '2026-12-14' })), [104, 107]);
  assert.ok(ids(await search({ from: '2026-12-01', to: '2026-12-12' })).includes(103) === false);
  assert.ok(ids(await search({ from: '2026-12-01', to: '2026-12-13' })).includes(103));
});

test('near: the whole world by default, nearest first, events without coordinates last', { skip }, async () => {
  const r = await search({ date: '2026-12-13', near: '43.65,-79.38' });
  assert.deepEqual(ids(r), [101, 102, 103, 105, 106, 104, 107]);
  const km = Object.fromEntries(r.events.map(e => [e.id, e.distanceKm]));
  assert.ok(km[101] < 1, `Toronto is ${km[101]} km away`);
  assert.ok(km[102] > 300 && km[102] < 400, `Pittsburgh is ${km[102]} km away`);
  assert.ok(km[105] > 11000, `Shanghai is ${km[105]} km away`);
  assert.equal(km[106], undefined);
  // with an area, the area still applies
  assert.ok(!ids(await search({ date: '2026-12-13', near: '43.65,-79.38', area: 'NA' })).includes(105));
});

test('within: only events at most that far, nearest first; facets count the same events', { skip }, async () => {
  const near = { date: '2026-12-13', near: '43.65,-79.38' };
  assert.deepEqual(ids(await search({ ...near, within: '10' })), [101]);
  const r = await search({ ...near, within: '500', facets: '1' });
  // Pittsburgh (~330 km) is in; Dallas and Shanghai are too far; no coordinates: left out
  assert.deepEqual(ids(r), [101, 102]);
  assert.equal(r.total, 2);
  assert.deepEqual(r.facets.countries, [{ name: 'Canada', n: 1 }, { name: 'United States', n: 1 }]);
  assert.deepEqual(ids(await search({ ...near, within: '5000' })), [101, 102, 103]);
  // an area still applies on top
  assert.deepEqual(ids(await search({ ...near, within: '500', country: 'Canada' })), [101]);
  // past the end: the total still counts within the radius
  const past = await search({ ...near, within: '500', offset: '5' });
  assert.deepEqual([past.events.length, past.total], [0, 2]);
});

test('near on a text search keeps its order and adds distances', { skip }, async () => {
  const r = await search({ q: 'toronto', near: '43.65,-79.38', today: '2026-12-15' });
  assert.deepEqual(ids(r), [109, 101, 108]);
  assert.ok(r.events.every(e => e.distanceKm < 1));
});

test('text: upcoming first (soonest first), then past (latest first); every word must match', { skip }, async () => {
  assert.deepEqual(ids(await search({ q: 'toronto', today: '2026-12-15' })), [109, 101, 108]);
  assert.deepEqual(ids(await search({ q: 'toronto classic', today: '2026-12-15' })), [109, 108]);
  assert.deepEqual(ids(await search({ q: 'RE-V5RC-26-104' })), [104]);   // SKU
  assert.deepEqual(ids(await search({ q: 'ontario snow' })), [101]);      // state
  // % and _ are plain characters, not wildcards
  assert.deepEqual(ids(await search({ q: '50%_' })), [106]);
  assert.deepEqual(ids(await search({ q: '50%' })), [106]);
});

test('my teams: only their events, each with which of my teams are there', { skip }, async () => {
  const r = await search({ teams: '1234A,99X', mine: '1', today: '2026-12-15' });
  assert.deepEqual(ids(r), [103, 101, 108]);   // the league is still running
  assert.deepEqual(r.events.map(e => e.myTeams), [['1234A'], ['1234A'], ['99X']]);
  // teams without mine only label the rows
  const day = await search({ date: '2026-12-13', teams: '1234A' });
  assert.equal(day.total, 6);
  assert.deepEqual(day.events.find(e => e.id === 101).myTeams, ['1234A']);
  assert.deepEqual(day.events.find(e => e.id === 106).myTeams, []);
  assert.equal(day.events.find(e => e.id === 102).myTeams, null);   // teams never synced: unknown
});

test('filters: program, country, state', { skip }, async () => {
  assert.deepEqual(ids(await search({ date: '2026-12-13', program: 'VEXIQ' })), [102]);
  assert.deepEqual(ids(await search({ date: '2026-12-13', country: 'China' })), [105]);
  assert.deepEqual(ids(await search({ date: '2026-12-13', area: 'all', region: 'Texas' })), [104, 103]);
});

test('paging: limit, offset and nextOffset', { skip }, async () => {
  const a = await search({ date: '2026-12-13', limit: '4' });
  assert.deepEqual([a.events.length, a.total, a.nextOffset], [4, 6, 4]);
  const b = await search({ date: '2026-12-13', limit: '4', offset: '4' });
  assert.deepEqual([b.events.length, b.nextOffset], [2, null]);
  assert.deepEqual([...ids(a), ...ids(b)], ids(await search({ date: '2026-12-13' })));
  // past the end (the list shrank between pages): still the real total
  const none = await search({ date: '2026-12-13', offset: '100' });
  assert.deepEqual([none.events.length, none.total, none.nextOffset], [0, 6, null]);
  const nothing = await search({ date: '2020-01-01' });
  assert.deepEqual([nothing.events.length, nothing.total, nothing.nextOffset], [0, 0, null]);
});

test('facets: countries for the search without place filters, states of the area', { skip }, async () => {
  const r = await search({ date: '2026-12-13', facets: '1', region: 'Texas' });
  assert.deepEqual(r.facets.countries, [{ name: 'United States', n: 5 }, { name: 'Canada', n: 1 }, { name: 'China', n: 1 }]);
  const states = r.facets.regions.map(s => `${s.name}/${s.n}`);
  assert.deepEqual(states, ['New York/1', 'Ohio/1', 'Ontario/1', 'Pennsylvania/1', 'Texas/2']);
  const cn = await search({ date: '2026-12-13', facets: '1', country: 'China' });
  assert.deepEqual(cn.facets.regions.map(s => s.name), ['Shanghai']);
  const all = await search({ date: '2026-12-13', facets: '1', area: 'all' });
  assert.deepEqual(all.facets.regions, []);
});
