// src/api/services/live.js
//
// Live results of event divisions, for GET /api/events/:id/live.
//
// VEX API calls depend on the divisions being watched while matches are
// played, never on the number of viewers:
//   - each division has one state in memory, refreshed on a timer only while
//     someone asked for it in the last 3 minutes (watched);
//   - how often depends on the division's tier: hot every minute (a result
//     in the last 20 min, or a match on or near the field), warm every 5 min
//     (an event day with nothing near: lunch, alliance selection, schedule
//     not out yet), cold every 30 min (not an event day), done every 30 min, and never
//     again once the event is finished;
//   - rankings are fetched only when qualification results change, once more
//     on the next refresh (RobotEvents publishes them a little later), and at
//     least every 10 min while hot; elimination results never trigger them;
//   - nobody waits for the VEX API once a division has data: the copy in
//     memory is served while one refresh runs (stale-while-revalidate), and a
//     failed refresh keeps the old copy; for a division's first copy a viewer
//     waits up to 8 s, then gets 503 + Retry-After while the fetch goes on
//     (when many divisions start at once, the VEX quota takes a while);
//   - each change is built once into gzipped JSON and an ETag (only the gzip
//     is kept: ~5 KB a division), so a poll that sends If-None-Match gets 304
//     with no body;
//   - the live path has its own call budget (LIVE_RE_BUDGET per minute,
//     default 50) on top of the client's quota queue, where it waits behind
//     the pages' calls: with more hot divisions than the budget allows, the
//     hot interval stretches, and a refresh without budget waits its turn.
// Fresh matches and rankings are also stored under the keys the team matches
// and rankings pages read (reData.liveDivision*), so those pages get them too.
// The backend runs one replica, so in-memory state is enough.
import { createHash } from 'crypto';
import { gzipSync, gunzipSync } from 'zlib';
import { reData as defaultData, eventPhase, isScoredMatch } from './reData.js';
import { MINUTE } from './reClient.js';

export const TTL = { hot: MINUTE, warm: 5 * MINUTE, cold: 30 * MINUTE, done: 30 * MINUTE };
export const WATCH_WINDOW = 3 * MINUTE;
const HOT_RESULT_WINDOW = 20 * MINUTE;     // a match scored this recently
const HOT_SCHEDULE_WINDOW = 30 * MINUTE;   // a match due this close to now
const RANKINGS_MAX_AGE = 10 * MINUTE;      // while hot (corrections)
const FORGET_AFTER = 30 * MINUTE;          // a division nobody asked for
const EVENT_TTL = 5 * MINUTE;              // event details (divisions, dates)
const MIN_POLL_GAP = 10 * 1000;            // nextUpdateAt is never closer than this
const CALLS_PER_REFRESH = 1.2;             // matches, plus rankings now and then
const PAGE_SIZE = 250;
const PRACTICE = 1;
const QUALIFICATION = 2;
const TIER_ORDER = { hot: 0, warm: 1, cold: 2, done: 3 };

export class LiveError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'LiveError';
    this.status = status;
  }
}

const time = (s) => {
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};

/** The event's UTC offset in minutes, from its start ("...T00:00:00-05:00"). */
export function eventOffset(ev) {
  const m = /([+-])(\d{2}):?(\d{2})$/.exec(ev?.start || '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** The event's local date (YYYY-MM-DD) at time t. */
export function eventLocalDate(ev, t) {
  return new Date(t + eventOffset(ev) * MINUTE).toISOString().slice(0, 10);
}

/**
 * Whether t is on one of the event's days, in its time zone: a league's
 * session days, else any day from start to end. Event dates are the local
 * midnight, so their date part is the local date.
 */
export function isEventDay(ev, t) {
  const day = eventLocalDate(ev, t);
  if (ev?.sessions?.length) return ev.sessions.includes(day);
  const first = (ev?.start || '').slice(0, 10);
  const last = (ev?.end || ev?.start || '').slice(0, 10);
  return !!first && day >= first && day <= last;
}

/** Changes when a qualification match is scored or its score corrected. */
export function qualFingerprint(matches) {
  return matches
    .filter(m => m.round === QUALIFICATION && isScoredMatch(m))
    .map(m => `${m.id}:${(m.alliances || []).map(a => a.score).join('-')}`)
    .sort()
    .join('|');
}

/**
 * 'hot' | 'warm' | 'cold' | 'done' for a division, from its matches.
 * changedAt: when its results last changed while watched (null if unknown).
 */
export function classify(ev, matches, { now, changedAt = null }) {
  const phase = eventPhase(ev, now);
  if (phase === 'finished') return 'done';
  if (phase === 'upcoming') return 'cold';
  const eventDay = isEventDay(ev, now);
  if (!matches.length) return eventDay ? 'warm' : 'cold';   // the schedule may come out any minute
  const played = matches.filter(m => m.round !== PRACTICE);
  const lastDay = (ev.end || ev.start || '').slice(0, 10);
  if (played.length && played.every(isScoredMatch) && eventLocalDate(ev, now) > lastDay) return 'done';
  if (eventDay && changedAt != null && now - changedAt < HOT_RESULT_WINDOW) return 'hot';
  for (const m of matches) {
    const at = time(m.started) ?? time(m.scheduled);
    if (at == null) continue;
    if (isScoredMatch(m) ? (now >= at && now - at < HOT_RESULT_WINDOW) : Math.abs(at - now) <= HOT_SCHEDULE_WINDOW) return 'hot';
  }
  return eventDay ? 'warm' : 'cold';
}

/** Whether the rankings should be fetched with this refresh. */
export function rankingsDue(st, fp, now, tier) {
  if (!fp) return false;                          // nothing scored: no rankings yet
  if (st.rankings == null || fp !== st.rankFp || st.recheck) return true;
  return tier === 'hot' && now - st.rankingsAt >= RANKINGS_MAX_AGE;
}

/** Hot refresh interval: a minute, stretched when the budget can't cover every hot division. */
export function hotTtl(hotCount, budgetPerMin) {
  return Math.max(TTL.hot, Math.ceil((hotCount * CALLS_PER_REFRESH / budgetPerMin) * MINUTE));
}

/** Whether an If-None-Match header names this ETag (weak comparison). */
export function etagMatches(header, etag) {
  if (!header || !etag) return false;
  const bare = (s) => s.trim().replace(/^W\//, '');
  return header.split(',').some(h => h.trim() === '*' || bare(h) === bare(etag));
}

const sha1 = (s) => createHash('sha1').update(s).digest('base64url').slice(0, 22);

/**
 * The live results service.
 *   data:       reData (event, divisionMatches/Rankings, liveDivisionMatches/Rankings)
 *   loadEvent:  eventId -> slim event, or null when there is no such (supported) event
 */
export function createLive({
  data = defaultData,
  loadEvent = (id) => data.event(id),
  now = Date.now,
  budgetPerMin = Number(process.env.LIVE_RE_BUDGET) || 50,
  maxDivisions = 500,
  maxEvents = 2000,
  tickMs = 5000,
  firstWaitMs = 8000,
  log = console,
} = {}) {
  const divisions = new Map();   // `${eventId}:${divisionId}` -> state; insertion order = last asked
  const events = new Map();      // eventId -> { ev, at } | { pending }
  const counts = { requests: 0, notModified: 0, refreshes: 0, refreshErrors: 0, deferred: 0, busy: 0, slowFirst: 0 };
  const callTimes = [];
  let timer = null;

  // ---- budget: a token bucket of live VEX calls ----
  const cap = Math.max(1, budgetPerMin / 6);
  let tokens = cap;
  let lastRefill = now();
  function refill() {
    const t = now();
    tokens = Math.min(cap, tokens + ((t - lastRefill) / MINUTE) * budgetPerMin);
    lastRefill = t;
  }
  function spend(n) {
    tokens -= n;
    const t = now();
    for (let i = 0; i < n; i++) callTimes.push(t);
  }
  const pages = (items) => Math.max(1, Math.ceil(items.length / PAGE_SIZE));

  // ---- event details, kept 5 min (also "no such event") ----
  async function event(eventId) {
    const hit = events.get(eventId);
    if (hit?.pending) return hit.pending;
    if (hit && now() - hit.at < EVENT_TTL) {
      if (!hit.ev) throw new LiveError('Event not found', 404);
      return hit.ev;
    }
    // Runs after the pending entry is set, so the entry is always replaced or removed
    const pending = Promise.resolve().then(() => loadEvent(eventId)).then((ev) => {
      events.delete(eventId);
      events.set(eventId, { ev: ev || null, at: now() });
      if (events.size > maxEvents) events.delete(events.keys().next().value);
      if (!ev) throw new LiveError('Event not found', 404);
      return ev;
    }, (err) => {
      events.delete(eventId);   // a failure is not remembered
      throw err;
    });
    events.set(eventId, { pending });
    return pending;
  }

  function watchedHot() {
    const t = now();
    let n = 0;
    for (const st of divisions.values()) if (st.tier === 'hot' && t - st.requestedAt <= WATCH_WINDOW) n++;
    return n;
  }

  function ttlFor(tier) {
    return tier === 'hot' ? hotTtl(watchedHot(), budgetPerMin) : TTL[tier];
  }

  /** Builds the response once per change; returns whether it changed. */
  function build(st, t) {
    const dataKey = sha1(JSON.stringify([st.matches, st.rankings]));
    if (st.dataKey && dataKey !== st.dataKey) st.changedAt = t;
    st.dataKey = dataKey;
    st.tier = classify(st.ev, st.matches, { now: t, changedAt: st.changedAt });
    const json = JSON.stringify({
      eventId: st.ev.id,
      divisionId: st.divisionId,
      tier: st.tier,
      changedAt: st.changedAt ? new Date(st.changedAt).toISOString() : null,
      rankingsAt: st.rankingsAt ? new Date(st.rankingsAt).toISOString() : null,
      matches: st.matches,
      rankings: st.rankings ?? [],
    });
    const etag = `W/"${sha1(json)}"`;
    if (st.built?.etag === etag) return false;
    st.built = { gzip: gzipSync(json), etag };
    return true;
  }

  const notFoundEmpty = (err) => {
    if (err?.status === 404) return [];
    throw err;
  };

  /**
   * One refresh of a division (shared by everyone asking meanwhile).
   * waiting: a viewer waits for it (no data yet), so it may run without
   * budget, unless the live path is already a minute's budget behind.
   */
  function refresh(st, { waiting = false } = {}) {
    if (st.refreshing) return st.refreshing;
    refill();
    if (waiting ? tokens < -budgetPerMin : tokens < 1) {
      if (waiting) {
        counts.busy++;
        return Promise.reject(new LiveError('Live results are busy, please try again in a moment', 503));
      }
      counts.deferred++;
      return Promise.resolve();
    }
    counts.refreshes++;
    spend(1);
    st.refreshing = (async () => {
      const t = now();
      const ev = st.ev;
      const finished = eventPhase(ev, t) === 'finished';
      const read = (kind) => (finished
        // A finished event's results are final: read through the pages' cache (kept for good)
        ? (kind === 'matches' ? data.divisionMatches(ev.id, st.divisionId) : data.divisionRankings(ev.id, st.divisionId))
        : (kind === 'matches' ? data.liveDivisionMatches(ev, st.divisionId) : data.liveDivisionRankings(ev, st.divisionId))
      ).catch(notFoundEmpty);
      const applyRankings = (rankings, fp) => {
        if (pages(rankings) > 1) spend(pages(rankings) - 1);
        st.recheck = st.rankFp !== undefined && fp !== st.rankFp;   // once more after a change
        st.rankFp = fp;
        st.rankings = rankings;
        st.rankingsAt = t;
      };
      try {
        const matches = await read('matches');
        if (pages(matches) > 1) spend(pages(matches) - 1);
        const fp = qualFingerprint(matches);
        const tier = classify(ev, matches, { now: t, changedAt: st.changedAt });
        if (rankingsDue(st, fp, t, tier)) {
          refill();
          if (tokens < 1 && st.rankings != null && !finished) {
            st.recheck = true;               // no budget now: next time
          } else {
            spend(1);
            applyRankings(await read('rankings'), fp);
          }
        } else if (!fp) {
          st.rankings = [];
          st.rankFp = fp;
        }
        st.matches = matches;
        st.checkedAt = t;
        if (st.failures) log.warn?.(`[live] event ${ev.id} division ${st.divisionId} refreshed again after ${st.failures} failure(s)`);
        st.failures = 0;
        build(st, t);
        st.matches = null;                   // in the built response; the next refresh brings new ones
        st.nextAt = finished ? Infinity : t + ttlFor(st.tier);
      } catch (err) {
        counts.refreshErrors++;
        st.failures = (st.failures || 0) + 1;
        // Back off: 1, 2, 4, then every 5 min; the old copy stays served
        st.nextAt = now() + Math.min(TTL.warm, MINUTE * 2 ** (st.failures - 1));
        if (st.failures === 1) log.warn?.(`[live] event ${ev.id} division ${st.divisionId} refresh failed: ${err.message}`);
        if (!st.built) throw err;
      } finally {
        st.refreshing = null;
      }
    })();
    return st.refreshing;
  }

  function forgetOldest() {
    for (const [key, st] of divisions) {
      if (divisions.size <= maxDivisions) return;
      if (!st.refreshing) divisions.delete(key);
    }
  }

  /**
   * The current response for a division: { gzip, json (unzipped when read),
   * etag, checkedAt, nextUpdateAt (ms or null when final), maxAge (s) }. Waits only when the
   * division has no data yet. Throws LiveError (404, 503) or the API error.
   */
  async function get(eventId, divisionId) {
    counts.requests++;
    const ev = await event(eventId);
    if (!(ev.divisions || []).some(d => d.id === divisionId)) throw new LiveError('Division not found', 404);
    const key = `${ev.id}:${divisionId}`;
    let st = divisions.get(key);
    if (st) divisions.delete(key);
    else st = { divisionId, failures: 0, nextAt: 0 };
    divisions.set(key, st);
    forgetOldest();
    st.ev = ev;
    st.requestedAt = now();
    if (!st.built) await firstCopy(st);
    else if (st.nextAt <= now()) refresh(st).catch(() => {});
    return response(st);
  }

  /** Waits for a division's first copy, at most firstWaitMs (the fetch goes on). */
  async function firstCopy(st) {
    if (st.failures && st.nextAt > now() && !st.refreshing) {
      throw new LiveError('Live results are not available right now, please try again shortly', 503);
    }
    const work = refresh(st, { waiting: true });
    work.catch(() => {});
    let timer;
    const waited = new Promise((resolve) => { timer = setTimeout(resolve, firstWaitMs, 'timeout'); });
    try {
      if ((await Promise.race([work.then(() => 'done'), waited])) === 'timeout') {
        counts.slowFirst++;
        throw new LiveError('Loading live results, please try again in a few seconds', 503);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  function response(st) {
    const t = now();
    const next = st.nextAt === Infinity ? null : Math.max(st.nextAt, t + MIN_POLL_GAP);
    const { gzip, etag } = st.built;
    return {
      gzip,
      etag,
      get json() { return gunzipSync(gzip).toString(); },
      checkedAt: st.checkedAt,
      nextUpdateAt: next,
      maxAge: next == null ? 3600 : Math.min(1800, Math.ceil((next - t) / 1000)),
    };
  }

  /** Counts and answers whether a poll already has this version. */
  function notModified(ifNoneMatch, etag) {
    const hit = etagMatches(ifNoneMatch, etag);
    if (hit) counts.notModified++;
    return hit;
  }

  /** Refreshes watched divisions that are due, hottest first, within the budget. */
  function tick() {
    const t = now();
    const due = [];
    for (const [key, st] of divisions) {
      if (t - st.requestedAt > FORGET_AFTER) {
        if (!st.refreshing) divisions.delete(key);
        continue;
      }
      if (t - st.requestedAt <= WATCH_WINDOW && st.built && !st.refreshing && st.nextAt <= t) due.push(st);
    }
    for (const [id, e] of events) if (!e.pending && t - e.at > EVENT_TTL) events.delete(id);
    due.sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || a.nextAt - b.nextAt);
    for (let i = 0; i < due.length; i++) {
      refill();
      if (tokens < 1) {
        counts.deferred += due.length - i;
        break;
      }
      refresh(due[i]).catch(() => {});
    }
  }

  function stats() {
    const t = now();
    while (callTimes.length && t - callTimes[0] > MINUTE) callTimes.shift();
    const byTier = { hot: 0, warm: 0, cold: 0, done: 0 };
    let watched = 0;
    for (const st of divisions.values()) {
      if (t - st.requestedAt > WATCH_WINDOW) continue;
      watched++;
      if (st.tier) byTier[st.tier]++;
    }
    return {
      ...counts,
      notModifiedRatio: counts.requests ? Math.round((counts.notModified / counts.requests) * 1000) / 1000 : null,
      divisions: divisions.size,
      watched,
      byTier,
      callsLastMinute: callTimes.length,
      budgetPerMin,
      hotTtlMs: hotTtl(byTier.hot, budgetPerMin),
      events: events.size,
    };
  }

  return {
    get,
    notModified,
    tick,
    stats,
    start() {
      if (!timer) {
        timer = setInterval(tick, tickMs);
        timer.unref?.();
      }
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}
