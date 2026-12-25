// Tests for season scoping of performance scores (services/analysis.js): a
// team's strength counts only the analysed events of the season asked for,
// and the backfill gives events stored without a season their season.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://... node --test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createStrengthCache, onStrengthDataChanged } from './strengthCache.js';
import { getTeamPerformance, getTeamPerformanceV2, backfillEventSeasons, saveEventStats, backfillEventStats, STATS_VERSION } from './analysis.js';
import { uniqueMatches } from './reData.js';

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
    start_date TIMESTAMP, processed BOOLEAN DEFAULT false, last_updated TIMESTAMP, stats_version INTEGER)`);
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
  await pool.query('INSERT INTO events (sku, seasonid, processed, stats_version) VALUES ($1, $2, true, $3)', [sku, seasonId, STATS_VERSION]);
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

// [session A or B + number, red teams, red score, blue teams, blue score]
const C2C = `
A1 62880D 11566C 58 1353W 11030B 8
A2 1353T 11566B 38 59968X 62888X 16
A3 11030A 76194B 32 76194A 62880E 104
A4 62880B 62880C 60 62880A 88288A 18
A5 11566D 62880E 40 62888X 62880D 58
A6 1353W 76194A 36 62880C 11566B 100
A7 11030B 59968X 18 62880B 11030A 22
A8 62880A 76194B 87 1353T 11566D 34
A9 88288A 11566C 128 76194A 59968X 8
A10 11030B 1353T 20 62880E 62880C 72
A11 62888X 62880B 69 11566C 76194B 29
A12 11030A 11566B 18 62880A 62880D 87
A13 88288A 11566D 58 1353W 62888X 0
B1 59968S 59968X 14 1353T 1353F 62
B2 11030B 88288A 70 11566C 62880B 10
B3 1353W 11566B 14 62888X 76194B 82
B4 59968K 11566D 14 11030A 62880A 92
B5 62880C 76194A 145 59968X 1353F 18
B6 88288A 11566D 70 11566B 59968S 18
B7 11030A 1353T 27 11030B 76194B 20
B8 11566C 62888X 59 76194A 59968K 19
B9 62880B 62880A 38 1353W 62880C 40
B10 11030B 62888X 36 11566D 59968X 52
B11 1353T 62880B 56 11566B 76194A 30
B12 1353W 1353F 26 88288A 59968K 160
B13 76194B 59968S 62 62880A 11566C 44
B14 62880C 11030A 101 62888X 88288A 117
`;

const practice = (...args) => ({ ...match(...args), name: 'Practice #1', round: 1, instance: 1, matchnum: 1 });

test('practice matches do not count in ratings or records, and a team that only practised has no row', { skip }, async () => {
  const real = MATCHES.map(m => ({ ...m, round: 2 }));
  await saveEventStats(pool, { sku: 'E-REAL', seasonId: CUR }, real);
  const n = await saveEventStats(pool, { sku: 'E-WITH-PRACTICE', seasonId: CUR },
    [practice(11, ['4D', '6F'], 200, ['1A', '2B'], 0), ...real, practice(12, ['4D', '6F'], 0, ['1A', '3C'], 90, false)]);
  assert.equal(n, 4, '6F only practised');
  const rows = async (sku) => (await pool.query(
    'SELECT team_number, opr, dpr, ccwm, win_rate, wins, losses, ties FROM team_event_stats WHERE sku = $1 ORDER BY team_number', [sku])).rows;
  assert.deepEqual(await rows('E-WITH-PRACTICE'), await rows('E-REAL'));
});

test('ratings an earlier version made with practice matches go away when none can be made without them', { skip }, async () => {
  const PRACTICES = MATCHES.slice(0, 3).map(m => ({ ...m, round: 1 }));
  const stats = async (sku) => (await pool.query('SELECT COUNT(*)::int n FROM team_event_stats WHERE sku = $1', [sku])).rows[0].n;
  const events = [];
  const stop = onStrengthDataChanged(s => events.push(s));
  try {
    for (const [sku, matches] of [
      ['E-ONLY', PRACTICES],                                             // only practice
      ['E-UNSOLVABLE', [...PRACTICES, { ...MATCHES[0], round: 2 }]],     // one real match: teams cannot be told apart
    ]) {
      const save = () => saveEventStats(pool, { sku, seasonId: CUR }, matches);
      assert.equal(await save(), 0);
      assert.equal((await pool.query('SELECT COUNT(*)::int n FROM events WHERE sku = $1', [sku])).rows[0].n, 0, 'unknown event: nothing stored');

      await event(sku, CUR);
      await stat('1A', sku, { ccwm: 40, winRate: 1 });
      events.length = 0;
      assert.equal(await save(), 0);
      assert.equal(await stats(sku), 1, 'this version made them: kept');
      assert.deepEqual(events, []);

      await pool.query('UPDATE events SET stats_version = 2 WHERE sku = $1', [sku]);
      assert.equal(await save(), 0);
      assert.equal(await stats(sku), 0, 'made with practice: gone');
      assert.deepEqual(events, [CUR], 'the strength cache is told');
      const [e] = (await pool.query('SELECT stats_version, processed, seasonid FROM events WHERE sku = $1', [sku])).rows;
      assert.deepEqual([e.stats_version, e.processed, e.seasonid], [STATS_VERSION, true, CUR]);
    }

    // Without practice matches, ratings that cannot be made again are left alone
    await event('E-EMPTY', CUR);
    await stat('1A', 'E-EMPTY', { ccwm: 40, winRate: 1 });
    await pool.query("UPDATE events SET stats_version = 2 WHERE sku = 'E-EMPTY'");
    assert.equal(await saveEventStats(pool, { sku: 'E-EMPTY', seasonId: CUR }, []), 0);
    assert.equal(await stats('E-EMPTY'), 1);
  } finally {
    stop?.();
  }
});

test('backfillEventStats: ratings made with practice matches are redone once, without them', { skip }, async () => {
  const start = '2026-12-05T00:00:00Z';
  for (const [id, sku] of [[1, 'E-1'], [2, 'E-2']]) {
    await pool.query(`INSERT INTO re_events (id, season_id, program, start_at, body, results_synced_at, final_at)
      VALUES ($1, $2, 'VRC', $3, $4, now(), now())`,
      [id, CUR, start, JSON.stringify({ id, sku, season: { id: CUR }, start, divisions: [{ id: 1 }] })]);
    await pool.query(`INSERT INTO events (sku, seasonid, processed, last_updated, stats_version)
      VALUES ($1, $2, true, now() + interval '1 minute', 2)`, [sku, CUR]);
    await stat('6F', sku, { ccwm: 100, winRate: 1 });
  }
  const stored = {
    1: [practice(11, ['4D', '6F'], 200, ['1A', '2B'], 0), ...MATCHES.map(m => ({ ...m, round: 2 }))],
    2: [practice(11, ['4D', '6F'], 200, ['1A', '2B'], 0)],
  };
  const run = () => backfillEventStats(pool, async (id) => stored[id], { logFn: () => {} });
  assert.deepEqual(await run(), { events: 2, saved: 1, noStats: 1, failed: 0 });
  const { rows } = await pool.query('SELECT sku, team_number FROM team_event_stats ORDER BY 1, 2');
  assert.deepEqual(rows.map(r => `${r.sku} ${r.team_number}`), ['E-1 1A', 'E-1 2B', 'E-1 3C', 'E-1 4D']);
  assert.equal((await run()).events, 0, 'once');
});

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
  await add(4, 'RE-OLD-RULE');              // rated after its last results, but by an older calculation
  await pool.query(`INSERT INTO events (sku, seasonid, processed, last_updated, stats_version) VALUES
    ('RE-STALE', $1, true, now() - interval '1 hour', $2), ('RE-FRESH', $1, true, now() + interval '1 minute', $2),
    ('RE-OLD-RULE', $1, true, now() + interval '1 minute', NULL)`, [CUR, STATS_VERSION]);

  const asked = [];
  const result = await backfillEventStats(pool, async (eventId) => { asked.push(eventId); return MATCHES; }, { logFn: () => {} });
  assert.deepEqual(asked.sort(), [1, 4]);
  assert.deepEqual(result, { events: 2, saved: 2, noStats: 0, failed: 0 });
  assert.equal((await backfillEventStats(pool, async () => MATCHES, { logFn: () => {} })).events, 0, 'done once');
});

test('saveEventStats: a match RobotEvents left unscored counts when the first side has 0', { skip }, async () => {
  // As MATCHES, but the first-listed side lost 0-100: 1A+2B=100, so with it the solve changes
  const zero = { id: 5, scored: false, started: '2026-12-01T11:00:00Z',
    alliances: [side('blue', 0, ['3C', '4D']), side('red', 100, ['1A', '2B'])] };
  const ccwm = async (matches) => {
    await saveEventStats(pool, { sku: 'VE-V5-26-4', seasonId: CUR }, matches);
    return (await pool.query(`SELECT team_number, ccwm, wins + losses + ties AS played FROM team_event_stats
      WHERE sku = 'VE-V5-26-4' ORDER BY 1`)).rows;
  };
  const left = await ccwm([...MATCHES.slice(0, 3), zero]);
  assert.ok(left.every(r => r.played === 4));
  assert.deepEqual(left, await ccwm([...MATCHES.slice(0, 3), { ...zero, scored: true }]), 'the scored flag makes no difference');
  assert.notDeepEqual(left.map(r => r.ccwm), (await ccwm(MATCHES.slice(0, 3))).map(r => r.ccwm));
});

test('a league counts every session, though its match numbers start again (official scores of C2C Override League, 2026-12-04 and 12-18)', { skip }, async () => {
  const list = C2C.trim().split('\n').map((line, i) => {
    const [key, r1, r2, red, b1, b2, blue] = line.trim().split(/\s+/);
    const n = Number(key.slice(1));
    const day = key[0] === 'A' ? '2026-12-04' : '2026-12-18';
    return { id: i + 1, round: 2, instance: 1, matchnum: n, scored: true,
      scheduled: `${day}T${17 + Math.floor(n / 10)}:${String((n % 10) * 6).padStart(2, '0')}:00-05:00`,
      alliances: [side('red', Number(red), [r1, r2]), side('blue', Number(blue), [b1, b2])] };
  });
  assert.equal(uniqueMatches(list).length, 27);
  // Pages that overlapped: every match twice, with new IDs
  const twice = [...list, ...list.map(m => ({ ...m, id: m.id + 1000 }))];
  assert.equal(uniqueMatches(twice).length, 27);

  await saveEventStats(pool, { sku: 'VE-V5-26-C2C', seasonId: CUR }, uniqueMatches(twice));
  const rows = (await pool.query(`SELECT team_number, ccwm, wins, losses, ties FROM team_event_stats
    WHERE sku = 'VE-V5-26-C2C' AND team_number IN ('1353T', '62880B', '62880D') ORDER BY 1`)).rows;
  assert.deepEqual(rows.map(r => [r.team_number, r.ccwm, r.wins, r.losses]),
    [['1353T', 21.62, 4, 2], ['62880B', -3.4, 4, 2], ['62880D', 41.01, 3, 0]]);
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
