// src/api/services/eventSync.js
//
// Background sync of VEX events into Postgres (performance phase 2, see
// docs/PERF_PHASE2_BACKGROUND_SYNC.md).
//
// Every event of the current VRC and VEX IQ seasons is mirrored: its details,
// teams, division rankings and matches, and awards. Details, rankings and
// matches go into the API cache (re_cache) under the keys the pages read.
// Teams and awards also go into tables (re_event_teams, re_event_awards), so a
// team's events and awards can later be found without asking the API per team.
//
// A tick runs every minute. It refreshes the season event lists that are due,
// then syncs the most urgent due events until it has made `budget` background
// API calls. What is due depends on the event's phase (as in reData.eventPhase):
//   finished  one final sync (teams, results, awards, and the event's skills
//             when `finalSkills` is given), then never again --
//             except results still missing then (no scored match): fetched
//             again weekly until a month after the event, as some events
//             upload their results days late
//   live      results every 15 min, awards every 30 min, teams every hour;
//             leagues (live for months) every 2 h, 6 h and daily
//   upcoming  teams hourly if it starts within 7 days, daily within 30 days,
//             weekly after that
// Current seasons' event lists are refreshed hourly. An earlier season added
// from the admin page is listed once; its events are all finished, so each
// gets its final sync and nothing more.
//
// After an event's results are synced, `onResults(ev, program, matches)` gets
// all its matches (every division), e.g. to compute team ratings from them.
// A failure there is logged and does not fail the sync.
//
// A live event's division that the live results (live.js) asked RobotEvents
// about in the last few minutes is not fetched again: `liveMatches(eventId,
// divisionId)` gives its matches (or null), which count as the results sync of
// that division (scored count, onResults). The live path already stored those
// matches for the pages, and refreshes rankings itself when qualification
// results change, so the division's rankings aren't fetched either.
//
// All calls go through the shared client at background priority, so pages
// are always served first. The backend runs one replica, so in-memory state
// (the running flag) is enough.
import { reData as defaultData, isScoredMatch, EVENT_SHAPE, RESULTS_SHAPE } from './reData.js';
import { re as defaultClient } from './reClient.js';

export const SYNC_PROGRAMS = ['VRC', 'VEXIQ'];

// Refresh rules (Postgres intervals). finalAfter and liveBefore match reData.eventPhase.
export const RULES = {
  finalAfter: '3 days',
  liveBefore: '1 day',
  liveResults: '15 minutes',
  liveAwards: '30 minutes',
  liveTeams: '1 hour',
  // Leagues run for months with sessions on a few days, so a live event
  // longer than longEvent is refreshed far less often.
  longEvent: '3 days',
  longResults: '2 hours',
  longAwards: '6 hours',
  longTeams: '1 day',
  soonTeams: '1 hour',     // starts within 7 days
  monthTeams: '1 day',     // starts within 30 days
  laterTeams: '7 days',
  currentList: '1 hour',
  listRetry: '1 hour',     // an earlier season whose list failed is tried again after this
  currentListRetry: '10 minutes',   // the current season's list, after a failure
  // A finished event without a scored match is asked again this often,
  // until this long after its end.
  lateResults: '7 days',
  lateUntil: '31 days',
};

const countScored = (matches) => matches.filter(isScoredMatch).length;

const MAX_RETRY_MS = 6 * 60 * 60 * 1000;
const AWARDS_LOCK = 7270001;   // advisory lock class for one event's awards write
const FIRST_RETRY_MS = 5 * 60 * 1000;

// Due work, most urgent first: live events (stalest results first), events
// starting within 7 days, finished events (latest first), later events, and
// last the weekly re-check of finished events still without results ("late").
// scored_matches is NULL for events whose results were synced before it was
// kept; those are re-checked once too.
const DUE_EVENTS_SQL = `
  WITH e AS (
    SELECT id, program, body, start_at, teams_synced_at, results_synced_at, awards_synced_at,
           CASE WHEN now() > COALESCE(end_at, start_at) + $1::interval THEN 'finished'
                WHEN now() >= start_at - $2::interval THEN 'live'
                ELSE 'upcoming' END AS phase,
           COALESCE(end_at, start_at) - start_at > $13::interval AS long,
           final_at IS NOT NULL AS late
      FROM re_events
     WHERE (final_at IS NULL
            OR (COALESCE(scored_matches, 0) = 0 AND results_synced_at < now() - $14::interval
                AND COALESCE(end_at, start_at) > now() - $15::interval
                AND COALESCE(last_error, '') NOT LIKE '404:%'))
       AND (retry_after IS NULL OR retry_after <= now())
  ), d AS (
    SELECT e.*,
      CASE WHEN late THEN false ELSE CASE phase
        WHEN 'finished' THEN true
        WHEN 'live' THEN teams_synced_at IS NULL
          OR teams_synced_at < now() - CASE WHEN long THEN $12::interval ELSE $5::interval END
        ELSE teams_synced_at IS NULL OR teams_synced_at < now() -
          CASE WHEN start_at < now() + interval '7 days' THEN $6::interval
               WHEN start_at < now() + interval '30 days' THEN $7::interval
               ELSE $8::interval END
      END END AS teams_due,
      phase = 'finished' OR (phase = 'live' AND (results_synced_at IS NULL
        OR results_synced_at < now() - CASE WHEN long THEN $10::interval ELSE $3::interval END)) AS results_due,
      NOT late AND (phase = 'finished' OR (phase = 'live' AND (awards_synced_at IS NULL
        OR awards_synced_at < now() - CASE WHEN long THEN $11::interval ELSE $4::interval END))) AS awards_due
    FROM e
  )
  SELECT id, program, body, phase, teams_due, results_due, awards_due FROM d
   WHERE teams_due OR results_due OR awards_due
   ORDER BY CASE WHEN late THEN 5
                 WHEN phase = 'live' THEN 1
                 WHEN phase = 'upcoming' AND start_at < now() + interval '7 days' THEN 2
                 WHEN phase = 'finished' THEN 3 ELSE 4 END,
            CASE WHEN phase = 'live' THEN results_synced_at END ASC NULLS FIRST,
            CASE WHEN phase = 'finished' THEN start_at END DESC,
            start_at ASC
   LIMIT $9`;

/**
 * @param pool            pg Pool
 * @param client          shared VEX API client (for the background call count)
 * @param data            reData (its refresh* functions do the fetching)
 * @param currentSeasons  async () => ({ VRC: seasonId|null, VEXIQ: seasonId|null })
 * @param budget          background API calls per tick
 */
export function createEventSync({ pool, client = defaultClient, data = defaultData, currentSeasons, budget = 60, tickMs = 60 * 1000, onResults = null, liveMatches = null, finalSkills = null }) {
  const state = { enabled: false, running: false, lastTick: null, ticks: 0 };
  let timer = null;

  async function ensureSchema() {
    await pool.query(`CREATE TABLE IF NOT EXISTS re_sync_seasons (
      program TEXT NOT NULL,
      season_id INTEGER NOT NULL,
      added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      list_synced_at TIMESTAMPTZ,
      list_error TEXT,
      PRIMARY KEY (program, season_id))`);
    // EVENT_SHAPE the season's events were stored with (older → listed again)
    await pool.query('ALTER TABLE re_sync_seasons ADD COLUMN IF NOT EXISTS list_shape INTEGER');
    await pool.query('ALTER TABLE re_sync_seasons ADD COLUMN IF NOT EXISTS list_failed_at TIMESTAMPTZ');
    await pool.query(`CREATE TABLE IF NOT EXISTS re_events (
      id INTEGER PRIMARY KEY,
      season_id INTEGER NOT NULL,
      program TEXT NOT NULL,
      start_at TIMESTAMPTZ,
      end_at TIMESTAMPTZ,
      body JSONB NOT NULL,
      listed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      teams_synced_at TIMESTAMPTZ,
      results_synced_at TIMESTAMPTZ,
      awards_synced_at TIMESTAMPTZ,
      final_at TIMESTAMPTZ,
      last_viewed_at TIMESTAMPTZ,
      error_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      retry_after TIMESTAMPTZ)`);
    await pool.query('CREATE INDEX IF NOT EXISTS re_events_season ON re_events (season_id)');
    // Scored matches found at the last results sync (late results re-check)
    await pool.query('ALTER TABLE re_events ADD COLUMN IF NOT EXISTS scored_matches INTEGER');
    // RESULTS_SHAPE the event's results were stored with. From 2026-12-16 until
    // version 2, only the latest session of a league was kept: leagues whose
    // final sync ran then are synced once more (live ones are within 2 h anyway).
    await pool.query('ALTER TABLE re_events ADD COLUMN IF NOT EXISTS results_shape INTEGER');
    const { rowCount } = await pool.query(`
      UPDATE re_events SET final_at = NULL, retry_after = NULL
       WHERE final_at IS NOT NULL AND results_synced_at >= '2026-12-16T00:00:00Z'
         AND COALESCE(results_shape, 1) < 2 AND COALESCE(scored_matches, 0) > 0
         AND (COALESCE(end_at, start_at) - start_at > $1::interval OR lower(body->>'event_type') = 'league')
         AND COALESCE(last_error, '') NOT LIKE '404:%'`, [RULES.longEvent]);
    if (rowCount) console.log(`[event-sync] ${rowCount} finished leagues to fetch again (all sessions)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS re_event_teams (
      event_id INTEGER NOT NULL,
      team_id INTEGER NOT NULL,
      team_number TEXT NOT NULL,
      program TEXT NOT NULL,
      team_name TEXT,
      organization TEXT,
      grade TEXT,
      PRIMARY KEY (event_id, team_id))`);
    await pool.query('CREATE INDEX IF NOT EXISTS re_event_teams_number ON re_event_teams (team_number)');
    await pool.query('CREATE INDEX IF NOT EXISTS re_event_teams_team ON re_event_teams (team_id)');
    await pool.query(`CREATE TABLE IF NOT EXISTS re_event_awards (
      event_id INTEGER NOT NULL,
      award_id INTEGER NOT NULL,
      team_id INTEGER NOT NULL,
      team_number TEXT NOT NULL,
      title TEXT,
      award_order INTEGER,
      qualifications JSONB,
      PRIMARY KEY (event_id, award_id, team_id))`);
    await pool.query('CREATE INDEX IF NOT EXISTS re_event_awards_team ON re_event_awards (team_id)');
  }

  /** Track a season (the admin page adds earlier seasons this way). */
  async function addSeason(program, seasonId) {
    if (!SYNC_PROGRAMS.includes(program)) throw new Error(`program must be one of ${SYNC_PROGRAMS.join(', ')}`);
    const id = Number(seasonId);
    if (!Number.isInteger(id) || id <= 0) throw new Error(`Invalid season ID ${seasonId}`);
    await pool.query(
      `INSERT INTO re_sync_seasons (program, season_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [program, id]);
  }

  async function syncSeasonList(program, seasonId) {
    try {
      const events = await data.refreshSeasonEvents(seasonId);
      await pool.query(`
        INSERT INTO re_events (id, season_id, program, start_at, end_at, body, listed_at)
        SELECT (x->>'id')::int, $2, $3, (x->>'start')::timestamptz, (x->>'end')::timestamptz, x, now()
          FROM jsonb_array_elements($1::jsonb) x
        ON CONFLICT (id) DO UPDATE SET
          season_id = EXCLUDED.season_id, program = EXCLUDED.program, start_at = EXCLUDED.start_at,
          end_at = EXCLUDED.end_at, body = EXCLUDED.body, listed_at = EXCLUDED.listed_at`,
        [JSON.stringify(events), seasonId, program]);
      await pool.query(
        `UPDATE re_sync_seasons SET list_synced_at = now(), list_error = NULL, list_failed_at = NULL, list_shape = $3
          WHERE program = $1 AND season_id = $2`,
        [program, seasonId, EVENT_SHAPE]);
      return events.length;
    } catch (err) {
      await pool.query(
        `UPDATE re_sync_seasons SET list_error = $3, list_failed_at = now() WHERE program = $1 AND season_id = $2`,
        [program, seasonId, err.message.slice(0, 500)]);
      throw err;
    }
  }

  async function storeTeams(eventId, program, teams) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM re_event_teams WHERE event_id = $1', [eventId]);
      await c.query(`
        INSERT INTO re_event_teams (event_id, team_id, team_number, program, team_name, organization, grade)
        SELECT $1, (t->>'id')::int, upper(t->>'number'), $2, t->>'team_name', t->>'organization', t->>'grade'
          FROM jsonb_array_elements($3::jsonb) t
         WHERE t->>'id' IS NOT NULL AND t->>'number' IS NOT NULL
        ON CONFLICT DO NOTHING`,
        [eventId, program, JSON.stringify(teams)]);
      await c.query('UPDATE re_events SET teams_synced_at = now() WHERE id = $1', [eventId]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
  }

  async function storeAwards(eventId, awards) {
    const rows = [];
    for (const a of awards) {
      for (const w of a.teamWinners || []) {
        if (w.team?.id && w.team?.name) {
          rows.push({ award_id: a.id, team_id: w.team.id, team_number: String(w.team.name).toUpperCase(),
            title: a.title, award_order: a.order, qualifications: a.qualifications || [] });
        }
      }
    }
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      // The sync and a refresh on view (eventExtras.js) may write the same event at once
      await c.query('SELECT pg_advisory_xact_lock($1, $2)', [AWARDS_LOCK, eventId]);
      await c.query('DELETE FROM re_event_awards WHERE event_id = $1', [eventId]);
      await c.query(`
        INSERT INTO re_event_awards (event_id, award_id, team_id, team_number, title, award_order, qualifications)
        SELECT $1, (r->>'award_id')::int, (r->>'team_id')::int, r->>'team_number', r->>'title',
               (r->>'award_order')::int, r->'qualifications'
          FROM jsonb_array_elements($2::jsonb) r
        ON CONFLICT DO NOTHING`,
        [eventId, JSON.stringify(rows)]);
      await c.query('UPDATE re_events SET awards_synced_at = now() WHERE id = $1', [eventId]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
  }

  /** Sync the due parts of one event (a row of DUE_EVENTS_SQL). */
  async function syncEvent(row, summary = null) {
    const ev = row.body;
    try {
      // The final sync keeps the event's skills for good (not on the weekly
      // late-results re-checks); first, so a quota stop here costs nothing else
      if (row.phase === 'finished' && row.awards_due && finalSkills) {
        try {
          await finalSkills(ev);
        } catch (err) {
          if (err.status === 503 || err.status === 429) throw err;
          console.warn(`[event-sync] event ${ev.id}: skills not stored: ${err.message}`);
        }
      }
      if (row.teams_due) await storeTeams(ev.id, row.program, await data.refreshEventTeams(ev));
      if (row.results_due) {
        let matches = [];
        for (const d of ev.divisions || []) {
          // The final sync of a finished event always fetches (its results are kept for good)
          let recent = null;
          try {
            recent = row.phase === 'live' && liveMatches ? liveMatches(ev.id, d.id) : null;
          } catch (err) {
            console.warn(`[event-sync] event ${ev.id} division ${d.id}: live copy unreadable, fetching: ${err.message}`);
          }
          if (recent && summary) summary.liveReused++;
          matches = matches.concat(recent ?? (await data.refreshDivisionResults(ev, d.id)).matches);
        }
        await pool.query('UPDATE re_events SET results_synced_at = now(), scored_matches = $2, results_shape = $3 WHERE id = $1',
          [ev.id, countScored(matches), RESULTS_SHAPE]);
        if (onResults) {
          try {
            await onResults(ev, row.program, matches);
          } catch (err) {
            console.warn(`[event-sync] event ${ev.id}: results hook failed: ${err.message}`);
          }
        }
      }
      if (row.awards_due) await storeAwards(ev.id, await data.refreshEventAwards(ev));
      await pool.query(
        `UPDATE re_events SET error_count = 0, last_error = NULL, retry_after = NULL,
                final_at = CASE WHEN $2 THEN now() ELSE final_at END
          WHERE id = $1`, [ev.id, row.phase === 'finished']);
      return 'ok';
    } catch (err) {
      if (err.status === 404) {
        // Gone from the API (deleted or never published): stop asking.
        await pool.query(`UPDATE re_events SET final_at = now(), last_error = $2 WHERE id = $1`,
          [ev.id, `404: ${err.message}`.slice(0, 500)]);
        return 'gone';
      }
      if (err.status === 503 || err.status === 429) throw err;   // quota trouble: stop the tick
      const { rows: [r] } = await pool.query(
        `UPDATE re_events SET error_count = error_count + 1, last_error = $2 WHERE id = $1 RETURNING error_count`,
        [ev.id, err.message.slice(0, 500)]);
      const delay = Math.min(FIRST_RETRY_MS * 2 ** (r.error_count - 1), MAX_RETRY_MS);
      await pool.query(`UPDATE re_events SET retry_after = now() + make_interval(secs => $2) WHERE id = $1`,
        [ev.id, delay / 1000]);
      console.warn(`[event-sync] event ${ev.id} failed (${r.error_count}x, retry in ${delay / 60000} min): ${err.message}`);
      return 'error';
    }
  }

  /**
   * One round: due season lists, then due events, until `budget` background
   * calls have been made. Returns a summary (also kept as state.lastTick).
   */
  async function tick() {
    if (state.running) return null;
    state.running = true;
    const startCalls = client.stats().backgroundCalls;
    const used = () => client.stats().backgroundCalls - startCalls;
    const summary = { startedAt: new Date().toISOString(), finishedAt: null, calls: 0,
      lists: 0, listErrors: 0, events: 0, errors: 0, liveReused: 0, stoppedBy: 'done', error: null };
    try {
      const current = await currentSeasons();
      for (const program of SYNC_PROGRAMS) {
        if (current[program]) await addSeason(program, current[program]);
      }

      // A season whose list failed waits listRetry; a failure doesn't stop the round
      const { rows: lists } = await pool.query(`
        SELECT program, season_id FROM re_sync_seasons
         WHERE (list_synced_at IS NULL
                OR list_shape IS DISTINCT FROM $3
                OR (season_id = ANY($1::int[]) AND list_synced_at < now() - $2::interval))
           AND (list_failed_at IS NULL OR list_failed_at < now()
                - CASE WHEN season_id = ANY($1::int[]) THEN $5::interval ELSE $4::interval END)
         ORDER BY season_id DESC`,
        [SYNC_PROGRAMS.map(p => current[p]).filter(Boolean), RULES.currentList, EVENT_SHAPE, RULES.listRetry,
          RULES.currentListRetry]);
      for (const l of lists) {
        if (used() >= budget) { summary.stoppedBy = 'budget'; break; }
        try {
          await syncSeasonList(l.program, l.season_id);
          summary.lists++;
        } catch (err) {
          summary.listErrors++;   // apart from errors (events): the admin page shows the season's list error
          console.warn(`[event-sync] ${l.program} season ${l.season_id} list failed: ${err.message}`);
        }
      }

      const syncedThisRound = new Set();
      while (summary.stoppedBy === 'done' && used() < budget) {
        const { rows } = await pool.query(DUE_EVENTS_SQL, [
          RULES.finalAfter, RULES.liveBefore, RULES.liveResults, RULES.liveAwards,
          RULES.liveTeams, RULES.soonTeams, RULES.monthTeams, RULES.laterTeams, 50,
          RULES.longResults, RULES.longAwards, RULES.longTeams, RULES.longEvent,
          RULES.lateResults, RULES.lateUntil]);
        // An event is synced at most once a round: one still due right after
        // its sync would otherwise be picked again until the budget is gone.
        const fresh = rows.filter(r => !syncedThisRound.has(r.id));
        if (!fresh.length) break;
        for (const row of fresh) {
          if (used() >= budget) { summary.stoppedBy = 'budget'; break; }
          syncedThisRound.add(row.id);
          const result = await syncEvent(row, summary);
          summary.events++;
          if (result === 'error') summary.errors++;
        }
        // A batch that was all errors is not retried this tick (they back off).
        if (summary.errors && summary.errors >= summary.events) break;
      }
    } catch (err) {
      summary.stoppedBy = 'error';
      summary.error = err.message;
      console.warn(`[event-sync] tick stopped: ${err.message}`);
    } finally {
      summary.calls = used();
      summary.finishedAt = new Date().toISOString();
      state.lastTick = summary;
      state.ticks++;
      state.running = false;
    }
    return summary;
  }

  function start({ firstDelayMs = 30 * 1000 } = {}) {
    if (timer) return;
    state.enabled = true;
    const run = () => tick().catch(err => console.error('[event-sync] tick crashed:', err));
    timer = setTimeout(function loop() {
      run().finally(() => { if (state.enabled) timer = setTimeout(loop, tickMs); });
    }, firstDelayMs);
  }

  function stop() {
    state.enabled = false;
    clearTimeout(timer);
    timer = null;
  }

  /** Progress per tracked season, row counts and the last tick, for the admin page. */
  async function status() {
    const { rows: seasons } = await pool.query(`
      SELECT s.program, s.season_id, s.list_synced_at, s.list_error,
             COUNT(e.id)::int AS events,
             COUNT(e.teams_synced_at)::int AS teams_synced,
             COUNT(e.final_at)::int AS final,
             COUNT(*) FILTER (WHERE e.error_count > 0)::int AS failing,
             MAX(GREATEST(e.teams_synced_at, e.results_synced_at, e.awards_synced_at)) AS last_synced_at
        FROM re_sync_seasons s
        LEFT JOIN re_events e ON e.season_id = s.season_id AND e.program = s.program
       GROUP BY 1, 2, 3, 4
       ORDER BY s.season_id DESC, s.program`);
    const { rows: [counts] } = await pool.query(`
      SELECT (SELECT COUNT(*) FROM re_event_teams)::int AS team_rows,
             (SELECT COUNT(*) FROM re_event_awards)::int AS award_rows`);
    return {
      enabled: state.enabled, running: state.running, budgetPerTick: budget, tickSeconds: tickMs / 1000,
      lastTick: state.lastTick, ticks: state.ticks,
      seasons: seasons.map(s => ({
        program: s.program, seasonId: s.season_id, listSyncedAt: s.list_synced_at, listError: s.list_error,
        events: s.events, teamsSynced: s.teams_synced, final: s.final, failing: s.failing, lastSyncedAt: s.last_synced_at,
      })),
      teamRows: counts.team_rows, awardRows: counts.award_rows,
    };
  }

  return { ensureSchema, addSeason, syncSeasonList, tick, start, stop, status, state, storeAwards };
}
