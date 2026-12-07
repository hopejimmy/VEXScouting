# Season-Scoped Skills Standings — Design

**Date:** 2026-12-07
**Status:** Approved 2026-12-07; implemented (see "Implementation notes" at the end)
**Scope:** VRC and VEXIQ. VEXU rows are kept but not exposed in the new pickers.

## Problem

`skills_standings` holds one row per `(teamNumber, matchType)` with no season.
Every page that shows a skills rank or score reads that single row, whatever
season the user is looking at:

- The team page's season dropdown changes the event list, but the header
  `Rank #` badge and the Skills Performance cards stay on the same row. Picking
  2025-26 shows 2026-27 skills above 2025-26 events.
- Event pages (rankings table, match cards) use the same row, so a past event
  shows its teams' *current* skills.
- Before PR #75, teams not on the current list kept last season's numbers with
  no label. PR #75 clears those, which removes the wrong numbers but also leaves
  no way to see any past season's skills.
- The compare page renders the `Team` snapshot saved in `localStorage` when the
  team was added and never refetches. The favorites page refetches but falls
  back to the snapshot when the API returns nothing.

## Goals

- Store skills standings per season and keep past seasons.
- Every place that shows a skills rank or score uses an explicit season, and
  the UI says which season it is.
- Users pick **program + season** on the home, favorites and compare pages.
  Default program: **VEX IQ**. Default season: the program's current season.
- The team page's existing season dropdown drives skills as well as events.
- Event pages use the season the event belongs to.
- An admin page can load or re-sync any season, and run the daily refresh, with
  progress shown. Used right after launch to load 2025-26.

## Non-goals

- VEXU in the pickers (4 legacy uploaded rows, never refreshed).
- Teams that have never appeared on any skills list still 404 on the team page
  (same as today).
- Post-season (World Championship) standings. All seasons use `post_season=0`,
  the official world skills ranking, as the daily refresh does today.
- Persisting job history across restarts. Per-season row counts and
  `lastUpdated` in the table are the durable record.

## Data model

```sql
skills_standings (
  teamNumber TEXT NOT NULL,
  matchType  TEXT NOT NULL,
  seasonId   INTEGER NOT NULL,          -- VEX season id, e.g. VRC 204, VEXIQ 203
  ... existing columns unchanged ...,
  PRIMARY KEY (teamNumber, matchType, seasonId)
)
CREATE INDEX idx_skills_season_rank ON skills_standings (matchType, seasonId, rank);
```

Team identity (name, organization, region) is read from the team's most recent
season row (`ORDER BY seasonId DESC`).

### Migration (runs at startup, idempotent)

Runs in `initializeDatabase()` in one transaction, only when the primary key
does not yet include `seasonid`:

1. `ADD COLUMN IF NOT EXISTS seasonId INTEGER`.
2. For VRC and VEXIQ, set `seasonId` = current season from `season_config` on
   rows that were part of the latest refresh: `rank IS NOT NULL` and
   `lastUpdated >= MAX(lastUpdated) - 6 hours` for that matchType. This works
   whether the deploy lands before or after a nightly refresh (PR #75 nulls
   stale rows; before it runs, stale rows have an old `lastUpdated`).
3. Delete the remaining VRC/VEXIQ rows with `seasonId IS NULL`. They are
   leftovers of unknown season; `skills_standings_backup_20261207` holds them,
   and the 2025-26 load restores that season in full from the API.
4. VEXU rows: `seasonId = 0` (unknown season). Not shown in the pickers.
5. `SET NOT NULL`, drop the old PK, add the new PK and index.

If no current season is known for a program, the migration aborts (rollback)
and logs; the server keeps running on the old schema. Rollback uses the
backup taken on 2026-12-07 (see Rollout).

## Sync service

`src/api/services/skillsRefresh.js` becomes a season-generic sync:

```js
syncSeason(pool, { matchType, seasonId })   // fetch both grade lists, upsert, prune
runDailyRefresh(pool)                       // syncSeason for current VRC + VEXIQ
```

- Grade lists: VRC = High School + Middle School; VEXIQ = Middle School +
  Elementary. Same endpoint as today:
  `events.vex.com/api/seasons/{id}/skills?post_season=0&grade_level=...`.
- Upsert on `(teamNumber, matchType, seasonId)` in one transaction per grade
  list (dedicated client).
- **Prune:** only if every grade list of that season succeeded, delete rows of
  that `(matchType, seasonId)` not touched by this sync. Replaces PR #75's
  null-out: with seasons separated, a row without stats has no meaning. A
  failed grade list means nothing is pruned.
- Re-syncing a season is safe and idempotent — it is also how an admin
  "repairs" a season.

### Job runner

One job at a time, in memory (the backend runs a single replica).

```js
jobState = {
  current: { id, type: 'daily'|'season', matchType, seasonId, startedAt,
             steps: [{ label, status: 'pending'|'running'|'done'|'failed', records }] } | null,
  history: [ ...last 10 finished jobs with result, duration, pruned count ]
}
```

Starting a job while one runs returns 409. The nightly cron uses the same
runner, so a manual job and the cron cannot overlap.

## API

All public skills endpoints take `matchType` and `season` (season id).
`season` defaults to the program's current season. Responses include
`seasonId` so the UI can label numbers.

| Endpoint | Change |
|---|---|
| `GET /api/search?q&matchType&season` | Matches any team known in that program (any season). Identity from the latest row; stats from `season` (null if none). Sorted by rank, unranked last. |
| `GET /api/teams?teams=&matchType&season` | Same semantics; used by favorites and compare. |
| `GET /api/teams/:n?matchType&season` | Identity + stats for `season` (null if none). 404 only if the team is unknown in that program. |
| `GET /api/teams/skills-batch?teams&matchType&season` | Filter by season. |
| `GET /api/events/:id/rankings?…&season` | Use the event's season. If `season` is missing, read it from the VEX event (`/events/{id}`), fall back to current. |
| `GET /api/teams/:n/events/:e/divisions/:d/matches?…&season` | Rank enrichment uses `season` (same fallback). |
| `GET /api/analysis/performance` | Skills terms use the analysis `seasonId` (already a parameter). |
| `GET /api/skills/seasons?matchType` | **New, public.** Seasons that have data: `[{ seasonId, teams, lastUpdated, isCurrent }]`. Drives the pickers. |

SQL for these lives in a new `src/api/services/skillsQueries.js` (functions
taking `pool`), so it can be tested without starting the 2.7k-line server.

### Admin API (`requireRole('admin')`)

| Endpoint | Purpose |
|---|---|
| `GET /api/admin/skills/seasons?matchType` | All VEX seasons of the program (from `/api/seasons`) joined with row counts and `lastUpdated`; seasons without data included. |
| `POST /api/admin/skills/sync` `{ matchType, seasonId }` | Start a season sync. 202, or 409 if a job is running. |
| `POST /api/admin/skills-refresh/trigger` | Existing; now goes through the job runner. |
| `GET /api/admin/skills-refresh/status` | Existing; returns `jobState` (current job with step progress + history). |

The CSV upload endpoint gains an optional `seasonId` (default: current season
of the chosen program).

## Frontend

### Shared `ProgramSeasonPicker`

- Program toggle: **VEX IQ** (default) | **VRC**.
- Season select: seasons from `/api/skills/seasons`, labelled with names from
  `/api/seasons`, e.g. `2025-26 Mix & Match`; current one marked
  `(current)`. Switching program resets to that program's current season.
- State lives in the URL: `?matchType=VEXIQ&season=196`.

### Pages

- **Home:** picker above the search box; search requires a program (no more
  "all"). Result cards show that season's rank/score; teams without data in it
  show `Unranked` / `—`. Clicking a team carries `matchType` and `season`.
- **Team page:** initial season from `?season` (when present, the
  "fall back to a season with events" auto-selection is off). The existing
  dropdown now drives the header rank, Skills Performance and events together.
  Heading: `Skills Performance · 2025-26 Mix & Match`. No data →
  "No skills data for 2025-26 Mix & Match".
- **Event pages** (team event matches, event rankings): `EventsSection` passes
  `season={event.season.id}`; pages pass it on to the API.
- **Favorites / compare:** picker at the top; list filtered to the program; stats
  fetched for the selected season via `/api/teams?teams=…`. The `localStorage`
  snapshot is used only for identity, never for stats.
- `Team` stats stay nullable (from PR #75).

### Admin: new "Skills Data" page (`/admin/skills`)

Card on the admin home. Layout:

- Program tabs (VEX IQ | VRC).
- Table of the program's seasons: name · teams · last synced · action button
  (**Load** when 0 rows, **Re-sync** otherwise). Current season marked.
- **Run daily refresh now** button.
- Status panel: running job with per-grade-list steps and record counts
  (polls status every 3 s while a job runs), plus recent history. Buttons are
  disabled while any job runs.

## Testing

- **Backend (pg-mem + fake events API), automated:**
  - Migration from both states (before and after a PR #75 refresh); VEXU
    handling; second run is a no-op; abort when no current season.
  - `syncSeason`: inserts with seasonId; re-sync prunes dropped teams; a failed
    grade list prunes nothing; other seasons untouched.
  - Job runner: 409 while running; cron and manual share the lock; status steps.
  - `skillsQueries`: each endpoint's query returns the requested season,
    identity from the latest season, unranked last, null stats when absent.
  - Existing `perfScore.test.js` still passes.
- **Frontend:** `tsc --noEmit` (strict) and `next build`.
- **After deploy:** public API checks per season; browser walk-through of
  home → team → event in 2026-27 and 2025-26 for VEX IQ and VRC; admin page
  load of 2025-26.

## Rollout

1. No new backup: `skills_standings_backup_20261207` (taken 2026-12-07,
   before PR #75) is the rollback copy.
2. Merge the PR, then deploy manually (`railway redeploy --from-source`;
   auto-deploy is off for this service).
3. Check startup logs for the migration result; check current-season counts are
   unchanged (VRC ≈ 4.1k, VEXIQ ≈ 5.7k).
4. Admin page → re-sync the current seasons, then load VEX IQ 2025-26 (196)
   and VRC 2025-26 (197).
5. Verify per the testing list.

**Rollback:** the migration is forward-only. Revert the PR, redeploy, then
restore the table from `skills_standings_backup_20261207` (drop the new table,
copy the backup back). That copy predates PR #75, so it still has last
season's numbers on teams without results this season; the next daily refresh
clears those. Everything newer can be re-fetched from the VEX API.

## Open questions

None at the time of writing.

## Implementation notes

Differences from the design above, decided while building it:

- **Prune guard:** a season sync also skips the prune when any grade list
  comes back empty (not only when one fails), so an API glitch returning `[]`
  cannot delete a season.
- **Sync checks the program:** `POST /api/admin/skills/sync` verifies the season
  belongs to the program (the skills endpoint would happily return an IQ season
  for "VRC"). Seasons that have not started yet are not listed.
- **Migration failure:** logged loudly, server keeps running (skills endpoints
  fail until a restart succeeds), and the next start retries. Exiting would take
  the whole API down, not just skills.
- **Team page:** the season dropdown moved from the Events section to the team
  header, since it now drives rank, skills and events. The choice is written to
  `?season=`.
- **Favorites / compare default program:** VEX IQ, unless every saved team is
  VRC. Saved VEXU teams are not shown (no VEXU in the pickers).
- **Requests without a program** (`/api/search`, `/api/teams` from clients built
  before this change) return every program with its current season, so old
  browser tabs keep working during the deploy.
- **Tests:** `src/api/services/skillsSeason.test.js` runs against a real
  Postgres when `TEST_DATABASE_URL` is set (`npm test`; skipped otherwise). An
  end-to-end run of the full server on Postgres 16 with old-shape data and a
  fake VEX API, plus a browser walk-through, were done for the PR.
