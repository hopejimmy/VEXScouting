import { re } from './reClient.js';
import { isPractice, isScoredMatch, uniqueMatches } from './reData.js';
import { create, all } from 'mathjs';
import { applyShrinkage, computeStrength, tierOf } from './perfScore.js';
import { strengthDataChanged } from './strengthCache.js';
import { ROBOTEVENTS_API_BASE as ROBOTEVENTS_BASE_URL } from '../config/robotevents.js';

const math = create(all);

// VEX API calls go through the shared quota queue at background priority, so
// an analysis run never takes the quota that page views need.
const fetch = (url, init) => re.fetch(url, init, { priority: 'background' });

/**
 * Helper to delay execution
 */
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Fetches all items from a paginated RobotEvents endpoint
 * Includes Retry with Exponential Backoff for 429s
 */
async function fetchAllPages(endpoint, token) {
    let allItems = [];
    let currentPage = 1;
    let lastPage = 1;
    let consecutiveErrors = 0;

    do {
        const separator = endpoint.includes('?') ? '&' : '?';
        const url = `${endpoint}${separator}page=${currentPage}&per_page=250`;

        try {
            // Add a polite delay between pages
            await delay(1000);

            const response = await fetch(url, {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Accept': 'application/json'
                }
            });

            if (response.status === 429) {
                consecutiveErrors++;
                if (consecutiveErrors > 5) throw new Error("Rate limit exceeded too many times");

                const waitTime = 2000 * Math.pow(2, consecutiveErrors); // 4s, 8s, 16s...
                console.warn(`⚠️ Rate limit hit. Waiting ${waitTime / 1000}s...`);
                await delay(waitTime);
                continue; // Retry same page
            }

            if (!response.ok) {
                if (response.status >= 500) {
                    // Retry on server errors
                    console.warn(`Server error ${response.status}. Retrying...`);
                    await delay(1000);
                    consecutiveErrors++;
                    if (consecutiveErrors > 3) throw new Error(`Server Error: ${response.status}`);
                    continue;
                }

                const errorText = await response.text();
                throw new Error(`RobotEvents API Error: ${response.status} ${response.statusText}`);
            }

            consecutiveErrors = 0; // Reset on success
            const data = await response.json();
            allItems = allItems.concat(data.data);
            lastPage = data.meta.last_page;
            currentPage++;

        } catch (e) {
            console.error(`Fetch error at page ${currentPage}:`, e);
            throw e;
        }
    } while (currentPage <= lastPage);

    return allItems;
}

/**
 * Calculates OPR, DPR, and CCWM for an event
 */
function calculateEventStats(matches, teams) {
    // 1. Map teams to indices
    const teamToIndex = new Map();
    const indexToTeam = new Map();
    teams.forEach((team, index) => {
        teamToIndex.set(team, index);
        indexToTeam.set(index, team);
    });

    const numTeams = teams.length;
    if (numTeams === 0) return {};

    // 2. Initialize Matrices
    // A: Team Participation Matrix (Rows = Teams, Cols = Teams) - Symmetric
    // B_scores: Sum of Scores (Rows = Teams, Cols = 1)
    // B_opp_scores: Sum of Opponent Scores (Rows = Teams, Cols = 1)
    // B_margins: Sum of Winning Margins (Rows = Teams, Cols = 1)

    // We strictly use mathjs 'matrix' or 'dense' arrays
    const A = math.zeros(numTeams, numTeams).toArray();
    const B_opr = math.zeros(numTeams, 1).toArray();
    const B_dpr = math.zeros(numTeams, 1).toArray();
    const B_ccwm = math.zeros(numTeams, 1).toArray();

    // 3. Process Matches
    matches.forEach(match => {
        if (!isScoredMatch(match)) return;   // `scored` can stay false, also when one side has 0

        // Helper to get alliance safely
        const redAlliance = match.alliances.find(a => a.color === 'red');
        const blueAlliance = match.alliances.find(a => a.color === 'blue');

        if (!redAlliance || !blueAlliance) return;

        // Correctly map from 'teams' array to names
        const redTeams = (redAlliance.teams || []).map(t => t.team.name);
        const blueTeams = (blueAlliance.teams || []).map(t => t.team.name);
        const redScore = redAlliance.score;
        const blueScore = blueAlliance.score;

        // Update Matrix A (Participation)
        // For standard 2v2 VRC:
        // A[i][j] increments if Team i and Team j played TOGETHER
        // Does NOT involve opponents.

        [
            { teams: redTeams, score: redScore, oppScore: blueScore },
            { teams: blueTeams, score: blueScore, oppScore: redScore }
        ].forEach(allianceData => {
            const { teams: allianceTeams, score, oppScore } = allianceData;
            const margin = score - oppScore;

            for (let i = 0; i < allianceTeams.length; i++) {
                const teamI = allianceTeams[i];
                if (!teamToIndex.has(teamI)) continue; // Should not happen if teams list is complete
                const idxI = teamToIndex.get(teamI);

                // Update B vectors
                B_opr[idxI][0] += score;
                B_dpr[idxI][0] += oppScore;
                B_ccwm[idxI][0] += margin;

                for (let j = 0; j < allianceTeams.length; j++) {
                    const teamJ = allianceTeams[j];
                    if (!teamToIndex.has(teamJ)) continue;
                    const idxJ = teamToIndex.get(teamJ);

                    A[idxI][idxJ] += 1;
                }
            }
        });
    });

    // 4. Solve Ax = B
    // Using LU decomposition for stability
    // mathjs does not reject a singular A (matches that cannot tell some teams
    // apart, e.g. two teams only ever partnered with each other): it returns
    // an arbitrary solution. Such an event gives no ratings.
    const { U } = math.lup(A);
    for (let i = 0; i < numTeams; i++) {
        if (Math.abs(U[i][i]) < 1e-9) return {};
    }

    let oprResult, dprResult, ccwmResult;
    try {
        oprResult = math.lusolve(A, B_opr);
        dprResult = math.lusolve(A, B_dpr);
        ccwmResult = math.lusolve(A, B_ccwm);
    } catch (error) {
        // console.error("Matrix solve failed (likely singular matrix due to disconnected graph):", error);
        // Fallback: Return zeros or handle partially? 
        // For now return empty, meaning we can't calc useful stats for this event subset
        return {};
    }

    // 5. Format Results
    const stats = {};
    for (let i = 0; i < numTeams; i++) {
        const teamNum = indexToTeam.get(i);
        stats[teamNum] = {
            opr: Number(oprResult[i][0].toFixed(2)),
            dpr: Number(dprResult[i][0].toFixed(2)),
            ccwm: Number(ccwmResult[i][0].toFixed(2))
        };
    }

    return stats;
}

/**
 * Main function to process an event
 */
export async function processEvent(pool, event, apiKey, logFn = console.log) {
    if (!apiKey) throw new Error("API Key required");

    const { id, sku } = event;

    // 1. Fetch Event Info/Matches from RobotEvents
    logFn(`Fetching detailed info for event ${sku} (ID: ${id})...`);

    // Fetch event details to get divisions
    let eventDetails = event;
    if (!event.divisions) {
        const res = await fetch(`${ROBOTEVENTS_BASE_URL}/events/${id}`, {
            headers: { 'Authorization': `Bearer ${apiKey}` }
        });
        eventDetails = await res.json();
    }

    const divisions = eventDetails.divisions || [];
    let matches = [];

    logFn(`Event ${sku} has ${divisions.length} divisions.`);

    for (const div of divisions) {
        logFn(`Fetching matches for Division ${div.name} (ID: ${div.id})...`);
        const divMatches = await fetchAllPages(`${ROBOTEVENTS_BASE_URL}/events/${id}/divisions/${div.id}/matches`, apiKey);
        matches = matches.concat(uniqueMatches(divMatches));   // one copy per match if pages overlapped
    }

    const saved = await saveEventStats(pool, {
        sku,
        seasonId: eventDetails.season?.id ?? event.season?.id ?? null,
        start: eventDetails.start ?? event.start ?? null,
    }, matches);
    logFn(saved
        ? `Successfully processed event ${sku}: Stats saved for ${saved} teams.`
        : `No usable scored matches for ${sku}`);
}

/** Matches that have been played (the API sometimes leaves scored false). */
function scoredOnly(matches) {
    return matches.filter(m => isScoredMatch(m) && m.alliances?.length === 2);
}

// Version of the rating calculation. Ratings of finished events stored with an
// older one are redone at the next start (backfillEventStats).
// 2: matches with a side at 0 count in OPR/DPR/CCWM too (they were left out
//    when RobotEvents left them `scored: false`).
// 3: practice matches no longer count.
export const STATS_VERSION = 3;

/**
 * An event with scored practice matches has no ratings without them. Ratings
 * an earlier version stored were made with practice matches: drop them. Ones of
 * this version stay (e.g. a late team's first match can leave the ratings
 * unsolvable for a while).
 */
async function dropPracticeRatings(pool, sku) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [old] } = await client.query(`
            UPDATE events SET stats_version = $2, last_updated = CURRENT_TIMESTAMP
            WHERE sku = $1 AND COALESCE(stats_version, 1) < $2 RETURNING seasonid`, [sku, STATS_VERSION]);
        const dropped = old ? (await client.query('DELETE FROM team_event_stats WHERE sku = $1', [sku])).rowCount : 0;
        await client.query('COMMIT');
        if (dropped && old.seasonid !== null) strengthDataChanged(old.seasonid);
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}

/**
 * Compute a VRC event's per-team OPR/DPR/CCWM and win/loss/tie from its
 * matches (all divisions) and store them in team_event_stats, with the event
 * (and its season) in events. Practice matches are left out: only teams that
 * played another scored match get a row.
 * Saves nothing when no match was scored or the ratings cannot be solved
 * (too few matches to tell teams apart), so a half-known event never stores
 * zeros. Returns the number of teams stored. Announces the change to the
 * strength cache, unless everything a strength score uses was stored already.
 */
export async function saveEventStats(pool, { sku, seasonId = null, start = null }, matches) {
    const scored = scoredOnly(matches).filter(m =>
        m.alliances.every(a => (a.teams || []).every(t => t.team?.name)));
    const scoredMatches = scored.filter(m => !isPractice(m));
    const noRatings = async () => {
        if (scoredMatches.length < scored.length) await dropPracticeRatings(pool, sku);
        return 0;
    };
    if (scoredMatches.length === 0) return noRatings();

    // 1. Teams that played
    const teamSet = new Set();
    scoredMatches.forEach(m => m.alliances.forEach(a => (a.teams || []).forEach(t => teamSet.add(t.team.name))));
    const teamList = Array.from(teamSet);

    // 2. Advanced stats (OPR/DPR/CCWM)
    const computedStats = calculateEventStats(scoredMatches, teamList);
    if (Object.keys(computedStats).length === 0) return noRatings();

    // 3. Basic stats (win/loss/tie)
    const basicStats = {};
    teamList.forEach(t => basicStats[t] = { wins: 0, losses: 0, ties: 0 });
    scoredMatches.forEach(m => {
        const red = m.alliances.find(a => a.color === 'red');
        const blue = m.alliances.find(a => a.color === 'blue');
        if (!red || !blue) return;
        const redResult = red.score > blue.score ? 'win' : blue.score > red.score ? 'loss' : 'tie';
        const blueResult = redResult === 'win' ? 'loss' : redResult === 'loss' ? 'win' : 'tie';
        const count = (teams, result) => (teams || []).forEach(t => {
            const b = basicStats[t.team.name];
            if (result === 'win') b.wins++;
            else if (result === 'loss') b.losses++;
            else b.ties++;
        });
        count(red.teams, redResult);
        count(blue.teams, blueResult);
    });

    // 4. Save: the event's rows are replaced, so teams from an earlier, partial
    // save (or zero rows the old ingest wrote for unplayed teams) do not stay.
    const rows = teamList.map(team => {
        const comp = computedStats[team] || { opr: 0, dpr: 0, ccwm: 0 };
        const basic = basicStats[team];
        const totalMatches = basic.wins + basic.losses + basic.ties;
        return { team, comp, basic, winRate: totalMatches > 0 ? (basic.wins / totalMatches) : 0 };
    });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [oldEvent] } = await client.query('SELECT seasonid FROM events WHERE sku = $1', [sku]);
        const { rows: oldRows } = await client.query(
            'DELETE FROM team_event_stats WHERE sku = $1 RETURNING team_number, opr, ccwm, win_rate', [sku]);
        // Record the event with its season: performance scores only count
        // the events of the season asked for.
        await client.query(`
            INSERT INTO events (sku, seasonid, start_date, processed, last_updated, stats_version)
            VALUES ($1, $2, $3, true, CURRENT_TIMESTAMP, $4)
            ON CONFLICT (sku) DO UPDATE SET processed = true, last_updated = CURRENT_TIMESTAMP,
                stats_version = EXCLUDED.stats_version,
                seasonid = COALESCE(EXCLUDED.seasonid, events.seasonid),
                start_date = COALESCE(EXCLUDED.start_date, events.start_date)
        `, [sku, seasonId, start, STATS_VERSION]);

        for (const { team, comp, basic, winRate } of rows) {
            await client.query(`
                INSERT INTO team_event_stats
                (team_number, sku, opr, dpr, ccwm, win_rate, wins, losses, ties)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                ON CONFLICT (team_number, sku) DO UPDATE SET
                opr = EXCLUDED.opr, dpr = EXCLUDED.dpr, ccwm = EXCLUDED.ccwm,
                win_rate = EXCLUDED.win_rate, wins = EXCLUDED.wins,
                losses = EXCLUDED.losses, ties = EXCLUDED.ties
            `, [team, sku, comp.opr, comp.dpr, comp.ccwm, winRate, basic.wins, basic.losses, basic.ties]);
        }
        await client.query('COMMIT');

        const oldSeason = oldEvent?.seasonid ?? null;
        const season = seasonId ?? oldSeason;
        const oldByTeam = new Map(oldRows.map(r => [r.team_number, r]));
        const sameRatings = oldRows.length === rows.length && rows.every(({ team, comp, winRate }) => {
            const old = oldByTeam.get(team);
            return old && old.opr === comp.opr && old.ccwm === comp.ccwm && old.win_rate === winRate;
        });
        if (!sameRatings || season !== oldSeason) {
            if (season !== null) strengthDataChanged(season);
            if (oldSeason !== null && oldSeason !== season) strengthDataChanged(oldSeason);
        }
        return teamList.length;
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}

/**
 * Ensures a team's events are analyzed and cached
 */
export async function ensureTeamAnalysis(pool, teamNumber, apiKey, seasonId, logFn = console.log, force = false) {
    if (!apiKey) throw new Error("API Key required");

    // 1. Get Team ID 
    const teams = await fetchAllPages(`${ROBOTEVENTS_BASE_URL}/teams?number=${teamNumber}`, apiKey);
    if (teams.length === 0) {
        logFn(`Team ${teamNumber} not found.`);
        return;
    }
    const teamId = teams[0].id;

    // 2. Get Team's Events for the Season
    const events = await fetchAllPages(`${ROBOTEVENTS_BASE_URL}/teams/${teamId}/events?season[]=${seasonId}`, apiKey);

    // 3. Filter for Past events
    const now = new Date();
    const pastEvents = events.filter(e => new Date(e.end) < now);

    // 4. Check which are missing in DB
    if (pastEvents.length === 0) return;

    let missingEvents = pastEvents;
    let cachedSkus = new Set();

    // Only filter if NOT forcing
    if (!force) {
        const skuList = pastEvents.map(e => e.sku);
        const placeholders = skuList.map((_, i) => `$${i + 1}`).join(',');
        const cachedResult = await pool.query(
            `SELECT sku FROM events WHERE sku IN (${placeholders}) AND processed = true`,
            skuList
        );
        cachedSkus = new Set(cachedResult.rows.map(r => r.sku));
        missingEvents = pastEvents.filter(e => !cachedSkus.has(e.sku));

        logFn(`Team ${teamNumber}: Found ${pastEvents.length} events, ${cachedSkus.size} cached. Processing ${missingEvents.length} new.`);
    } else {
        logFn(`Team ${teamNumber}: Force Refresh active. Processing all ${pastEvents.length} events.`);
    }

    logFn(`Team ${teamNumber}: Found ${pastEvents.length} past events, ${cachedSkus.size} cached. Processing ${missingEvents.length} new events.`);

    for (const event of missingEvents) {
        try {
            await processEvent(pool, event, apiKey, logFn);
        } catch (error) {
            logFn(`Failed to process event ${event.sku}: ${error.message}`);
            // Continue to next event even if one fails
        }
    }
}

/**
 * Get Composite Strength Score for a list of teams
 */
export async function getTeamPerformance(pool, teamNumbers, seasonId) {
    // 1. Get Avg OPR and Win Rate from DB
    const placeholders = teamNumbers.map((_, i) => `$${i + 1}`).join(',');

    const MAX_OPR = 30; // Approximation
    const MAX_SKILLS = 400; // Approximation

    const query = `
        SELECT 
            t.team_number,
            AVG(t.opr) as avg_opr,
            AVG(t.win_rate) as avg_win_rate,
            MAX(s.score) as max_skills
        FROM team_event_stats t
        JOIN events e ON e.sku = t.sku AND e.seasonid = $${teamNumbers.length + 1}
        LEFT JOIN skills_standings s ON t.team_number = s.teamNumber
             AND s.seasonId = $${teamNumbers.length + 1}
        WHERE t.team_number IN (${placeholders})
        GROUP BY t.team_number
    `;

    const result = await pool.query(query, [...teamNumbers, seasonId]);

    return result.rows.map(row => {
        const opr = parseFloat(row.avg_opr) || 0;
        const skills = parseInt(row.max_skills) || 0;
        const winRate = parseFloat(row.avg_win_rate) || 0;

        // Formula: 40% OPR + 60% Win Rate (User requested adjustment)
        let normOpr = (opr / MAX_OPR) * 40;
        // let normSkills = (skills / MAX_SKILLS) * 30; // Removed
        let normWinRate = winRate * 60;

        // Clamp values
        if (normOpr > 40) normOpr = 40;
        // if (normSkills > 30) normSkills = 30;

        const strength = Math.round(normOpr + normWinRate);

        // Tier
        let tier = 'Developing';
        if (strength >= 90) tier = 'Elite';
        else if (strength >= 75) tier = 'High';
        else if (strength >= 60) tier = 'Mid-High';
        else if (strength >= 40) tier = 'Mid';

        return {
            teamNumber: row.team_number,
            opr: opr.toFixed(2),
            winRate: (winRate * 100).toFixed(1) + '%',
            skills: skills,
            strength: strength,
            tier: tier
        };
    });
}

/**
 * v2 performance query for VRC teams.
 *
 * Computes a 50% CCWM + 25% Skills + 25% Win Rate weighted score with
 * Bayesian shrinkage (k=5) on the noisy averages. Per-season
 * normalization uses the 99th percentile so a single outlier doesn't
 * compress the scale.
 *
 * Season scoping: only events of `seasonId` count (events.seasonid, set when
 * an event is processed and backfilled by backfillEventSeasons). Season IDs
 * belong to one program, so this also keeps the score to VRC events, whatever
 * their SKU looks like (RE-V5RC-26-…, VE-V5-26-…). An SKU's year is not its
 * season: RE-V5RC-26-1135 was created in 2026 for the 2025-26 season.
 *
 * Returns the same shape as getTeamPerformance plus `ccwm` and `n`.
 *
 * The whole season is aggregated whatever teams are asked for; with
 * `teamNumbers` null every team of the season is returned. Requests read that
 * through the cache (strengthCache.js) instead of calling this.
 */
const SHRINKAGE_K = 5;

export async function getTeamPerformanceV2(pool, teamNumbers, seasonId) {
  if (teamNumbers?.length === 0) return [];

  const query = `
    WITH season_events AS (
      SELECT sku FROM events WHERE seasonid = $2
    ),
    per_team_avg AS (
      SELECT t.team_number,
             COUNT(*) AS n,
             AVG(t.ccwm) AS avg_ccwm,
             AVG(t.win_rate) AS avg_win_rate,
             AVG(t.opr) AS avg_opr
      FROM team_event_stats t
      JOIN season_events se ON t.sku = se.sku
      GROUP BY t.team_number
    ),
    season_pop AS (
      SELECT
        AVG(avg_ccwm)     AS pop_ccwm,
        AVG(avg_win_rate) AS pop_win_rate,
        percentile_cont(0.99) WITHIN GROUP (ORDER BY avg_ccwm) AS max_ccwm
      FROM per_team_avg
    ),
    skills_pop AS (
      SELECT percentile_cont(0.99) WITHIN GROUP (ORDER BY score) AS max_skills_cap
      FROM skills_standings
      WHERE matchtype = $1 AND seasonid = $2
    )
    SELECT
      pta.team_number,
      pta.n,
      pta.avg_ccwm,
      pta.avg_win_rate,
      pta.avg_opr,
      (SELECT MAX(score) FROM skills_standings s
        WHERE s.teamnumber = pta.team_number AND s.matchtype = $1 AND s.seasonid = $2) AS max_skills,
      sp.pop_ccwm, sp.pop_win_rate, sp.max_ccwm,
      skp.max_skills_cap
    FROM per_team_avg pta
    CROSS JOIN season_pop sp
    CROSS JOIN skills_pop skp
    WHERE $3::text[] IS NULL OR pta.team_number = ANY($3);
  `;

  const result = await pool.query(query, ['VRC', seasonId, teamNumbers]);

  return result.rows.map(row => {
    const n = parseInt(row.n) || 0;
    const avgCcwm = parseFloat(row.avg_ccwm) || 0;
    const avgWinRate = parseFloat(row.avg_win_rate) || 0;
    const maxSkills = parseInt(row.max_skills) || 0;
    const avgOpr = parseFloat(row.avg_opr) || 0;
    const popCcwm = parseFloat(row.pop_ccwm) || 0;
    const popWinRate = parseFloat(row.pop_win_rate) || 0;
    const maxCcwm = parseFloat(row.max_ccwm) || 1;        // avoid /0
    const maxSkillsCap = parseFloat(row.max_skills_cap) || 1;

    const ccwmShrunk = applyShrinkage({
      n, observed: avgCcwm, populationMean: popCcwm, k: SHRINKAGE_K,
    });
    const winRateShrunk = applyShrinkage({
      n, observed: avgWinRate, populationMean: popWinRate, k: SHRINKAGE_K,
    });

    const strength = computeStrength({
      ccwmShrunk, maxCcwm,
      maxSkills, maxSkillsCap,
      winRateShrunk,
    });

    return {
      teamNumber: row.team_number,
      opr: avgOpr.toFixed(2),
      ccwm: avgCcwm.toFixed(2),
      winRate: (avgWinRate * 100).toFixed(1) + '%',
      skills: maxSkills,
      strength,
      tier: tierOf(strength),
      n,
    };
  });
}

/**
 * Fill in the season of processed events stored before events.seasonid was
 * kept: from the event mirror (re_events) where it has the event, else from
 * the VEX API (`lookup(skus)` -> slim events, e.g. reData.eventsBySku), in
 * batches. Events the API no longer knows stay without a season and so count
 * for none. Only touches events still without a season, so it is safe to run
 * on every start.
 */
export async function backfillEventSeasons(pool, lookup, { batch = 50, logFn = console.log } = {}) {
  const fromMirror = await pool.query(`
    UPDATE events e SET seasonid = r.season_id, start_date = COALESCE(e.start_date, r.start_at)
    FROM re_events r
    WHERE e.seasonid IS NULL AND r.body->>'sku' = e.sku`);
  const { rows } = await pool.query('SELECT sku FROM events WHERE seasonid IS NULL ORDER BY sku');
  let fromApi = 0;
  for (let i = 0; i < rows.length; i += batch) {
    const skus = rows.slice(i, i + batch).map(r => r.sku);
    for (const ev of await lookup(skus)) {
      if (!ev?.season?.id || !skus.includes(ev.sku)) continue;
      const res = await pool.query(
        `UPDATE events SET seasonid = $2, start_date = COALESCE(start_date, $3)
         WHERE sku = $1 AND seasonid IS NULL`,
        [ev.sku, ev.season.id, ev.start ?? null]);
      fromApi += res.rowCount;
    }
  }
  const result = { fromMirror: fromMirror.rowCount, fromApi, unknown: rows.length - fromApi };
  if (fromMirror.rowCount || fromApi) strengthDataChanged();
  if (fromMirror.rowCount || rows.length) logFn(`[event-seasons] backfill ${JSON.stringify(result)}`);
  return result;
}

/**
 * Team ratings for finished mirrored VRC events whose results the event sync
 * fetched before it computed them (services/eventSync.js onResults), latest
 * first. Live events are left to onResults, which sees them within 15 min.
 * `divisionMatches(eventId, divisionId)` reads the matches the sync stored
 * (reData.divisionMatches: from the cache, so no API calls for finished
 * events). Also redoes events whose stored ratings are older than their last
 * results (e.g. the hook failed at the final sync, leaving mid-event ratings)
 * and those calculated with an older STATS_VERSION.
 * Events that went 404 are left out: their matches were never kept for good.
 * Events up to date are skipped, so it is safe on every start.
 */
export async function backfillEventStats(pool, divisionMatches, { logFn = console.log } = {}) {
  const { rows } = await pool.query(`
    SELECT r.body FROM re_events r
    WHERE r.program = 'VRC' AND r.results_synced_at IS NOT NULL AND r.final_at IS NOT NULL
      AND COALESCE(r.last_error, '') NOT LIKE '404:%'
      AND NOT EXISTS (SELECT 1 FROM events e WHERE e.sku = r.body->>'sku' AND e.processed
                        AND e.last_updated >= r.results_synced_at
                        AND COALESCE(e.stats_version, 1) >= $1)
    ORDER BY r.start_at DESC`, [STATS_VERSION]);
  const result = { events: rows.length, saved: 0, noStats: 0, failed: 0 };
  for (const { body: ev } of rows) {
    try {
      let matches = [];
      for (const d of ev.divisions || []) matches = matches.concat(await divisionMatches(ev.id, d.id));
      const teams = await saveEventStats(pool, { sku: ev.sku, seasonId: ev.season?.id ?? null, start: ev.start ?? null }, matches);
      if (teams) result.saved++; else result.noStats++;
    } catch (err) {
      result.failed++;
      logFn(`[event-stats] event ${ev.id}: ${err.message}`);
    }
  }
  if (rows.length) logFn(`[event-stats] backfill ${JSON.stringify(result)}`);
  return result;
}
