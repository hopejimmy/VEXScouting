// src/api/services/mirror.js
//
// Reads from the event mirror that eventSync.js fills (performance phase 2,
// step 2). reData asks here first and falls back to the VEX API (through the
// cached client) whenever this returns null.
//
// A team's events and awards are only answered for a season whose mirror is
// complete, so a page never shows half a list while the sync is catching up:
//   teams   every event of the season has its teams synced (or is final)
//   awards  every event that has started has its awards synced (or is final)
// Events that keep failing (MAX_ERRORS times) do not hold a season back.
//
// EVENT_SYNC_READS=off turns all of this off (reads go to the API as before).

// An event failing this many times in a row is left out of the completeness check.
const MAX_ERRORS = 5;
// How long a season's completeness is reused before it is checked again.
const COVERAGE_TTL_MS = 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * How old an event's synced team list may be before the API is asked instead:
 * about twice the interval eventSync refreshes it at (RULES there), so a
 * stalled sync never leaves a page with an old list. Phases as in
 * reData.eventPhase (live from a day before the start until 3 days after the
 * end). A finished event's copy is only used when it is settled (see
 * eventTeams), so here it gets 0: ask the API.
 */
export function teamsMaxAgeMs({ start_at: startAt, end_at: endAt }, t) {
  if (!startAt) return 14 * DAY_MS;                                // no dates yet: synced weekly
  const start = new Date(startAt).getTime();
  const end = endAt ? new Date(endAt).getTime() : start;
  if (t > end + 3 * DAY_MS) return 0;                              // finished, not settled
  if (t >= start - DAY_MS) return end - start > 3 * DAY_MS ? 2 * DAY_MS : 2 * HOUR_MS;  // live (leagues: daily sync)
  if (start - t <= 7 * DAY_MS) return 2 * HOUR_MS;                 // starts within 7 days: hourly sync
  if (start - t <= 30 * DAY_MS) return 2 * DAY_MS;                 // within 30 days: daily
  return 14 * DAY_MS;                                              // later: weekly
}

const SLIM_AWARD = (r) => ({
  id: r.award_id, title: r.title, qualifications: r.qualifications || [], order: r.award_order,
  event: { id: r.event_id, name: r.event_name },
});

export function createMirror({ pool, enabled = () => process.env.EVENT_SYNC_READS !== 'off', now = Date.now }) {
  let coverage = new Map();   // seasonId -> { teams, awards }
  let coverageAt = 0;
  let loading = null;

  async function loadCoverage() {
    const { rows } = await pool.query(`
      SELECT s.season_id,
        NOT EXISTS (SELECT 1 FROM re_events e
                     WHERE e.season_id = s.season_id AND e.final_at IS NULL
                       AND e.teams_synced_at IS NULL AND e.error_count < $1) AS teams,
        NOT EXISTS (SELECT 1 FROM re_events e
                     WHERE e.season_id = s.season_id AND e.final_at IS NULL AND e.start_at <= now()
                       AND e.awards_synced_at IS NULL AND e.error_count < $1) AS awards
        FROM re_sync_seasons s
       WHERE s.list_synced_at IS NOT NULL`, [MAX_ERRORS]);
    coverage = new Map(rows.map(r => [r.season_id, { teams: r.teams, awards: r.awards }]));
    coverageAt = now();
  }

  /** { teams, awards } completeness of a season's mirror, or null if not mirrored. */
  async function seasonCoverage(seasonId) {
    if (now() - coverageAt > COVERAGE_TTL_MS) {
      loading ??= loadCoverage().finally(() => { loading = null; });
      await loading;
    }
    return coverage.get(Number(seasonId)) || null;
  }

  /** RobotEvents team { id, number } for a team number, or null if not in the mirror. */
  async function teamByNumber(teamNumber, matchType) {
    if (!enabled()) return null;
    const { rows } = await pool.query(
      `SELECT team_id, team_number FROM re_event_teams WHERE team_number = $1 AND program = $2 LIMIT 1`,
      [String(teamNumber).toUpperCase(), matchType]);
    return rows[0] ? { id: rows[0].team_id, number: rows[0].team_number } : null;
  }

  /** Events of a team in a season (slim, by start), or null if the season is not complete. */
  async function teamEvents(teamId, seasonId) {
    if (!enabled() || !(await seasonCoverage(seasonId))?.teams) return null;
    const { rows } = await pool.query(`
      SELECT e.body FROM re_event_teams t JOIN re_events e ON e.id = t.event_id
       WHERE t.team_id = $1 AND e.season_id = $2
       ORDER BY e.start_at, e.id`, [teamId, seasonId]);
    return rows.map(r => r.body);
  }

  /** Awards of a team in a season (slim, like reData.teamSeasonAwards), or null if not complete. */
  async function teamSeasonAwards(teamId, seasonId) {
    if (!enabled() || !(await seasonCoverage(seasonId))?.awards) return null;
    const { rows } = await pool.query(`
      SELECT a.award_id, a.title, a.qualifications, a.award_order, e.id AS event_id, e.body->>'name' AS event_name
        FROM re_event_awards a JOIN re_events e ON e.id = a.event_id
       WHERE a.team_id = $1 AND e.season_id = $2
       ORDER BY e.start_at, a.award_order, a.award_id`, [teamId, seasonId]);
    return rows.map(SLIM_AWARD);
  }

  /** An event's slim details, or null if it is not in the mirror. */
  async function event(eventId) {
    if (!enabled()) return null;
    const id = Number(eventId);
    if (!Number.isInteger(id)) return null;
    const { rows } = await pool.query('SELECT body FROM re_events WHERE id = $1', [id]);
    return rows[0]?.body ?? null;
  }

  /**
   * Teams of an event ({ id, number, team_name, organization, grade }, like
   * reData.eventTeams) and when they were synced, or null (ask the API) if the
   * teams were never synced or the copy may be out of date.
   *
   * A copy is settled (good at any age) when the event's final sync stored it
   * (final_at with no error; a 404 also sets final_at, but with last_error and
   * without storing anything), or when it was synced after the event's last
   * day: teams don't change after that. Otherwise it must be younger than
   * teamsMaxAgeMs.
   */
  async function eventTeams(eventId) {
    if (!enabled()) return null;
    const id = Number(eventId);
    if (!Number.isInteger(id)) return null;
    const { rows } = await pool.query(
      'SELECT start_at, end_at, teams_synced_at, final_at, last_error FROM re_events WHERE id = $1', [id]);
    const e = rows[0];
    if (!e?.teams_synced_at) return null;
    const syncedAt = new Date(e.teams_synced_at);
    const lastDay = e.end_at ?? e.start_at;   // midnight starting the event's last day
    const settled = (e.final_at && !e.last_error)
      || (lastDay && syncedAt.getTime() >= new Date(lastDay).getTime() + DAY_MS);
    if (!settled && now() - syncedAt.getTime() > teamsMaxAgeMs(e, now())) return null;
    const { rows: teams } = await pool.query(`
      SELECT team_id, team_number, team_name, organization, grade FROM re_event_teams
       WHERE event_id = $1 ORDER BY team_id`, [id]);
    return {
      teams: teams.map(r => ({ id: r.team_id, number: r.team_number, team_name: r.team_name, organization: r.organization, grade: r.grade })),
      syncedAt: syncedAt.toISOString(),
    };
  }

  return { seasonCoverage, teamByNumber, teamEvents, teamSeasonAwards, event, eventTeams };
}
