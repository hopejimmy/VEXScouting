# VEX API cache and quota queue (performance phase 1)

**Status:** Implemented 2026-12-07

## Problem

Team and event pages read the VEX events API (RobotEvents v2 on
events.vex.com) on every request. Our token's quota is 100 requests a minute
(`x-ratelimit-limit: 100`), shared by every user of the site. One user going
search → team page → event page cost about 18 API calls: the team-number → ID
lookup was repeated in every endpoint (46% of calls), awards were fetched once
per event (33%), and the season list was fetched on every team page (9%).

A breakpoint test (local, production code and data sizes, fake VEX API with
real latency and the 100/min quota) failed at **3 concurrent users** (8% of
requests 500). Without the quota, the server itself handled 3,200 users with
no errors, so the VEX quota was the only bottleneck.

## Design

### `services/reClient.js`: one client for every VEX API call

- **Quota queue.** A token bucket (default 90/min, burst 10; env
  `RE_RATE_PER_MIN`, `RE_RATE_BURST`) with two priorities. Page views go before
  background work (analysis runs), so an admin job cannot take the quota users
  need. A user call waits at most 8 s for a slot, then fails with 503.
- **429.** Pauses the whole queue for `Retry-After` (20 s if absent); user
  calls retry once, background calls up to five times.
- **Cache, two tiers.** Memory (LRU, 2,000 entries) for everything, plus
  Postgres table `re_cache (key, body jsonb, fetched_at, expires_at)` for
  entries kept an hour or longer, so long-lived answers survive restarts and
  deploys. `expires_at IS NULL` means kept for good.
- **Coalescing.** Simultaneous requests for the same thing share one call.
- **Stale on error.** When the API fails or is over quota, the last known
  answer is served (not for 404). Expired rows are kept a week for this, then
  pruned by a daily job (04:30 UTC).
- Responses are slimmed before caching (only fields the app uses).

### `services/reData.js`: how long each answer is kept

Kept for as long as the data can still change:

| Data | Kept |
|---|---|
| Team number → team ID | 30 days (1 hour if unknown) |
| Finished event (ended 3+ days ago): details, matches, rankings, teams | forever |
| Live event (from a day before start): matches, rankings | 1 minute |
| Live event: registered teams | 5 minutes |
| Upcoming event: matches/rankings, teams | 10 / 30 minutes |
| Event details (not finished) | 1 hour |
| Team's events: current / past season | 10 minutes / 7 days |
| Team's awards: current / past season | 15 minutes / 7 days |
| Season list / program list | 1 day / 7 days |

Fetching a team's events also caches each event, so event pages need no
extra lookup.

### Endpoint changes

- Matches: the whole division schedule is fetched once and shared by every
  team at the event; no team ID lookup.
- Awards: new `GET /api/teams/:n/awards?matchType&season` returns the season's
  awards in one call; the team page uses it instead of one request per event.
  The per-event endpoint stays for older clients.
- `/api/seasons`, `/api/programs`, event rankings, division lookup, and the
  admin event import go through the client.
- VEX API failures answer 503 ("busy, try again") or 404 instead of 500.
- `GET /api/admin/re-cache/stats`: queue, hit counts, cache size.

### Other

- Per-IP limit 200 → 600 requests/minute (env `RATE_LIMIT_MAX`). Venues and
  schools share one IP.
- Production logs only failed or slow (> 3 s) requests. Logging every request
  plus full API responses ran into Railway's 500 lines/s limit. Request bodies
  are no longer logged (they included login passwords).

## Results

Same local breakpoint test (production code and data sizes, fake VEX API with
real latency and the 100/min quota). Each user loops search → team page →
event page with 3–8 s of reading in between.

| Scenario | Before | After |
|---|---|---|
| VEX API calls per search → team → event visit | ~18 | ~4 (cold), ~0 (cached) |
| Every user views a new random team (worst case) | errors at 3 users | 8 users fine; queueing (slow, no errors) at 12 |
| 200 teams of one tournament, cache warm | errors at 3 users | 512 users, 0 errors, team page p95 42 ms, 17 VEX calls/min |
| Same, first ~10 minutes (cache filling) | errors at 3 users | 8 users fine; 16+ users queue (slow, no errors) |

All backend tests (32, on Postgres 16) and the season-scoped skills end-to-end
check (13) pass.

## Not in this phase

Phase 2 moves to background sync (users read only our database). Phase 3 covers
multiple instances (shared locks and cache) and per-account limits.
