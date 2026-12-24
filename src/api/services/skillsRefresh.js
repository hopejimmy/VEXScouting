// src/api/services/skillsRefresh.js
//
// Skills standings sync, one season at a time.
//
// skills_standings holds one row per (teamNumber, matchType, seasonId). A season
// sync fetches the season's world skills standings for each grade list of the
// program, upserts them with their grade (world ranks are per grade: each list
// has its own #1), and then deletes rows of that season that were not on any
// list (teams that dropped off). The daily refresh is a season sync of each
// program's current season (plus, for two weeks after a season switch, the
// previous season); the admin page can sync any season.
//
// Only one job (daily refresh or season sync) runs at a time. The backend runs
// a single replica, so an in-memory lock is enough.
import fetch from 'node-fetch';
import { refreshSeasonId } from './seasonResolver.js';
import { strengthDataChanged } from './strengthCache.js';
import { ROBOTEVENTS_ORIGIN } from '../config/robotevents.js';

// Programs whose standings we sync. The grade lists of each program together
// make up its world skills ranking. `grades` are the VEX site's grade_level
// values, in the order the VEX site lists them.
export const SKILLS_PROGRAMS = {
  VRC:   { programId: 1,  label: 'VRC',    grades: ['High School', 'Middle School'] },
  VEXIQ: { programId: 41, label: 'VEX IQ', grades: ['Middle School', 'Elementary'] },
};

/** Grade stored with a row, named as the VEX API names a team's grade. */
export const gradeName = (gradeLevel) => (gradeLevel === 'Elementary' ? 'Elementary School' : gradeLevel);

const HISTORY_SIZE = 10;
let nextJobId = 1;

// Current job (with live step progress) and the last finished jobs.
export const jobState = {
  current: null,
  history: [],
};

// Test hooks: shorten the waits between requests.
export const timing = { betweenListsMs: 1500, retryMs: 5000 };

/**
 * Start a job unless one is already running.
 * Returns { job, done } where done resolves when the job finishes, or null if
 * another job is running. `work(job)` fills job.steps and returns a result
 * object; a result with `failed: true` marks the job as failed.
 */
export function startJob(spec, work) {
  if (jobState.current) return null;

  const job = {
    id: nextJobId++,
    ...spec,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    steps: [],
    result: null,
    error: null,
  };
  jobState.current = job;

  const done = (async () => {
    try {
      job.result = await work(job);
      job.status = job.result?.failed ? 'failed' : 'done';
    } catch (err) {
      console.error(`[skills-sync] Job ${job.id} (${job.type}) crashed:`, err);
      job.status = 'failed';
      job.error = err.message;
    } finally {
      job.finishedAt = new Date().toISOString();
      job.durationSec = Number(((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000).toFixed(1));
      jobState.history.unshift(job);
      jobState.history.length = Math.min(jobState.history.length, HISTORY_SIZE);
      jobState.current = null;
    }
    return job;
  })();

  return { job, done };
}

/** Start a sync of one season. Returns null if a job is running. */
export function startSeasonSync(pool, { matchType, seasonId }) {
  return startJob(
    { type: 'season', matchType, seasonId },
    job => syncSeason(pool, { matchType, seasonId }, job.steps)
  );
}

/** Start the daily refresh (current season of each program). Returns null if a job is running. */
export function startDailyRefresh(pool) {
  return startJob({ type: 'daily' }, job => runDailyRefresh(pool, job.steps));
}

/**
 * Re-sync every VRC/VEX IQ season that has rows without a grade (stored before
 * grades were kept), so their world ranks can be shown per grade. Does nothing
 * when there are none. Returns null if a job is running.
 */
export async function startGradeBackfill(pool) {
  const { rows } = await pool.query(`
    SELECT DISTINCT matchType, seasonId FROM skills_standings
     WHERE grade IS NULL AND seasonId > 0 AND matchType = ANY($1)
     ORDER BY seasonId DESC, matchType`, [Object.keys(SKILLS_PROGRAMS)]);
  const seasons = rows.map(r => ({ matchType: r.matchtype, seasonId: r.seasonid }));
  if (!seasons.length) return { job: null, done: Promise.resolve(null), seasons };
  const started = startJob({ type: 'grade-backfill', seasons }, async job => {
    const programs = [];
    for (const s of seasons) programs.push(await syncSeason(pool, s, job.steps));
    return { failed: programs.some(p => p.failed), programs };
  });
  return started && { ...started, seasons };
}

// After a program switches season, its previous season still gets results for
// a while: whatever came in after its last sync before the switch, and scores
// entered or corrected late. The daily refresh keeps syncing the previous
// season for this many days after the switch.
export const PREVIOUS_SEASON_DAYS = 14;

/**
 * The season a program switched away from, if the switch (season_config's
 * updated_at) was less than PREVIOUS_SEASON_DAYS ago: the latest earlier
 * season we hold standings for. Otherwise null.
 */
async function previousSeasonToFinish(pool, matchType, seasonId) {
  const { rows } = await pool.query(`
    SELECT (SELECT MAX(s.seasonId) FROM skills_standings s
             WHERE s.matchType = $1 AND s.seasonId > 0 AND s.seasonId < $2) AS previous
      FROM season_config c
     WHERE c.program = $1 AND c.season_id = $2
       AND c.updated_at > LOCALTIMESTAMP - make_interval(days => $3)`,
    [matchType, seasonId, PREVIOUS_SEASON_DAYS]);
  return rows[0]?.previous ?? null;
}

/**
 * Daily refresh: resolve each program's current season from the VEX API (this
 * is how a new season is picked up) and sync it. In the first
 * PREVIOUS_SEASON_DAYS after a season switch, also sync the previous season.
 */
export async function runDailyRefresh(pool, steps = []) {
  const start = Date.now();
  console.log(`[skills-sync] Daily refresh started at ${new Date().toISOString()}`);

  const programs = [];
  let failed = false;
  for (const [matchType, program] of Object.entries(SKILLS_PROGRAMS)) {
    const seasonId = await refreshSeasonId(pool, program.programId);
    if (!seasonId) {
      console.error(`[skills-sync] ${matchType}: SKIPPED — no current season ID available`);
      steps.push({ label: `${program.label}: current season`, status: 'failed', records: 0, error: 'no current season ID' });
      programs.push({ matchType, seasonId: null, failed: true });
      failed = true;
      continue;
    }
    const result = await syncSeason(pool, { matchType, seasonId }, steps);
    programs.push(result);
    if (result.failed) failed = true;

    const previous = await previousSeasonToFinish(pool, matchType, seasonId);
    if (previous) {
      console.log(`[skills-sync] ${matchType}: season switched to ${seasonId} recently, also syncing season ${previous}`);
      const previousResult = await syncSeason(pool, { matchType, seasonId: previous }, steps);
      programs.push(previousResult);
      if (previousResult.failed) failed = true;
    }
  }

  const duration = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[skills-sync] Daily refresh finished in ${duration}s${failed ? ' with failures' : ''}`);
  return { failed, programs };
}

/**
 * Sync one season of one program: fetch each grade list, upsert it, then
 * prune the season's rows that were on no list.
 *
 * Pruning only happens when every grade list was fetched and stored and none
 * came back empty, so a failed or suspiciously empty response never deletes
 * good data.
 *
 * `steps` (optional) receives live progress entries: { label, status, records }.
 */
export async function syncSeason(pool, { matchType, seasonId }, steps = []) {
  const program = SKILLS_PROGRAMS[matchType];
  if (!program) throw new Error(`Unknown program ${matchType}`);
  seasonId = Number(seasonId);
  if (!Number.isInteger(seasonId) || seasonId <= 0) throw new Error(`Invalid season ID ${seasonId}`);

  const tag = `${matchType} season ${seasonId}`;
  console.log(`[skills-sync] ${tag}: sync started`);

  // DB clock, so it compares cleanly with lastUpdated = CURRENT_TIMESTAMP.
  const { rows: [{ now: syncStartedAt }] } = await pool.query('SELECT now() AS now');

  const gradeSteps = program.grades.map(grade => {
    const step = { label: `${program.label} ${seasonId} · ${grade}`, status: 'pending', records: 0 };
    steps.push(step);
    return step;
  });
  const pruneStep = { label: `${program.label} ${seasonId} · remove teams no longer listed`, status: 'pending', records: 0 };
  steps.push(pruneStep);

  let records = 0;
  let allStored = true;
  let anyEmpty = false;

  for (let i = 0; i < program.grades.length; i++) {
    const grade = program.grades[i];
    const step = gradeSteps[i];
    step.status = 'running';

    const data = await fetchWithRetry(seasonId, grade, `${tag} ${grade}`);
    if (!data) {
      step.status = 'failed';
      step.error = 'fetch failed';
      allStored = false;
    } else {
      try {
        await upsertStandings(pool, data, { matchType, seasonId, grade: gradeName(grade) });
        if (matchType === 'VRC') strengthDataChanged(seasonId);   // strength counts skills
        step.status = 'done';
        step.records = data.length;
        records += data.length;
        if (data.length === 0) anyEmpty = true;
        console.log(`[skills-sync] ${tag} ${grade}: ${data.length} records stored`);
      } catch (err) {
        console.error(`[skills-sync] ${tag} ${grade}: DB error — ${err.message}`);
        step.status = 'failed';
        step.error = 'database error';
        allStored = false;
      }
    }

    if (i < program.grades.length - 1) await sleep(timing.betweenListsMs);
  }

  let pruned = 0;
  if (!allStored) {
    pruneStep.status = 'skipped';
    pruneStep.error = 'a grade list failed';
  } else if (anyEmpty) {
    pruneStep.status = 'skipped';
    pruneStep.error = 'a grade list was empty';
  } else {
    pruneStep.status = 'running';
    const result = await pool.query(
      `DELETE FROM skills_standings
        WHERE matchType = $1 AND seasonId = $2
          AND (lastUpdated IS NULL OR lastUpdated < $3)`,
      [matchType, seasonId, syncStartedAt]
    );
    pruned = result.rowCount;
    if (pruned && matchType === 'VRC') strengthDataChanged(seasonId);
    pruneStep.status = 'done';
    pruneStep.records = pruned;
    console.log(`[skills-sync] ${tag}: removed ${pruned} teams no longer on the standings`);
  }

  return { matchType, seasonId, records, pruned, failed: !allStored };
}

/**
 * Upsert one grade list in a single transaction. A transaction needs one
 * dedicated client: BEGIN and COMMIT sent through pool.query() can land on
 * different connections.
 */
async function upsertStandings(pool, data, { matchType, seasonId, grade }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const record of data) {
      await client.query(`
        INSERT INTO skills_standings (
          teamNumber, teamName, organization, eventRegion, countryRegion,
          rank, score, autonomousSkills, driverSkills,
          highestAutonomousSkills, highestDriverSkills, matchType, seasonId, grade, lastUpdated
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CURRENT_TIMESTAMP)
        ON CONFLICT (teamNumber, matchType, seasonId) DO UPDATE SET
          teamName = EXCLUDED.teamName,
          organization = EXCLUDED.organization,
          eventRegion = EXCLUDED.eventRegion,
          countryRegion = EXCLUDED.countryRegion,
          rank = EXCLUDED.rank,
          score = EXCLUDED.score,
          autonomousSkills = EXCLUDED.autonomousSkills,
          driverSkills = EXCLUDED.driverSkills,
          highestAutonomousSkills = EXCLUDED.highestAutonomousSkills,
          highestDriverSkills = EXCLUDED.highestDriverSkills,
          grade = EXCLUDED.grade,
          lastUpdated = CURRENT_TIMESTAMP
      `, [
        record.team.team,
        record.team.teamName,
        record.team.organization,
        record.team.eventRegion || '',
        record.team.country || '',
        record.rank,
        record.scores.score,
        record.scores.programming,
        record.scores.driver,
        record.scores.maxProgramming,
        record.scores.maxDriver,
        matchType,
        seasonId,
        grade,
      ]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function fetchWithRetry(seasonId, gradeLevel, tag) {
  const data = await fetchSkillsData(seasonId, gradeLevel);
  if (data) return data;
  console.warn(`[skills-sync] ${tag}: fetch failed, retrying in ${timing.retryMs / 1000}s`);
  await sleep(timing.retryMs);
  const retry = await fetchSkillsData(seasonId, gradeLevel);
  if (!retry) console.error(`[skills-sync] ${tag}: fetch failed after retry`);
  return retry;
}

/**
 * Fetch skills standings from the VEX events site's internal API.
 * Undocumented; does not require authentication.
 */
async function fetchSkillsData(seasonId, gradeLevel) {
  try {
    const url = `${ROBOTEVENTS_ORIGIN}/api/seasons/${seasonId}/skills?post_season=0&grade_level=${encodeURIComponent(gradeLevel)}`;
    const response = await fetch(url, {
      headers: {
        'Accept': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      }
    });

    if (!response.ok) {
      console.error(`[skills-sync] API returned ${response.status} for season ${seasonId}, grade ${gradeLevel}`);
      return null;
    }

    const data = await response.json();
    if (!Array.isArray(data)) {
      console.error(`[skills-sync] Unexpected response format for season ${seasonId}, grade ${gradeLevel}`);
      return null;
    }
    return data;
  } catch (err) {
    console.error(`[skills-sync] Fetch error for season ${seasonId}, grade ${gradeLevel}:`, err.message);
    return null;
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
