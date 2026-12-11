// Tests for season scoping of performance scores (services/analysis.js): a
// team's strength counts only the analysed events of the season asked for,
// and the backfill gives events stored without a season their season.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://... node --test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { getTeamPerformance, getTeamPerformanceV2, backfillEventSeasons } from './analysis.js';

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
    program TEXT NOT NULL, start_at TIMESTAMPTZ, body JSONB NOT NULL)`);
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
