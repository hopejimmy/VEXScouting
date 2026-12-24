// Tests for season-scoped skills standings: the one-time migration, season
// sync + prune, the job lock, and the season-scoped queries.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://... node --test
// Every test recreates the tables it uses. Skipped when TEST_DATABASE_URL is
// not set. The VEX events API is replaced by a local fake server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import pg from 'pg';
import { onStrengthDataChanged } from './strengthCache.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const skip = DB_URL ? false : 'TEST_DATABASE_URL not set';

// ---- fake VEX API ---------------------------------------------------------
// skills[seasonId][grade] = array of records, or a number = HTTP error status
const fake = { skills: {}, currentSeason: { 1: 204, 41: 203 }, requests: [] };

const record = (num, rank, score, name = `Team ${num}`) => ({
  rank,
  team: { team: num, teamName: name, organization: `${name} Org`, eventRegion: 'Ontario', country: 'Canada' },
  scores: { score, programming: Math.floor(score / 2), driver: Math.ceil(score / 2), maxProgramming: Math.floor(score / 2), maxDriver: Math.ceil(score / 2) },
});

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  fake.requests.push(url.pathname + url.search);
  const json = (body, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === '/api/v2/seasons') {
    const program = Number(url.searchParams.get('program[]'));
    return json({ data: [{ id: fake.currentSeason[program], name: 'Current', start: '2026-04-01' }] });
  }
  const m = url.pathname.match(/^\/api\/seasons\/(\d+)\/skills$/);
  if (m) {
    const list = fake.skills[m[1]]?.[url.searchParams.get('grade_level')];
    if (typeof list === 'number') return json({ error: 'boom' }, list);
    return json(list || []);
  }
  json({ error: 'not found' }, 404);
});

let pool;
let mod; // modules under test, imported after the fake API origin is set

before(async () => {
  if (skip) return;
  await new Promise(r => server.listen(0, r));
  process.env.ROBOTEVENTS_API_ORIGIN = `http://localhost:${server.address().port}`;
  process.env.ROBOTEVENTS_API_TOKEN = 'test';
  pool = new pg.Pool({ connectionString: DB_URL });
  mod = {
    ...(await import('./skillsMigration.js')),
    ...(await import('./skillsRefresh.js')),
    queries: await import('./skillsQueries.js'),
  };
  mod.timing.betweenListsMs = 0;
  mod.timing.retryMs = 0;
});

after(async () => {
  if (skip) return;
  await pool.end();
  server.close();
});

// ---- schema helpers -------------------------------------------------------
const COLUMNS = `
  teamNumber TEXT NOT NULL, teamName TEXT, organization TEXT, eventRegion TEXT, countryRegion TEXT,
  rank INTEGER, score INTEGER, autonomousSkills INTEGER, driverSkills INTEGER,
  highestAutonomousSkills INTEGER, highestDriverSkills INTEGER,
  highestAutonomousTimestamp TEXT, highestDriverTimestamp TEXT,
  highestAutonomousStopTime INTEGER, highestDriverStopTime INTEGER,
  matchType TEXT NOT NULL DEFAULT 'VRC', grade TEXT, lastUpdated TIMESTAMP DEFAULT CURRENT_TIMESTAMP`;

async function oldSchema() {
  await pool.query('DROP TABLE IF EXISTS skills_standings');
  await pool.query(`CREATE TABLE skills_standings (${COLUMNS}, PRIMARY KEY (teamNumber, matchType))`);
}

async function newSchema() {
  await pool.query('DROP TABLE IF EXISTS skills_standings');
  await pool.query(`CREATE TABLE skills_standings (${COLUMNS}, seasonId INTEGER NOT NULL,
    PRIMARY KEY (teamNumber, matchType, seasonId))`);
  await pool.query('DROP TABLE IF EXISTS season_config');
  await pool.query(`CREATE TABLE season_config (program TEXT PRIMARY KEY, season_id INTEGER, season_name TEXT, updated_at TIMESTAMP)`);
}

const insertOld = (num, matchType, rank, score, lastUpdated) => pool.query(
  `INSERT INTO skills_standings (teamNumber, teamName, matchType, rank, score, lastUpdated)
   VALUES ($1, $1, $2, $3, $4, $5)`, [num, matchType, rank, score, lastUpdated]);

const insertNew = (num, matchType, seasonId, rank, score, name = `Team ${num}`, grade = null) => pool.query(
  `INSERT INTO skills_standings (teamNumber, teamName, organization, matchType, seasonId, rank, score,
     autonomousSkills, driverSkills, highestAutonomousSkills, highestDriverSkills, grade)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $8, $8, $9)`,
  [num, name, `${name} Org`, matchType, seasonId, rank, score, score == null ? null : Math.floor(score / 2), grade]);

const rows = async (sql, params) => (await pool.query(sql, params)).rows;
const primaryKey = async () => (await rows(`
  SELECT a.attname FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
   WHERE i.indrelid = 'skills_standings'::regclass AND i.indisprimary ORDER BY a.attname`)).map(r => r.attname);

// ---- migration ------------------------------------------------------------
test('migration (before a PR #75 refresh): keeps the latest refresh, deletes older rows, VEXU -> 0', { skip }, async () => {
  await oldSchema();
  await insertOld('1A', 'VRC', 1, 300, '2026-12-07 03:00');      // latest refresh
  await insertOld('2B', 'VRC', 2, 250, '2026-12-07 03:04');      // latest refresh, later in the run
  await insertOld('OLD1', 'VRC', 9, 100, '2026-05-01 03:00');    // last season, still ranked
  await insertOld('3C', 'VEXIQ', 1, 150, '2026-12-07 03:10');
  await insertOld('OLD2', 'VEXIQ', 4, 90, '2026-04-30 03:00');
  await insertOld('U1', 'VEXU', 1, 50, '2025-01-01 00:00');

  const result = await mod.migrateSkillsToSeasons(pool, { VRC: 204, VEXIQ: 203 });
  assert.deepEqual(result, { migrated: true, kept: { VRC: 2, VEXIQ: 1 }, deleted: 2, vexu: 1 });
  assert.deepEqual(
    await rows('SELECT teamnumber, matchtype, seasonid FROM skills_standings ORDER BY teamnumber'),
    [
      { teamnumber: '1A', matchtype: 'VRC', seasonid: 204 },
      { teamnumber: '2B', matchtype: 'VRC', seasonid: 204 },
      { teamnumber: '3C', matchtype: 'VEXIQ', seasonid: 203 },
      { teamnumber: 'U1', matchtype: 'VEXU', seasonid: 0 },
    ]);
  assert.deepEqual(await primaryKey(), ['matchtype', 'seasonid', 'teamnumber']);
  const [{ is_nullable }] = await rows(`SELECT is_nullable FROM information_schema.columns
    WHERE table_name = 'skills_standings' AND column_name = 'seasonid'`);
  assert.equal(is_nullable, 'NO');

  // Second run is a no-op
  assert.deepEqual(await mod.migrateSkillsToSeasons(pool, { VRC: 204, VEXIQ: 203 }), { migrated: false });
});

test('migration (after a PR #75 refresh): stale rows already have null stats and are deleted', { skip }, async () => {
  await oldSchema();
  await insertOld('1A', 'VRC', 1, 300, '2026-12-08 03:00');
  await insertOld('OLD1', 'VRC', null, null, '2026-05-01 03:00');
  const result = await mod.migrateSkillsToSeasons(pool, { VRC: 204, VEXIQ: 203 });
  assert.deepEqual(result.kept, { VRC: 1, VEXIQ: 0 });
  assert.equal(result.deleted, 1);
  assert.deepEqual(await rows('SELECT teamnumber, seasonid FROM skills_standings'), [{ teamnumber: '1A', seasonid: 204 }]);
});

test('migration aborts without changes when a program with rows has no current season', { skip }, async () => {
  await oldSchema();
  await insertOld('1A', 'VRC', 1, 300, '2026-12-07 03:00');
  await assert.rejects(mod.migrateSkillsToSeasons(pool, { VRC: null, VEXIQ: 203 }), /no current season known for VRC/);
  const cols = await rows(`SELECT column_name FROM information_schema.columns
    WHERE table_name = 'skills_standings' AND column_name = 'seasonid'`);
  assert.equal(cols.length, 0);
  assert.equal((await rows('SELECT COUNT(*)::int AS n FROM skills_standings'))[0].n, 1);
  assert.deepEqual(await primaryKey(), ['matchtype', 'teamnumber']);
});

// ---- season sync ----------------------------------------------------------
test('syncSeason stores rows under the season and leaves other seasons alone', { skip }, async () => {
  await newSchema();
  await insertNew('1A', 'VEXIQ', 203, 1, 200);                     // current season, untouched
  fake.skills = { 196: { 'Middle School': [record('1A', 3, 150), record('2B', 1, 180)], Elementary: [record('9E', 2, 170)] } };

  const steps = [];
  const result = await mod.syncSeason(pool, { matchType: 'VEXIQ', seasonId: 196 }, steps);
  assert.deepEqual(result, { matchType: 'VEXIQ', seasonId: 196, records: 3, pruned: 0, failed: false });
  assert.deepEqual(steps.map(s => [s.status, s.records]), [['done', 2], ['done', 1], ['done', 0]]);
  assert.deepEqual(
    await rows('SELECT teamnumber, seasonid, rank, score, grade FROM skills_standings ORDER BY seasonid, teamnumber'),
    [
      { teamnumber: '1A', seasonid: 196, rank: 3, score: 150, grade: 'Middle School' },
      { teamnumber: '2B', seasonid: 196, rank: 1, score: 180, grade: 'Middle School' },
      { teamnumber: '9E', seasonid: 196, rank: 2, score: 170, grade: 'Elementary School' },
      { teamnumber: '1A', seasonid: 203, rank: 1, score: 200, grade: null },
    ]);
});

test('re-sync prunes teams that dropped off; a failed or empty list prunes nothing', { skip }, async () => {
  await newSchema();
  fake.skills = { 196: { 'Middle School': [record('1A', 1, 150), record('2B', 2, 140)], Elementary: [record('9E', 3, 130)] } };
  await mod.syncSeason(pool, { matchType: 'VEXIQ', seasonId: 196 });

  // 2B drops off, but the Elementary list fails: nothing pruned
  fake.skills[196]['Middle School'] = [record('1A', 1, 155)];
  fake.skills[196].Elementary = 500;
  let steps = [];
  let result = await mod.syncSeason(pool, { matchType: 'VEXIQ', seasonId: 196 }, steps);
  assert.equal(result.failed, true);
  assert.equal(result.pruned, 0);
  assert.deepEqual(steps.map(s => s.status), ['done', 'failed', 'skipped']);
  assert.equal((await rows(`SELECT COUNT(*)::int AS n FROM skills_standings`))[0].n, 3);

  // An empty list is suspicious: nothing pruned either
  fake.skills[196].Elementary = [];
  steps = [];
  result = await mod.syncSeason(pool, { matchType: 'VEXIQ', seasonId: 196 }, steps);
  assert.equal(result.pruned, 0);
  assert.equal(steps[2].status, 'skipped');

  // Both lists fine: 2B is pruned, 1A updated, 9E kept
  fake.skills[196].Elementary = [record('9E', 3, 130)];
  result = await mod.syncSeason(pool, { matchType: 'VEXIQ', seasonId: 196 });
  assert.equal(result.pruned, 1);
  assert.deepEqual(
    await rows('SELECT teamnumber, score FROM skills_standings ORDER BY teamnumber'),
    [{ teamnumber: '1A', score: 155 }, { teamnumber: '9E', score: 130 }]);
});

test('a VRC skills sync announces that the strength of its season changed', { skip }, async () => {
  await newSchema();
  await insertNew('GONE1', 'VRC', 204, 9, 10);
  await pool.query(`UPDATE skills_standings SET lastUpdated = now() - interval '1 day'`);
  const lists = { 'High School': [record('1A', 1, 150)], 'Middle School': [record('2B', 1, 90)], Elementary: [record('9E', 1, 80)] };
  fake.skills = { 204: lists, 203: lists };
  const seasons = [];
  const stop = onStrengthDataChanged(s => seasons.push(s));
  try {
    await mod.syncSeason(pool, { matchType: 'VEXIQ', seasonId: 203 });
    assert.deepEqual(seasons, [], 'VEX IQ has no strength scores');
    await mod.syncSeason(pool, { matchType: 'VRC', seasonId: 204 });
    assert.deepEqual(seasons, [204, 204, 204], 'each grade list, and the removed teams');
    seasons.length = 0;
    fake.skills = { 204: { 'High School': 500, 'Middle School': [record('2B', 1, 95)] } };
    await mod.syncSeason(pool, { matchType: 'VRC', seasonId: 204 });
    assert.deepEqual(seasons, [204], 'only the list that was stored');
  } finally {
    stop();
  }
});

test('syncSeason rejects unknown programs and bad season IDs', { skip }, async () => {
  await assert.rejects(mod.syncSeason(pool, { matchType: 'VEXU', seasonId: 198 }), /Unknown program/);
  await assert.rejects(mod.syncSeason(pool, { matchType: 'VRC', seasonId: 'abc' }), /Invalid season/);
});

// ---- job runner -----------------------------------------------------------
test('only one job runs at a time; the daily refresh syncs each current season', { skip }, async () => {
  await newSchema();
  fake.skills = {
    204: { 'High School': [record('1A', 1, 300)], 'Middle School': [record('2M', 2, 200)] },
    203: { 'Middle School': [record('3C', 1, 150)], Elementary: [record('4E', 2, 120)] },
  };

  const daily = mod.startDailyRefresh(pool);
  assert.ok(daily);
  assert.equal(mod.jobState.current.type, 'daily');
  assert.equal(mod.startSeasonSync(pool, { matchType: 'VRC', seasonId: 197 }), null, 'second job refused');
  assert.equal(mod.startDailyRefresh(pool), null, 'cron refused while a job runs');

  const job = await daily.done;
  assert.equal(job.status, 'done');
  assert.equal(mod.jobState.current, null);
  assert.equal(mod.jobState.history[0].id, job.id);
  assert.deepEqual(job.result.programs.map(p => [p.matchType, p.seasonId, p.records]), [['VRC', 204, 2], ['VEXIQ', 203, 2]]);
  assert.equal(job.steps.length, 6);
  assert.deepEqual(
    await rows('SELECT matchtype, seasonid, COUNT(*)::int AS n FROM skills_standings GROUP BY 1, 2 ORDER BY 1'),
    [{ matchtype: 'VEXIQ', seasonid: 203, n: 2 }, { matchtype: 'VRC', seasonid: 204, n: 2 }]);

  // A failed list marks the job failed; the lock is released either way
  fake.skills[197] = { 'High School': 500, 'Middle School': [] };
  const failed = await mod.startSeasonSync(pool, { matchType: 'VRC', seasonId: 197 }).done;
  assert.equal(failed.status, 'failed');
  const again = mod.startSeasonSync(pool, { matchType: 'VRC', seasonId: 197 });
  assert.ok(again, 'lock released after a failed job');
  await again.done;
});

test('after a season switch the daily refresh also syncs the previous season, for two weeks', { skip }, async () => {
  await newSchema();
  // VRC was on 197 until now; VEX IQ switched to 203 long ago
  await pool.query(`INSERT INTO season_config VALUES
    ('VRC', 197, 'Push Back', LOCALTIMESTAMP - interval '200 days'),
    ('VEXIQ', 203, 'Level Up', LOCALTIMESTAMP - interval '30 days')`);
  await insertNew('1A', 'VRC', 197, 1, 280, 'Team 1A', 'High School');
  await insertNew('9I', 'VEXIQ', 196, 1, 150, 'Team 9I', 'Middle School');
  fake.skills = {
    204: { 'High School': [record('1A', 1, 10)], 'Middle School': [record('2M', 1, 8)] },
    // Scores of the old season that came in after its last sync
    197: { 'High School': [record('1A', 1, 290)], 'Middle School': [record('7L', 1, 250)] },
    203: { 'Middle School': [record('3C', 1, 150)], Elementary: [record('4E', 1, 120)] },
  };
  const synced = job => job.result.programs.map(p => [p.matchType, p.seasonId]);
  const switchedAt = async () => (await rows(`SELECT updated_at FROM season_config WHERE program = 'VRC'`))[0].updated_at;

  // Day of the switch: VRC 204 and the season it left; VEX IQ only its current season
  let job = await mod.startDailyRefresh(pool).done;
  assert.equal(job.status, 'done');
  assert.deepEqual(synced(job), [['VRC', 204], ['VRC', 197], ['VEXIQ', 203]]);
  assert.deepEqual(
    await rows(`SELECT teamnumber, score FROM skills_standings WHERE seasonid = 197 ORDER BY teamnumber`),
    [{ teamnumber: '1A', score: 290 }, { teamnumber: '7L', score: 250 }]);
  const firstSwitch = await switchedAt();
  assert.deepEqual(
    await rows(`SELECT season_id, updated_at > LOCALTIMESTAMP - interval '1 minute' AS recent FROM season_config WHERE program = 'VRC'`),
    [{ season_id: 204, recent: true }], 'switch recorded');

  // A later day without a change keeps the switch time and still finishes 197
  job = await mod.startDailyRefresh(pool).done;
  assert.deepEqual(synced(job), [['VRC', 204], ['VRC', 197], ['VEXIQ', 203]]);
  assert.equal((await switchedAt()).getTime(), firstSwitch.getTime(), 'updated_at only moves on a change');

  // Two weeks later: current seasons only
  await pool.query(`UPDATE season_config SET updated_at = LOCALTIMESTAMP - interval '15 days' WHERE program = 'VRC'`);
  job = await mod.startDailyRefresh(pool).done;
  assert.deepEqual(synced(job), [['VRC', 204], ['VEXIQ', 203]]);
});

test('grade backfill re-syncs only the seasons that have rows without a grade', { skip }, async () => {
  await newSchema();
  await insertNew('1A', 'VEXIQ', 196, 1, 150);                                    // no grade
  await insertNew('5H', 'VRC', 204, 1, 300, 'Team 5H', 'High School');            // has grade
  await insertNew('U1', 'VEXU', 0, 1, 10);                                        // legacy upload, never synced
  fake.skills = { 196: { 'Middle School': [record('1A', 1, 150)], Elementary: [record('9E', 1, 140)] } };
  fake.requests = [];

  const started = await mod.startGradeBackfill(pool);
  assert.deepEqual(started.seasons, [{ matchType: 'VEXIQ', seasonId: 196 }]);
  const job = await started.done;
  assert.equal(job.status, 'done');
  assert.equal(job.type, 'grade-backfill');
  assert.ok(fake.requests.every(r => r.startsWith('/api/seasons/196/')));
  assert.deepEqual(
    await rows(`SELECT teamnumber, grade FROM skills_standings WHERE seasonid = 196 ORDER BY teamnumber`),
    [{ teamnumber: '1A', grade: 'Middle School' }, { teamnumber: '9E', grade: 'Elementary School' }]);

  // Nothing left to fill: no job
  const again = await mod.startGradeBackfill(pool);
  assert.equal(again.job, null);
  assert.deepEqual(again.seasons, []);
});

// ---- queries --------------------------------------------------------------
test('queries: identity from the latest season, stats from the requested season, unranked last', { skip }, async () => {
  await newSchema();
  // 1A: both seasons, renamed this season
  await insertNew('1A', 'VEXIQ', 196, 5, 150, 'Old Name');
  await insertNew('1A', 'VEXIQ', 203, 2, 220, 'New Name');
  // 2B: last season only
  await insertNew('2B', 'VEXIQ', 196, 1, 190, 'Bravo');
  // 3C: this season only
  await insertNew('3C', 'VEXIQ', 203, 1, 240, 'Charlie');
  // 1A in VRC too, must not leak into VEXIQ
  await insertNew('1A', 'VRC', 204, 7, 99, 'VRC Name');

  const q = mod.queries;
  const current = await q.searchTeams(pool, { q: '', matchType: 'VEXIQ', seasonId: 203 });
  assert.deepEqual(current.map(t => [t.teamNumber, t.teamName, t.rank, t.score, t.seasonId]), [
    ['3C', 'Charlie', 1, 240, 203],
    ['1A', 'New Name', 2, 220, 203],
    ['2B', 'Bravo', null, null, 203],        // known team, no data this season: unranked, last
  ]);

  const last = await q.searchTeams(pool, { q: 'name', matchType: 'VEXIQ', seasonId: 196 });
  assert.deepEqual(last.map(t => [t.teamNumber, t.teamName, t.rank]), [['1A', 'New Name', 5]]);

  const team = await q.getTeam(pool, { teamNumber: '1A', matchType: 'VEXIQ', seasonId: 196 });
  assert.equal(team.teamName, 'New Name');
  assert.equal(team.score, 150);
  assert.equal(team.matchType, 'VEXIQ');
  assert.equal((await q.getTeam(pool, { teamNumber: '3C', matchType: 'VEXIQ', seasonId: 196 })).score, null);
  assert.equal(await q.getTeam(pool, { teamNumber: 'ZZZ', matchType: 'VEXIQ', seasonId: 203 }), null);
  assert.equal(await q.getTeam(pool, { teamNumber: '3C', matchType: 'VRC', seasonId: 204 }), null);

  const several = await q.getTeams(pool, { teamNumbers: ['1A', '2B'], matchType: 'VEXIQ', seasonId: 196 });
  assert.deepEqual(several.map(t => [t.teamNumber, t.rank]), [['2B', 1], ['1A', 5]]);

  assert.deepEqual(
    (await q.getSkillsBatch(pool, { teamNumbers: ['1A', '2B', '3C'], matchType: 'VEXIQ', seasonId: 203 }))
      .sort((a, b) => a.teamNumber.localeCompare(b.teamNumber)),
    [{ teamNumber: '1A', highestDriverSkills: 110, rank: 2, grade: null }, { teamNumber: '3C', highestDriverSkills: 120, rank: 1, grade: null }]);

  const ranks = await q.getRankMap(pool, { teamNumbers: ['1A', '2B'], matchType: 'VEXIQ', seasonId: 196 });
  assert.deepEqual([...ranks.entries()].sort(), [['1A', { rank: 5, grade: null }], ['2B', { rank: 1, grade: null }]]);

  const event = await q.getEventSkills(pool, { teamNumbers: ['1A', '2B', '3C'], matchType: 'VEXIQ', seasonId: 196 });
  assert.deepEqual(event.map(r => r.teamnumber), ['2B', '1A']);

  assert.equal(await q.latestMatchTypeOf(pool, '3C'), 'VEXIQ');
  assert.equal(await q.latestMatchTypeOf(pool, 'nope'), null);

  await insertNew('U1', 'VEXIQ', 0, 1, 10);
  const seasons = await q.listSeasonsWithData(pool, 'VEXIQ');
  assert.deepEqual(seasons.map(s => [s.seasonId, s.teams]), [[203, 2], [196, 2]]);
  assert.ok(seasons[0].lastUpdated instanceof Date);
});

test('queries: world ranks are per grade, so teams are listed grade by grade', { skip }, async () => {
  await newSchema();
  await insertNew('E1', 'VEXIQ', 203, 1, 200, 'Elem One', 'Elementary School');
  await insertNew('E2', 'VEXIQ', 203, 2, 190, 'Elem Two', 'Elementary School');
  await insertNew('M1', 'VEXIQ', 203, 1, 250, 'Mid One', 'Middle School');
  await insertNew('M2', 'VEXIQ', 203, 2, 240, 'Mid Two', 'Middle School');
  await insertNew('X1', 'VEXIQ', 196, 1, 100, 'Old Only', 'Middle School');      // unranked in 203

  const teams = await mod.queries.searchTeams(pool, { q: '', matchType: 'VEXIQ', seasonId: 203 });
  assert.deepEqual(teams.map(t => [t.teamNumber, t.grade, t.rank]), [
    ['M1', 'Middle School', 1],
    ['M2', 'Middle School', 2],
    ['E1', 'Elementary School', 1],
    ['E2', 'Elementary School', 2],
    ['X1', null, null],
  ]);
});

test('search: the closest matches of each grade, with how many matched in all', { skip }, async () => {
  await newSchema();
  const HS = 'High School', MS = 'Middle School';
  // 30 better ranked teams contain "7", then the ones that start with it, then the exact one
  for (let i = 1; i <= 30; i++) await insertNew(`${100 + i}7A`, 'VRC', 204, i, 200, `Team ${i}`, HS);
  await insertNew('7X', 'VRC', 204, 31, 90, 'Starts', HS);
  await insertNew('7', 'VRC', 204, 32, 80, 'Exact', HS);
  await insertNew('500Z', 'VRC', 204, 33, 70, '7', HS);                 // named exactly "7"
  await insertNew('17M', 'VRC', 204, 1, 100, 'Middle', MS);
  await insertNew('7OLD', 'VRC', 197, 5, 100, 'Old Only', HS);          // no rank this season
  await insertNew('88B', 'VRC', 204, 34, 60, 'No match', HS);
  const search = async (q, perGrade) => {
    const { teams, counts } = await mod.queries.searchTopTeams(pool, { q, matchType: 'VRC', seasonId: 204, perGrade });
    return { numbers: teams.map(t => t.teamNumber), teams, counts };
  };

  const top = await search('7', 4);
  // Kept: exact number, exact name, starts with, best ranked of the rest; listed by rank as before
  assert.deepEqual(top.numbers, ['1017A', '7X', '7', '500Z', '17M', '7OLD']);
  assert.deepEqual(top.counts, { [HS]: 33, [MS]: 1, other: 1 });

  // Under the cap: the same teams, fields and order as the full search
  for (const q of ['7', '17', 'team 2', 'EXACT', 'zzz', '']) {
    const all = await mod.queries.searchTeams(pool, { q, matchType: 'VRC', seasonId: 204 });
    const capped = await search(q);
    assert.deepEqual(capped.teams, all, `q=${q}`);
    assert.equal(Object.values(capped.counts).reduce((a, b) => a + b, 0), all.length);
  }
});

test('rankings: one grade, filtered, sorted and paged, with positions that search does not change', { skip }, async () => {
  await newSchema();
  const insert = (num, rank, driver, autonomous, country, region, { grade = 'High School', season = 204, name = `Team ${num}` } = {}) => pool.query(
    `INSERT INTO skills_standings (teamNumber, teamName, matchType, seasonId, grade, rank, score, driverSkills, autonomousSkills, countryRegion, eventRegion)
     VALUES ($1, $2, 'VRC', $3, $4, $5, $6, $7, $8, $9, $10)`,
    [num, name, season, grade, rank, driver + autonomous, driver, autonomous, country, region]);
  await insert('1A', 1, 100, 90, 'China', 'China - East');
  await insert('2B', 2, 110, 70, 'Canada', 'Ontario');
  await insert('3C', 3, 100, 60, 'United States', 'Ohio', { name: '100%_Bots' });
  await insert('4D', 4, 50, 80, 'Canada', 'Quebec');
  await insert('5E', null, 0, 0, 'Canada', 'Ontario');                                  // unranked
  await insert('6F', 1, 90, 90, 'Canada', 'Ontario', { grade: 'Middle School' });       // other grade
  await insert('1A', 9, 10, 10, 'China', 'China - East', { season: 197 });              // other season

  const base = { matchType: 'VRC', seasonId: 204, grade: 'High School' };
  const get = async (options = {}) => {
    const { teams, total } = await mod.queries.getRankings(pool, { ...base, ...options });
    return { teams: teams.map(t => [t.teamNumber, t.position, t.rank]), total };
  };

  assert.deepEqual(await get(), { teams: [['1A', 1, 1], ['2B', 2, 2], ['3C', 3, 3], ['4D', 4, 4]], total: 4 });
  // A country list has its own positions; the world rank stays
  assert.deepEqual(await get({ country: 'Canada' }), { teams: [['2B', 1, 2], ['4D', 2, 4]], total: 2 });
  assert.deepEqual(await get({ country: 'Canada', region: 'Quebec' }), { teams: [['4D', 1, 4]], total: 1 });
  // Ties share a position, better world rank first
  assert.deepEqual((await get({ sort: 'driver' })).teams, [['2B', 1, 2], ['1A', 2, 1], ['3C', 2, 3], ['4D', 4, 4]]);
  assert.deepEqual((await get({ sort: 'autonomous' })).teams.map(t => t[0]), ['1A', '4D', '2B', '3C']);
  // Search keeps positions, ignores case, and reads % and _ literally
  assert.deepEqual(await get({ q: '4d' }), { teams: [['4D', 4, 4]], total: 1 });
  assert.deepEqual((await get({ q: '%_' })).teams, [['3C', 3, 3]]);
  // Pages; past the end is empty but the total is still right
  assert.deepEqual(await get({ page: 2, pageSize: 3 }), { teams: [['4D', 4, 4]], total: 4 });
  assert.deepEqual(await get({ page: 9 }), { teams: [], total: 4 });

  const places = await mod.queries.getRankingPlaces(pool, base);
  assert.equal(places.teams, 4);
  assert.ok(places.lastUpdated instanceof Date);
  assert.deepEqual(places.countries, [
    { name: 'Canada', teams: 2, regions: [{ name: 'Ontario', teams: 1 }, { name: 'Quebec', teams: 1 }] },
    { name: 'China', teams: 1, regions: [{ name: 'China - East', teams: 1 }] },
    { name: 'United States', teams: 1, regions: [{ name: 'Ohio', teams: 1 }] },
  ]);
});
