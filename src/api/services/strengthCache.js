// src/api/services/strengthCache.js
//
// VRC strength scores of a whole season, kept in memory.
//
// A team's strength is relative to every other team of the season
// (analysis.js getTeamPerformanceV2), so each request used to aggregate the
// season again to answer for a few teams. Here a season is computed once and
// every request reads from that copy.
//
// When a season is computed again:
//   - its data changed: whoever writes match ratings or skills calls
//     strengthDataChanged(seasonId) after its commit. At most one computation
//     per season starts every `minIntervalMs`; changes made in between, or
//     while one is running, are picked up by the next one, never dropped.
//   - its copy is `maxAgeMs` old, in case a change was not announced.
// Meanwhile requests get the copy there is. If a computation fails, that copy
// stays and it is tried again after `minIntervalMs`. Only the first request of
// a season waits, and only it can fail.
//
// A season nobody asked for in `idleMs` is dropped instead of computed again.
//
// The backend runs one replica, so in-memory state is enough. With more, only
// the one that wrote the data would hear of a change; the others would follow
// within `maxAgeMs`.

const listeners = new Set();

/**
 * Announce that match ratings or VRC skills of a season changed (call it after
 * the commit). Without a season: any season may have changed.
 */
export function strengthDataChanged(seasonId = null) {
  for (const listener of listeners) listener(seasonId);
}

/** Hear of every announced change; returns a function that stops it. */
export function onStrengthDataChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * @param compute        async (seasonId) => every team's row of the season ({ teamNumber, ... })
 * @param minIntervalMs  at least this long between two computations of a season
 * @param maxAgeMs       a copy this old is computed again even if nothing changed
 * @param idleMs         a season not asked for this long is dropped
 * @param maxSeasons     seasons kept at once (the one asked for longest ago goes first)
 */
export function createStrengthCache({
  compute, minIntervalMs = 60 * 1000, maxAgeMs = 10 * 60 * 1000, idleMs = 60 * 60 * 1000,
  maxSeasons = 10, now = Date.now, logFn = console.warn,
}) {
  // seasonId -> { rows: Map|null, computedAt, startedAt, usedAt, stale, running: Promise|null, timer }
  const seasons = new Map();

  function drop(seasonId, s) {
    clearTimeout(s.timer);
    if (seasons.get(seasonId) === s) seasons.delete(seasonId);
  }

  function run(seasonId, s) {
    clearTimeout(s.timer);
    s.startedAt = now();
    s.stale = false;   // a change announced from here on sets it again
    s.running = (async () => {
      try {
        const rows = await compute(seasonId);
        s.rows = new Map(rows.map((row, position) => [row.teamNumber, { row, position }]));
        s.computedAt = s.startedAt;
      } catch (err) {
        if (!s.rows) {
          drop(seasonId, s);
          throw err;
        }
        s.stale = true;
        logFn(`[strength] season ${seasonId}: computing failed, keeping the copy of ${new Date(s.computedAt).toISOString()}: ${err.message}`);
      } finally {
        s.running = null;
      }
      schedule(seasonId, s);
    })();
    return s.running;
  }

  /** Set the season's timer for its next computation. */
  function schedule(seasonId, s) {
    if (s.running || seasons.get(seasonId) !== s) return;   // a running one schedules the next
    clearTimeout(s.timer);
    const dueAt = s.stale ? s.startedAt + minIntervalMs : s.computedAt + maxAgeMs;
    s.timer = setTimeout(() => {
      if (now() - s.usedAt >= idleMs) drop(seasonId, s);
      else run(seasonId, s);
    }, Math.max(0, dueAt - now()));
    s.timer.unref?.();
  }

  function changed(seasonId) {
    for (const [id, s] of seasons) {
      if (seasonId !== null && Number(seasonId) !== id) continue;
      if (s.stale) continue;   // already due
      s.stale = true;
      schedule(id, s);
    }
  }
  const stopListening = onStrengthDataChanged(changed);

  /** Rows of the given teams in a season (teams without a score are left out). */
  async function get(teamNumbers, seasonId) {
    if (seasonId === null || seasonId === undefined || teamNumbers.length === 0) return [];
    const id = Number(seasonId);
    let s = seasons.get(id);
    if (!s) {
      s = { rows: null, computedAt: 0, startedAt: 0, usedAt: 0, stale: false, running: null, timer: null };
      run(id, s);
    }
    s.usedAt = now();
    seasons.delete(id);
    seasons.set(id, s);   // most recently used last
    while (seasons.size > maxSeasons) drop(...seasons.entries().next().value);
    if (!s.rows) await s.running;
    return [...new Set(teamNumbers)]
      .map(number => s.rows.get(number))
      .filter(Boolean)
      .sort((a, b) => a.position - b.position)   // same order as asking the database
      .map(hit => hit.row);
  }

  function close() {
    stopListening();
    for (const [id, s] of seasons) drop(id, s);
  }

  return { get, close, size: () => seasons.size };
}
