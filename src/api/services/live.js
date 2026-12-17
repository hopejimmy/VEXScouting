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
//     hot interval stretches, and a refresh without budget waits its turn
//     (all timer refreshes go through the 5 s tick, hottest first);
//   - first copies (a division nobody watched yet) take a separate, smaller
//     allowance (a third of the budget, never in debt; a finished event's
//     too) and at most CLIENT_FIRST_MAX per client (IP, IPv6 /64) in 5 min,
//     so new divisions can't starve the watched ones; a finished event's
//     results are read through the pages' cache, outside the main budget;
//   - a refresh that takes over a minute (a hung call, or the quota queue
//     full of page calls) is given up, so the division isn't stuck;
//   - one client keeps at most CLIENT_WATCH_MAX divisions watched at once
//     (watched divisions are never dropped, so one client can't fill them all);
//   - finished events' divisions are kept apart, in a smaller cache that
//     drops the least recently asked (they are never refreshed and are cheap
//     to read again from the pages' cache), outside the first-copy allowance;
//   - every 5 min the watched divisions' copies are saved to Postgres
//     (table re_live_copies; a copy that didn't change only gets its time
//     updated), and at startup, before requests are taken, those saved in
//     the last 30 min are loaded: a deploy during an event serves the last
//     copies at once and refreshes them within the main budget instead of
//     starting over with first copies;
//   - the background sync reuses a division's matches when the live path
//     asked RobotEvents for them in the last 5 min (recentMatches);
//   - calls made for live events by the Skills and Awards tabs
//     (eventExtras.js) are spent from the same budget, from their own small
//     allowance and only while the main bucket keeps a reserve (tryCharge).
// Fresh matches and rankings are also stored under the keys the team matches
// and rankings pages read (reData.liveDivision*), so those pages get them too.
// The backend runs one replica, so in-memory state is enough.
import { createHash } from 'crypto';
import { gzipSync, gunzipSync } from 'zlib';
import { reData as defaultData, eventPhase, isScoredMatch, matchKey, uniqueMatches } from './reData.js';

export { matchKey, uniqueMatches };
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
const STUCK_AFTER = MINUTE;                // a refresh running this long is given up
const CLIENT_WINDOW = 5 * MINUTE;          // first copies per client are counted over this
const CLIENT_FIRST_MAX = 60;
const MAX_CLIENTS = 20000;
const CLIENT_WATCH_MAX = 100;              // divisions one client may keep watched at once
const MAX_WATCHERS = 5000;                 // clients whose watched divisions are tracked
const FINISHED_MAX = 500;                  // finished-event divisions kept in memory
const SAVE_EVERY = 5 * MINUTE;             // watched copies saved to Postgres this often
const RESTORE_WITHIN = '30 minutes';       // saved (or re-stamped) this recently to be loaded at startup
const SAVED_KEEP = '1 day';                // older saved copies are deleted
export const RECENT_FOR_SYNC = 5 * MINUTE; // the background sync reuses copies this fresh
const PAGE_SIZE = 250;
const PRACTICE = 1;
const QUALIFICATION = 2;
const TIER_ORDER = { hot: 0, warm: 1, cold: 2, done: 3 };

export class LiveError extends Error {
  /** retryAfter: seconds, for the Retry-After header of a 503 or 429. */
  constructor(message, status, retryAfter = status === 503 ? 5 : null) {
    super(message);
    this.name = 'LiveError';
    this.status = status;
    this.retryAfter = retryAfter;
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

/** Changes when any match is scored or its score corrected (not on schedule changes or new IDs). */
export function resultsKey(matches) {
  return matches
    .filter(isScoredMatch)
    .map(m => `${matchKey(m)}:${(m.alliances || []).map(a => a.score).join('-')}`)
    .sort()
    .join('|');
}

/** Changes when a qualification match is scored or its score corrected. */
export function qualFingerprint(matches) {
  return resultsKey(matches.filter(m => m.round === QUALIFICATION));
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

/**
 * The key a client's first copies are counted under: its IP, or for IPv6 its
 * /64 (one home or phone network commonly holds a whole /64).
 */
export function clientKey(ip) {
  if (!ip) return null;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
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
  maxDivisions = 1000,
  maxEvents = 2000,
  tickMs = 5000,
  firstWaitMs = 8000,
  clientFirstMax = CLIENT_FIRST_MAX,
  clientWatchMax = CLIENT_WATCH_MAX,
  maxFinished = FINISHED_MAX,
  store = null,
  log = console,
} = {}) {
  const divisions = new Map();   // `${eventId}:${divisionId}` -> state; insertion order = last asked
  const finished = new Map();    // the same for finished events (evictable, never refreshed)
  const events = new Map();      // eventId -> { ev, at } | { pending }
  const clients = new Map();     // client (IP) -> { n, since }: first copies started
  const watchers = new Map();    // client -> { at, keys: Map(division key -> last asked) }; order = last asked
  const counts = {
    requests: 0, notModified: 0, refreshes: 0, refreshErrors: 0, deferred: 0, busy: 0, slowFirst: 0,
    stuck: 0, clientLimited: 0, watchLimited: 0, full: 0, unavailable: 0, restored: 0, saved: 0, saveErrors: 0,
    syncReused: 0, extraCalls: 0, extraRefused: 0,
  };
  const callTimes = [];
  let timer = null;
  let lastSaveAt = now();
  let saving = false;

  // ---- budget: token buckets of live VEX calls ----
  // Every call spends from the main bucket (it may go into debt for a first
  // copy's rankings or extra pages); a first copy also needs a token from its
  // own smaller bucket, which never goes into debt, so new divisions get at
  // most a third of the budget and the watched ones keep the rest.
  const cap = Math.max(1, budgetPerMin / 6);
  const firstPerMin = budgetPerMin / 3;
  const firstCap = Math.max(1, budgetPerMin / 2);
  let tokens = cap;
  let firstTokens = firstCap;
  // Calls for live events made elsewhere (event skills, awards: eventExtras.js)
  // take their own small allowance (a fifth of the budget, never in debt) and
  // only while the main bucket keeps half its size in reserve, so they never
  // hold back the watched divisions.
  const extraPerMin = budgetPerMin / 5;
  const extraCap = Math.max(1, budgetPerMin / 5);
  const reserve = cap / 2;
  let extraTokens = extraCap;
  let lastRefill = now();
  function refill() {
    const t = now();
    const minutes = (t - lastRefill) / MINUTE;
    tokens = Math.min(cap, tokens + minutes * budgetPerMin);
    firstTokens = Math.min(firstCap, firstTokens + minutes * firstPerMin);
    extraTokens = Math.min(extraCap, extraTokens + minutes * extraPerMin);
    lastRefill = t;
  }
  function trimCalls(t) {
    while (callTimes.length && t - callTimes[0] > MINUTE) callTimes.shift();
  }
  function spend(n) {
    tokens -= n;
    const t = now();
    for (let i = 0; i < n; i++) callTimes.push(t);
    trimCalls(t);
  }
  const pages = (items) => Math.max(1, Math.ceil(items.length / PAGE_SIZE));

  // ---- first copies per client ----
  function clientFull(client, t) {
    const c = clients.get(client);
    return !!c && t - c.since < CLIENT_WINDOW && c.n >= clientFirstMax;
  }
  function noteClient(client, t) {
    const c = clients.get(client);
    if (c && t - c.since < CLIENT_WINDOW) c.n++;
    else {
      clients.delete(client);
      clients.set(client, { n: 1, since: t });
      if (clients.size > MAX_CLIENTS) clients.delete(clients.keys().next().value);
    }
  }

  // ---- divisions one client keeps watched ----
  /** Notes that client asks for a division; 429 when it already watches clientWatchMax others. */
  function noteWatch(client, key, t) {
    let w = watchers.get(client);
    if (w) watchers.delete(client);
    else w = { at: t, keys: new Map() };
    watchers.set(client, w);
    w.at = t;
    if (!w.keys.has(key)) {
      for (const [k, at] of w.keys) {   // oldest first
        if (t - at <= WATCH_WINDOW) break;
        w.keys.delete(k);
      }
      if (w.keys.size >= clientWatchMax) {
        counts.watchLimited++;
        const oldest = w.keys.values().next().value;
        const wait = Math.max(5, Math.ceil((oldest + WATCH_WINDOW - t) / 1000));
        throw new LiveError('Too many divisions open at once, please close some and try again', 429, wait);
      }
    }
    w.keys.delete(key);
    w.keys.set(key, t);
    if (watchers.size > MAX_WATCHERS) watchers.delete(watchers.keys().next().value);
  }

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
    const key = resultsKey(st.matches);
    if (st.resultsKey !== undefined && key !== st.resultsKey) st.changedAt = t;
    st.resultsKey = key;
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

  /** A refresh failed (or was given up): back off 1, 2, 4, then every 5 min; the old copy stays served. */
  function failed(st, err) {
    counts.refreshErrors++;
    st.failures = (st.failures || 0) + 1;
    st.nextAt = now() + Math.min(TTL.warm, MINUTE * 2 ** (st.failures - 1));
    if (st.failures === 1) log.warn?.(`[live] event ${st.ev.id} division ${st.divisionId} refresh failed: ${err.message}`);
  }

  /** Gives up a refresh that has run too long; its late result is ignored. */
  function unstick(st, t) {
    if (!st.refreshing || t - st.refreshStartedAt < STUCK_AFTER) return false;
    st.gen++;
    st.refreshing = null;
    counts.stuck++;
    failed(st, new Error(`no answer after ${Math.round((t - st.refreshStartedAt) / 1000)}s`));
    return true;
  }

  /**
   * One refresh of a division (shared by everyone asking meanwhile).
   * first: a viewer waits for it (no data yet); it takes the first-copy
   * allowance (and the client's), and is refused (503) without one. A timer
   * refresh without budget is deferred (resolves without refreshing).
   */
  function refresh(st, { first = false, client = null } = {}) {
    const t = now();
    unstick(st, t);
    if (st.refreshing) return st.refreshing;
    const ev = st.ev;
    const finished = eventPhase(ev, t) === 'finished';
    if (first && client != null && clientFull(client, t)) {
      counts.clientLimited++;
      const c = clients.get(client);
      const wait = Math.max(5, Math.ceil((c.since + CLIENT_WINDOW - t) / 1000));
      return Promise.reject(new LiveError('Too many new divisions opened at once, please try again in a minute', 429, wait));
    }
    // A live event's first copy takes the first-copy allowance; a finished
    // event's reads the pages' cache (no live calls, no protected slot), and
    // its timer refreshes don't happen
    const allowance = first && !finished;
    refill();
    if (allowance ? firstTokens < 1 : (!first && !finished && tokens < 1)) {
      if (first) {
        counts.busy++;
        return Promise.reject(new LiveError('Live results are busy, please try again in a moment', 503));
      }
      if (!st.deferred) counts.deferred++;   // once per wait, not once per tick
      st.deferred = true;
      return Promise.resolve();
    }
    if (allowance) firstTokens -= 1;
    if (!finished) spend(1);
    st.deferred = false;
    if (first && client != null) noteClient(client, t);
    counts.refreshes++;
    const gen = ++st.gen;
    st.refreshStartedAt = t;
    // Calls only the live budget pays for: a finished event's reads come from the pages' cache
    const charge = (n) => { if (!finished && n > 0) spend(n); };
    st.refreshing = (async () => {
      const read = (kind) => (finished
        // A finished event's results are final: read through the pages' cache (kept for good)
        ? (kind === 'matches' ? data.divisionMatches(ev.id, st.divisionId) : data.divisionRankings(ev.id, st.divisionId))
        : (kind === 'matches' ? data.liveDivisionMatches(ev, st.divisionId) : data.liveDivisionRankings(ev, st.divisionId))
      ).catch(notFoundEmpty);
      try {
        const listed = await read('matches');
        if (gen !== st.gen) return;            // given up meanwhile
        // reData already keeps one copy per match, so a duplicate at a page
        // boundary can undercount the charge by one page; the guard stays
        charge(pages(listed) - 1);
        const matches = uniqueMatches(listed);
        const fp = qualFingerprint(matches);
        const tier = classify(ev, matches, { now: t, changedAt: st.changedAt });
        let rankings = st.rankings;
        if (rankingsDue(st, fp, t, tier)) {
          refill();
          if (!finished && tokens < 1 && st.rankings != null) {
            st.recheck = true;                 // no budget now: next time
          } else {
            charge(1);
            rankings = await read('rankings');
            if (gen !== st.gen) return;
            charge(pages(rankings) - 1);
            st.recheck = st.rankFp !== undefined && fp !== st.rankFp;   // once more after a change
            st.rankFp = fp;
            st.rankingsAt = t;
          }
        } else if (!fp) {
          rankings = [];
          st.rankFp = fp;
        }
        st.rankings = rankings;
        st.matches = matches;
        st.checkedAt = t;
        if (st.failures) log.warn?.(`[live] event ${ev.id} division ${st.divisionId} refreshed again after ${st.failures} failure(s)`);
        st.failures = 0;
        build(st, t);
        st.matches = null;                     // in the built response; the next refresh brings new ones
        st.nextAt = finished ? Infinity : t + ttlFor(st.tier);
      } catch (err) {
        if (gen !== st.gen) return;
        failed(st, err);
        if (!st.built) throw err;
      } finally {
        if (gen === st.gen) st.refreshing = null;
      }
    })();
    return st.refreshing;
  }

  /**
   * Room for one more division: forgets the longest-unwatched ones first.
   * Watched divisions are never dropped for a new one; with every slot
   * watched, the new division is refused.
   */
  function makeRoom() {
    if (divisions.size < maxDivisions) return true;
    const t = now();
    for (const [key, st] of divisions) {   // oldest asked first
      unstick(st, t);
      if (t - st.requestedAt > WATCH_WINDOW && !st.refreshing) {
        divisions.delete(key);
        if (divisions.size < maxDivisions) return true;
      }
    }
    return false;
  }

  /** Room in the finished events' cache: drops the least recently asked (not while loading). */
  function trimFinished() {
    if (finished.size < maxFinished) return;
    const t = now();
    for (const [key, st] of finished) {
      unstick(st, t);                      // the tick never visits this map
      if (st.refreshing) continue;
      finished.delete(key);
      if (finished.size < maxFinished) return;
    }
  }

  /**
   * The current response for a division: { gzip, json (unzipped when read),
   * etag, checkedAt, nextUpdateAt (ms or null when final), maxAge (s) }. Waits only when the
   * division has no data yet; a due division is refreshed by the next tick.
   * client: who asks (IP), for the first-copy limit.
   * Throws LiveError (404, 429, 503) or the API error.
   */
  async function get(eventId, divisionId, { client = null } = {}) {
    counts.requests++;
    const ev = await event(eventId);
    if (!(ev.divisions || []).some(d => d.id === divisionId)) throw new LiveError('Division not found', 404);
    const key = `${ev.id}:${divisionId}`;
    const t = now();
    // A division seen while its event was live stays with the live ones until forgotten
    const map = divisions.has(key) || eventPhase(ev, t) !== 'finished' ? divisions : finished;
    const ck = clientKey(client);
    let st = map.get(key);
    if (!st) {
      if (map === finished) trimFinished();
      else if (!makeRoom()) {
        counts.full++;
        throw new LiveError('Live results are busy, please try again in a moment', 503, 30);
      }
    }
    // Counted only once the division can be served (a refused one isn't watched)
    if (map === divisions && ck != null) noteWatch(ck, key, t);
    if (st) map.delete(key);
    else st = { divisionId, failures: 0, nextAt: 0, gen: 0 };
    map.set(key, st);
    st.ev = ev;
    st.requestedAt = t;
    if (!st.built) await firstCopy(st, ck);
    // A given-up refresh's late answer settles without data
    if (!st.built) throw new LiveError('Loading live results, please try again in a few seconds', 503);
    return response(st);
  }

  /** Waits for a division's first copy, at most firstWaitMs (the fetch goes on). */
  async function firstCopy(st, client) {
    unstick(st, now());
    if (st.failures && st.nextAt > now() && !st.refreshing) {
      counts.unavailable++;
      throw new LiveError('Live results are not available right now, please try again shortly', 503);
    }
    const work = refresh(st, { first: true, client });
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
      unstick(st, t);
      if (t - st.requestedAt > FORGET_AFTER) {
        if (!st.refreshing) divisions.delete(key);
        continue;
      }
      if (t - st.requestedAt <= WATCH_WINDOW && st.built && !st.refreshing && st.nextAt <= t) due.push(st);
    }
    for (const [id, e] of events) if (!e.pending && t - e.at > EVENT_TTL) events.delete(id);
    for (const [client, c] of clients) if (t - c.since >= CLIENT_WINDOW) clients.delete(client);
    for (const [client, w] of watchers) {   // least recently asked first: stop at the first recent one
      if (t - w.at <= WATCH_WINDOW) break;
      watchers.delete(client);
    }
    if (store && t - lastSaveAt >= SAVE_EVERY) {
      lastSaveAt = t;
      save().catch(() => {});
    }
    due.sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || a.nextAt - b.nextAt);
    for (const st of due) refresh(st).catch(() => {});
  }

  // ---- saved copies (deploys during an event) ----
  /**
   * Saves the watched live divisions: the copies that changed since their
   * last save, and a new time for the others (so they still count as recent).
   * Returns how many copies were written.
   */
  async function save() {
    if (!store || saving) return 0;
    const t = now();
    const rows = [];
    const saved = [];
    const touched = [];
    for (const [key, st] of divisions) {
      if (!st.built || st.nextAt === Infinity || t - st.requestedAt > WATCH_WINDOW) continue;
      const { etag, gzip } = st.built;
      if (st.savedEtag === etag) {
        touched.push([key, st.checkedAt]);   // when RobotEvents last confirmed it
        continue;
      }
      rows.push({
        key,
        body: {
          v: 1, checkedAt: st.checkedAt, etag, gzip: gzip.toString('base64'),
          rankFp: st.rankFp ?? null, recheck: !!st.recheck,   // so a restart doesn't refetch rankings
        },
      });
      saved.push([st, etag]);
    }
    if (!rows.length && !touched.length) return 0;
    saving = true;
    try {
      await store.save(rows, touched);
      for (const [st, etag] of saved) st.savedEtag = etag;
      counts.saved += rows.length;
      return rows.length;
    } catch (err) {
      counts.saveErrors++;
      log.warn?.(`[live] saving ${rows.length} copies failed: ${err.message}`);
      return 0;
    } finally {
      saving = false;
    }
  }

  /**
   * Loads the copies saved recently by the last run (at startup). They are
   * served at once when asked for, and refreshed by the next tick within the
   * main budget (not as first copies). A division asked for meanwhile that
   * has no copy yet (its first copy refused or failed) takes the saved one.
   * Returns how many were loaded.
   */
  async function restore() {
    if (!store) return 0;
    const rows = await store.load();
    const t = now();
    let n = 0;
    for (const { key, body } of rows) {
      const m = /^(\d+):(\d+)$/.exec(key);
      if (!m || body?.v !== 1 || !body.gzip || !body.etag) continue;
      const existing = divisions.get(key);
      if (existing ? existing.built || existing.refreshing : divisions.size >= maxDivisions) continue;
      try {
        const gzip = Buffer.from(body.gzip, 'base64');
        const data = JSON.parse(gunzipSync(gzip).toString());
        const matches = data.matches || [];
        const known = typeof body.rankFp === 'string';
        const saved = {
          failures: 0,
          nextAt: 0,                                   // refreshed as soon as someone watches it
          checkedAt: body.checkedAt ?? null,
          tier: TIER_ORDER[data.tier] !== undefined ? data.tier : 'warm',
          changedAt: data.changedAt ? Date.parse(data.changedAt) : null,
          resultsKey: resultsKey(matches),
          rankings: data.rankings ?? [],
          rankingsAt: data.rankingsAt ? Date.parse(data.rankingsAt) : null,
          rankFp: known ? body.rankFp : qualFingerprint(matches),
          recheck: known ? !!body.recheck : true,     // unknown: rankings once more on the first refresh
          built: { gzip, etag: body.etag },
          savedEtag: body.etag,
        };
        if (existing) Object.assign(existing, saved);   // keeps its event, gen and last asked
        else {
          divisions.set(key, {
            divisionId: Number(m[2]), gen: 0,
            requestedAt: t - WATCH_WINDOW - 1,         // not watched yet; forgotten if nobody asks
            ...saved,
          });
        }
        n++;
      } catch (err) {
        log.warn?.(`[live] saved copy ${key} unreadable: ${err.message}`);
      }
    }
    counts.restored += n;
    return n;
  }

  /**
   * A live division's matches when RobotEvents was asked for them within
   * maxAgeMs, else null: the background sync uses them instead of fetching.
   */
  function recentMatches(eventId, divisionId, maxAgeMs = RECENT_FOR_SYNC) {
    const st = divisions.get(`${eventId}:${divisionId}`);
    if (!st?.built || st.checkedAt == null || now() - st.checkedAt > maxAgeMs) return null;
    counts.syncReused++;
    return JSON.parse(gunzipSync(st.built.gzip).toString()).matches;
  }

  function stats() {
    const t = now();
    trimCalls(t);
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
      clients: clients.size,
      finished: finished.size,
      watchers: watchers.size,
      storeAttached: !!store,
    };
  }

  return {
    get,
    notModified,
    tick,
    stats,
    save,
    restore,
    recentMatches,
    /**
     * A call for a live event made elsewhere (event skills, awards): true and
     * spent from the main budget when the extras allowance has it and the main
     * bucket keeps its reserve; false (nothing spent) otherwise.
     */
    tryCharge(n = 1) {
      refill();
      if (extraTokens < n || tokens - n < reserve) {
        counts.extraRefused++;
        return false;
      }
      extraTokens -= n;
      spend(n);
      counts.extraCalls += n;
      return true;
    },
    /** Extra pages of a call already allowed by tryCharge: spent without asking. */
    charge(n = 1) {
      refill();
      extraTokens -= n;
      spend(n);
      counts.extraCalls += n;
    },
    /** Where copies are saved: { save(rows), load() } (see createLiveStore). */
    attachStore(s) { store = s; },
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

/**
 * Saved live copies (table re_live_copies, key "event:division"): written
 * every 5 min while watched, loaded at startup when saved in the last 30 min,
 * deleted after a day.
 */
export function createLiveStore(pool) {
  return {
    async ensureSchema() {
      await pool.query(`CREATE TABLE IF NOT EXISTS re_live_copies (
        key TEXT PRIMARY KEY,
        body JSONB NOT NULL,
        saved_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    },
    /**
     * rows: [{ key, body }] to write; touched: [key, checkedAt] of copies that
     * didn't change (new time, and when RobotEvents last confirmed them).
     */
    async save(rows, touched = []) {
      if (rows.length) {
        await pool.query(
          `INSERT INTO re_live_copies (key, body, saved_at)
           SELECT r->>'key', r->'body', now() FROM jsonb_array_elements($1::jsonb) r
           ON CONFLICT (key) DO UPDATE SET body = EXCLUDED.body, saved_at = now()`,
          [JSON.stringify(rows)]);
      }
      if (touched.length) {
        await pool.query(
          `UPDATE re_live_copies c
              SET saved_at = now(),
                  body = CASE WHEN t.checked_at IS NULL THEN c.body
                              ELSE jsonb_set(c.body, '{checkedAt}', to_jsonb(t.checked_at)) END
             FROM unnest($1::text[], $2::bigint[]) AS t(key, checked_at)
            WHERE c.key = t.key`,
          [touched.map(([k]) => k), touched.map(([, at]) => at ?? null)]);
      }
      await pool.query('DELETE FROM re_live_copies WHERE saved_at < now() - $1::interval', [SAVED_KEEP]);
    },
    async load() {
      const { rows } = await pool.query(
        'SELECT key, body FROM re_live_copies WHERE saved_at > now() - $1::interval', [RESTORE_WITHIN]);
      return rows;
    },
  };
}
