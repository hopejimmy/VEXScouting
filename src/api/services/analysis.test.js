// Tests for season scoping of performance scores (services/analysis.js): a
// team's strength counts only the analysed events of the season asked for,
// and the backfill gives events stored without a season their season.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://... node --test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createStrengthCache, onStrengthDataChanged } from './strengthCache.js';
import { getTeamPerformance, getTeamPerformanceV2, backfillEventSeasons, saveEventStats, backfillEventStats } from './analysis.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const skip = DB_URL ? false : 'TEST_DATABASE_URL not set';
let pool;

before(async () => {
  if (skip) return;
  pool = new pg.Pool({ connectionString: DB_URL });
  for (const t of ['events', 'team_event_stats', 'skills_standings', 're_events']) {
    await pool.query(`DROP TABLE IF EXISTS ${t}`);
  }
  // Same columns as server.js / eventSync.js create
  await pool.query(`CREATE TABLE events (sku TEXT PRIMARY KEY, name TEXT, seasonId INTEGER,
    start_date TIMESTAMP, processed BOOLEAN DEFAULT false, last_updated TIMESTAMP)`);
  await pool.query(`CREATE TABLE team_event_stats (team_number TEXT, sku TEXT, opr FLOAT, dpr FLOAT,
    ccwm FLOAT, win_rate FLOAT, wins INTEGER, losses INTEGER, ties INTEGER, PRIMARY KEY (team_number, sku))`);
  await pool.query(`CREATE TABLE skills_standings (teamNumber TEXT, matchType TEXT, seasonId INTEGER, score INTEGER)`);
  await pool.query(`CREATE TABLE re_events (id INTEGER PRIMARY KEY, season_id INTEGER NOT NULL,
    program TEXT NOT NULL, start_at TIMESTAMPTZ, body JSONB NOT NULL,
    results_synced_at TIMESTAMPTZ, final_at TIMESTAMPTZ, last_error TEXT)`);
});

after(async () => { if (pool) await pool.end(); });

beforeEach(async () => {
  if (skip) return;
  await pool.query('TRUNCATE events, team_event_stats, skills_standings, re_events');
});

const OLD = 197, CUR = 204;
async function event(sku, seasonId) {
  await pool.query('INSERT INTO events (sku, seasonid, processed) VALUES ($1, $2, true)', [sku, seasonId]);
}
async function stat(team, sku, { ccwm, winRate, opr = ccwm }) {
  await pool.query(`INSERT INTO team_event_stats (team_number, sku, opr, dpr, ccwm, win_rate, wins, losses, ties)
    VALUES ($1, $2, $3, 0, $4, $5, 0, 0, 0)`, [team, sku, opr, ccwm, winRate]);
}

test('strength counts only the events of the season asked for', { skip }, async () => {
  // Last season: 1A dominated. This season: 1A has one weak event.
  await event('RE-V5RC-25-0001', OLD);
  await event('RE-V5RC-26-1135', OLD);   // 2026 SKU, 2025-26 season
  await event('VE-V5-26-65559', CUR);    // new-style SKU, this season
  await stat('1A', 'RE-V5RC-25-0001', { ccwm: 40, winRate: 1 });
  await stat('1A', 'RE-V5RC-26-1135', { ccwm: 40, winRate: 1 });
  await stat('1A', 'VE-V5-26-65559', { ccwm: -5, winRate: 0.2 });
  await stat('2B', 'VE-V5-26-65559', { ccwm: 10, winRate: 0.8 });
  await stat('3C', 'RE-V5RC-25-0001', { ccwm: 20, winRate: 0.9 });   // last season only

  const cur = await getTeamPerformanceV2(pool, ['1A', '2B', '3C'], CUR);
  const byTeam = Object.fromEntries(cur.map(r => [r.teamNumber, r]));
  assert.equal(byTeam['1A'].n, 1, 'only the event of this season');
  assert.equal(byTeam['1A'].ccwm, '-5.00');
  assert.equal(byTeam['2B'].n, 1, 'VE- SKUs count too');
  assert.equal(byTeam['3C'], undefined, 'no events this season: no score');
  assert.ok(byTeam['2B'].strength > byTeam['1A'].strength);

  const old = await getTeamPerformanceV2(pool, ['1A'], OLD);
  assert.equal(old[0].n, 2);
  assert.equal(old[0].ccwm, '40.00');
});

test('events without a season count for none', { skip }, async () => {
  await event('RE-V5RC-25-0009', null);
  await stat('1A', 'RE-V5RC-25-0009', { ccwm: 30, winRate: 1 });
  assert.deepEqual(await getTeamPerformanceV2(pool, ['1A'], CUR), []);
  assert.deepEqual(await getTeamPerformance(pool, ['1A'], CUR), []);
});

test('legacy score is season-scoped too', { skip }, async () => {
  await event('E-OLD', OLD);
  await event('E-CUR', CUR);
  await stat('1A', 'E-OLD', { ccwm: 0, opr: 30, winRate: 1 });
  await stat('1A', 'E-CUR', { ccwm: 0, opr: 0, winRate: 0 });
  const [row] = await getTeamPerformance(pool, ['1A'], CUR);
  assert.equal(row.opr, '0.00');
  assert.equal(row.winRate, '0.0%');
});

test('backfill takes seasons from the mirror, then the API', { skip }, async () => {
  await event('RE-MIRROR', null);
  await event('RE-API-1', null);
  await event('RE-API-2', null);
  await event('RE-GONE', null);
  await event('RE-KNOWN', OLD);
  await pool.query(`INSERT INTO re_events (id, season_id, program, start_at, body)
    VALUES (1, $1, 'VRC', '2026-12-01', '{"sku":"RE-MIRROR"}')`, [CUR]);

  const asked = [];
  const lookup = async (skus) => {
    asked.push(skus);
    return [
      { sku: 'RE-API-1', season: { id: OLD }, start: '2025-10-04T00:00:00Z' },
      { sku: 'RE-API-2', season: { id: OLD }, start: null },
      { sku: 'RE-OTHER', season: { id: 1 } },   // not asked for: ignored
    ].filter(e => skus.includes(e.sku) || e.sku === 'RE-OTHER');
  };
  const result = await backfillEventSeasons(pool, lookup, { batch: 2, logFn: () => {} });
  assert.deepEqual(result, { fromMirror: 1, fromApi: 2, unknown: 1 });
  assert.deepEqual(asked, [['RE-API-1', 'RE-API-2'], ['RE-GONE']], 'only events without a season, in batches');

  const { rows } = await pool.query('SELECT sku, seasonid, start_date FROM events ORDER BY sku');
  const s = Object.fromEntries(rows.map(r => [r.sku, r]));
  assert.equal(s['RE-MIRROR'].seasonid, CUR);
  assert.ok(s['RE-MIRROR'].start_date);
  assert.equal(s['RE-API-1'].seasonid, OLD);
  assert.ok(s['RE-API-1'].start_date);
  assert.equal(s['RE-GONE'].seasonid, null);
  assert.equal(s['RE-KNOWN'].seasonid, OLD);

  // Second run: only the unknown event is asked about again
  asked.length = 0;
  assert.deepEqual(await backfillEventSeasons(pool, lookup, { logFn: () => {} }), { fromMirror: 0, fromApi: 0, unknown: 1 });
  assert.deepEqual(asked, [['RE-GONE']]);
});

// ---- ratings from an event's matches --------------------------------------------
// Four teams, each pair partnered once; scores are exactly the sum of OPRs
// 1A=40, 2B=30, 3C=20, 4D=10, so the solve is exact.
const side = (color, score, teams) => ({ color, score, teams: teams.map(name => ({ team: { id: 1, name }, sitting: false })) });
const match = (id, red, redScore, blue, blueScore, scored = true) =>
  ({ id, scored, started: scored ? '2026-12-01T10:00:00Z' : null, alliances: [side('red', redScore, red), side('blue', blueScore, blue)] });
const MATCHES = [
  match(1, ['1A', '2B'], 70, ['3C', '4D'], 30),
  match(2, ['1A', '3C'], 60, ['2B', '4D'], 40),
  match(3, ['1A', '4D'], 50, ['2B', '3C'], 50),
  match(4, ['1A', '5E'], 0, ['2B', '3C'], 0, false),   // not played yet
];

test('saveEventStats: ratings and records of the teams that played, with the event\'s season', { skip }, async () => {
  const n = await saveEventStats(pool, { sku: 'VE-V5-26-1', seasonId: CUR, start: '2026-12-01T00:00:00Z' }, MATCHES);
  assert.equal(n, 4, '5E has not played');
  const stats = Object.fromEntries((await pool.query('SELECT * FROM team_event_stats')).rows.map(r => [r.team_number, r]));
  assert.deepEqual(Object.keys(stats).sort(), ['1A', '2B', '3C', '4D']);
  assert.equal(stats['1A'].opr, 40);
  assert.equal(stats['4D'].opr, 10);
  assert.deepEqual([stats['1A'].wins, stats['1A'].losses, stats['1A'].ties], [2, 0, 1]);
  assert.ok(Math.abs(stats['1A'].win_rate - 2 / 3) < 1e-9);
  assert.equal(stats['4D'].win_rate, 0);
  const [ev] = (await pool.query('SELECT seasonid, processed, start_date FROM events')).rows;
  assert.equal(ev.seasonid, CUR);
  assert.equal(ev.processed, true);
  assert.ok(ev.start_date);

  // Stored again with more matches: rows updated in place
  await saveEventStats(pool, { sku: 'VE-V5-26-1', seasonId: CUR }, [...MATCHES, match(5, ['1A', '2B'], 70, ['3C', '4D'], 30)]);
  const [a] = (await pool.query(`SELECT wins FROM team_event_stats WHERE team_number = '1A'`)).rows;
  assert.equal(a.wins, 3);
  assert.equal((await pool.query('SELECT seasonid FROM events')).rows[0].seasonid, CUR, 'season kept');
});

test('saveEventStats: nothing stored without scored matches or when ratings cannot be solved', { skip }, async () => {
  assert.equal(await saveEventStats(pool, { sku: 'E-NONE', seasonId: CUR }, [MATCHES[3]]), 0);
  // One match: four teams cannot be told apart
  assert.equal(await saveEventStats(pool, { sku: 'E-ONE', seasonId: CUR }, [MATCHES[0]]), 0);
  assert.equal((await pool.query('SELECT COUNT(*)::int n FROM events')).rows[0].n, 0);
  assert.equal((await pool.query('SELECT COUNT(*)::int n FROM team_event_stats')).rows[0].n, 0);
});

test('backfillEventStats: finished synced VRC events not yet analysed, from stored matches', { skip }, async () => {
  const body = (id, sku, divisions = [1]) => JSON.stringify({ id, sku, start: '2026-11-01T00:00:00Z', season: { id: CUR }, divisions: divisions.map(d => ({ id: d })) });
  const add = (id, program, sku, { synced = true, final = true, divisions } = {}) => pool.query(
    `INSERT INTO re_events (id, season_id, program, start_at, body, results_synced_at, final_at)
     VALUES ($1, $2, $3, now(), $4, $5, $6)`,
    [id, CUR, program, body(id, sku, divisions), synced ? new Date() : null, final ? new Date() : null]);
  await add(1, 'VRC', 'RE-A', { divisions: [1, 2] });       // two divisions -> analysed
  await add(2, 'VRC', 'RE-DONE');                          // already analysed
  await add(3, 'VEXIQ', 'RE-IQ');                          // not VRC
  await add(4, 'VRC', 'RE-LIVE', { final: false });        // live: left to the sync
  await add(5, 'VRC', 'RE-NOSYNC', { synced: false });     // results never fetched
  await add(6, 'VRC', 'RE-EMPTY');                         // no scored matches
  await add(7, 'VRC', 'RE-ERR');                           // matches unreadable
  await event('RE-DONE', CUR);
  await pool.query(`UPDATE events SET last_updated = now() + interval '1 minute' WHERE sku = 'RE-DONE'`);

  const asked = [];
  const divisionMatches = async (eventId, divisionId) => {
    asked.push(`${eventId}/${divisionId}`);
    if (eventId === 7) throw new Error('no matches');
    if (eventId === 1) return divisionId === 1 ? MATCHES.slice(0, 2) : MATCHES.slice(2);
    return [];
  };
  const result = await backfillEventStats(pool, divisionMatches, { logFn: () => {} });
  assert.deepEqual(result, { events: 3, saved: 1, noStats: 1, failed: 1 });
  assert.deepEqual(asked.sort(), ['1/1', '1/2', '6/1', '7/1']);
  const [ev] = (await pool.query(`SELECT seasonid, processed FROM events WHERE sku = 'RE-A'`)).rows;
  assert.deepEqual(ev, { seasonid: CUR, processed: true });
  assert.equal((await pool.query(`SELECT COUNT(*)::int n FROM team_event_stats WHERE sku = 'RE-A'`)).rows[0].n, 4);

  // Strength now comes from it
  const [perf] = await getTeamPerformanceV2(pool, ['1A'], CUR);
  assert.equal(perf.n, 1);
});

test('saveEventStats: a re-save replaces the event\'s rows; a match in progress (0-0) is not a tie', { skip }, async () => {
  // Rows from an earlier save (or the old ingest) for a team not in the final data
  await stat('9Z', 'VE-V5-26-2', { ccwm: 0, winRate: 0 });
  const inProgress = { ...match(9, ['1A', '2B'], 0, ['3C', '4D'], 0), scored: false };
  await saveEventStats(pool, { sku: 'VE-V5-26-2', seasonId: CUR }, [...MATCHES.slice(0, 3), inProgress]);
  const rows = (await pool.query(`SELECT team_number, wins, losses, ties FROM team_event_stats WHERE sku = 'VE-V5-26-2' ORDER BY 1`)).rows;
  assert.deepEqual(rows.map(r => r.team_number), ['1A', '2B', '3C', '4D'], '9Z removed');
  assert.deepEqual([rows[0].wins, rows[0].losses, rows[0].ties], [2, 0, 1], 'in-progress match not counted');
});

test('backfillEventStats: redoes ratings older than the results; leaves out events gone (404)', { skip }, async () => {
  const body = (id, sku) => JSON.stringify({ id, sku, season: { id: CUR }, divisions: [{ id: 1 }] });
  const add = (id, sku, lastError = null) => pool.query(
    `INSERT INTO re_events (id, season_id, program, start_at, body, results_synced_at, final_at, last_error)
     VALUES ($1, $2, 'VRC', now(), $3, now(), now(), $4)`, [id, CUR, body(id, sku), lastError]);
  await add(1, 'RE-STALE');                 // rated mid-event, final results came after
  await add(2, 'RE-FRESH');                 // rated after its last results
  await add(3, 'RE-GONE', '404: gone');     // went 404 after a live results sync
  await pool.query(`INSERT INTO events (sku, seasonid, processed, last_updated) VALUES
    ('RE-STALE', $1, true, now() - interval '1 hour'), ('RE-FRESH', $1, true, now() + interval '1 minute')`, [CUR]);

  const asked = [];
  const result = await backfillEventStats(pool, async (eventId) => { asked.push(eventId); return MATCHES; }, { logFn: () => {} });
  assert.deepEqual(asked, [1]);
  assert.deepEqual(result, { events: 1, saved: 1, noStats: 0, failed: 0 });
});

// ---- whole season and change announcements (for services/strengthCache.js) ------
/** Seasons announced as changed while `work` runs. */
async function announced(work) {
  const seasons = [];
  const stop = onStrengthDataChanged(s => seasons.push(s));
  try { await work(); } finally { stop(); }
  return seasons;
}

test('the cached season gives exactly what asking the database for some teams gives', { skip }, async () => {
  const random = (() => { let x = 7; return () => (x = (x * 16807) % 2147483647) / 2147483647; })();
  const teams = Array.from({ length: 60 }, (_, i) => `${100 + i}${'ABC'[i % 3]}`);
  for (const [sku, season] of [['E1', CUR], ['E2', CUR], ['E3', CUR], ['E4', OLD]]) {
    await event(sku, season);
    for (const t of teams) {
      if (random() < 0.5) await stat(t, sku, { ccwm: Math.round(random() * 6000 - 2000) / 100, winRate: random(), opr: random() * 60 });
    }
  }
  for (const t of teams) {
    if (random() < 0.7) await pool.query('INSERT INTO skills_standings VALUES ($1, $2, $3, $4)', [t, 'VRC', CUR, Math.round(random() * 200)]);
  }
  await pool.query(`INSERT INTO skills_standings VALUES ('100A', 'VEXIQ', $1, 999)`, [CUR]);   // other program

  const cache = createStrengthCache({ compute: (season) => getTeamPerformanceV2(pool, null, season) });
  try {
    for (const season of [CUR, OLD, 999]) {
      for (const asked of [teams, teams.slice(5, 9), ['159C', '100A', 'NOPE', '100A'], ['NOPE'], []]) {
        assert.deepEqual(await cache.get(asked, season), await getTeamPerformanceV2(pool, asked, season));
      }
    }
  } finally {
    cache.close();
  }
});

test('saveEventStats announces its season, but not when the same results are stored again', { skip }, async () => {
  const save = (matches, seasonId = CUR) => () => saveEventStats(pool, { sku: 'VE-V5-26-3', seasonId }, matches);
  assert.deepEqual(await announced(save([MATCHES[3]])), [], 'nothing stored');
  assert.deepEqual(await announced(save(MATCHES)), [CUR]);
  assert.deepEqual(await announced(save(MATCHES)), [], 'same results');
  assert.deepEqual(await announced(save(MATCHES, null)), [], 'same results, season not given: it is kept');

  const corrected = [match(1, ['1A', '2B'], 75, ['3C', '4D'], 30), ...MATCHES.slice(1)];
  assert.deepEqual(await announced(save(corrected)), [CUR], 'a corrected score');
  assert.deepEqual(await announced(save(corrected, OLD)), [OLD, CUR], 'moved to another season: both change');

  await stat('9Z', 'VE-V5-26-3', { ccwm: 0, winRate: 0 });
  assert.deepEqual(await announced(save(corrected, OLD)), [OLD], 'a team that did not play is removed');
});

test('saveEventStats announces after the commit, and not at all when it fails', { skip }, async () => {
  let seen = null;
  const stop = onStrengthDataChanged(() => { seen = pool.query('SELECT COUNT(*)::int n FROM team_event_stats'); });
  await saveEventStats(pool, { sku: 'VE-V5-26-4', seasonId: CUR }, MATCHES);
  stop();
  assert.equal((await seen).rows[0].n, 4, 'another connection sees the new rows');
  assert.deepEqual(await announced(() =>
    assert.rejects(saveEventStats(pool, { sku: 'VE-V5-26-5', seasonId: 'not a season' }, MATCHES))), []);
});

test('backfillEventSeasons announces a change only when an event got its season', { skip }, async () => {
  await event('RE-X', null);
  const run = (lookup) => () => backfillEventSeasons(pool, lookup, { logFn: () => {} });
  assert.deepEqual(await announced(run(async () => [])), []);
  assert.deepEqual(await announced(run(async () => [{ sku: 'RE-X', season: { id: OLD } }])), [null]);
  assert.deepEqual(await announced(run(async () => [])), []);
});
