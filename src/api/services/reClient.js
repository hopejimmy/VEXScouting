// Shared client for the VEX events API (RobotEvents v2).
//
// The API allows about 100 requests a minute for our token, shared by every
// user of the site. Every call goes through this client, which:
//   - queues calls under a token bucket below that quota; user-facing calls go
//     first, then the live results refresh (live.js), then background work
//     (event sync, analysis); a 429 pauses the whole queue;
//   - caches responses in memory and, for long-lived data, in Postgres
//     (table re_cache), so data that cannot change any more (team IDs,
//     finished events) is fetched once and survives restarts;
//   - shares one in-flight request between callers asking for the same thing;
//   - serves the last known copy when the API fails or is over quota.
import nodeFetch from 'node-fetch';
import { ROBOTEVENTS_API_BASE, readRobotEventsJson } from '../config/robotevents.js';

export const FOREVER = Infinity;
export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// Entries at least this long-lived are also written to Postgres.
const PERSIST_MIN_TTL = HOUR;
// Expired rows are kept this long so they can still be served if the API fails.
const STALE_KEEP_DAYS = 7;

export class ReError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ReError';
    this.status = status;
  }
}

export function createReClient({
  fetchImpl = nodeFetch,
  base = ROBOTEVENTS_API_BASE,
  token = () => process.env.ROBOTEVENTS_API_TOKEN,
  perMinute = Number(process.env.RE_RATE_PER_MIN || 90),
  burst = Number(process.env.RE_RATE_BURST || 10),
  userWaitMs = 8000,
  // Shortest pause after a 429: the API sometimes says "Retry-After: 0", and
  // retrying at once only earns another 429 (and a log line each time).
  minPauseMs = 5000,
  // A live call (response and body) that takes longer is aborted, so a hung
  // connection can't freeze a live division (ReError 504).
  liveTimeoutMs = 20000,
  // A live call still waiting for a quota slot after this gives up (ReError
  // 503), so live.js's given-up refreshes don't pile up in the queue.
  liveWaitMs = 60000,
  memMax = 2000,
  now = Date.now,
} = {}) {
  let pool = null;
  const mem = new Map();        // key -> { body, expiresAt }; insertion order = LRU order
  const inflight = new Map();   // key -> Promise
  const stats = { calls: 0, backgroundCalls: 0, liveCalls: 0, memHits: 0, dbHits: 0, coalesced: 0, staleServed: 0, rateLimited: 0, busy: 0, errors: 0 };

  // ---- quota: token bucket with a priority queue ----
  let tokens = burst;
  let lastRefill = now();
  let pausedUntil = 0;
  const waiting = { user: [], live: [], background: [] };
  const queued = () => waiting.user.length + waiting.live.length + waiting.background.length;
  let pumpTimer = null;

  function refill() {
    const t = now();
    tokens = Math.min(burst, tokens + ((t - lastRefill) / 60000) * perMinute);
    lastRefill = t;
  }

  function pump() {
    pumpTimer = null;
    refill();
    while (tokens >= 1 && now() >= pausedUntil) {
      const next = waiting.user.shift() || waiting.live.shift() || waiting.background.shift();
      if (!next) return;
      tokens -= 1;
      clearTimeout(next.timer);
      next.resolve();
    }
    if (queued()) {
      const untilToken = Math.ceil(((1 - tokens) / perMinute) * 60000);
      const wait = Math.max(pausedUntil - now(), untilToken, 5);
      pumpTimer = setTimeout(pump, wait);
    }
  }

  /**
   * Wait for a quota slot. User calls give up after userWaitMs and live calls
   * after liveWaitMs (ReError 503); background calls wait their turn.
   */
  function acquire(priority) {
    return new Promise((resolve, reject) => {
      const entry = { resolve, timer: null };
      const queue = priority === 'background' ? waiting.background : priority === 'live' ? waiting.live : waiting.user;
      if (priority !== 'background') {
        entry.timer = setTimeout(() => {
          const i = queue.indexOf(entry);
          if (i >= 0) queue.splice(i, 1);
          if (!queued() && pumpTimer) {
            clearTimeout(pumpTimer);
            pumpTimer = null;
          }
          stats.busy++;
          reject(new ReError('VEX data service is busy, please try again in a moment', 503));
        }, priority === 'live' ? liveWaitMs : userWaitMs);
      }
      queue.push(entry);
      if (!pumpTimer) pump();
    });
  }

  /**
   * fetch() through the quota queue, with the API token added. Retries a 429
   * after the queue's pause (background: up to 5 times; user: while the wait
   * budget lasts). Returns the Response; non-429 errors are the caller's.
   */
  async function limitedFetch(url, init = {}, { priority = 'user' } = {}) {
    for (let attempt = 0; ; attempt++) {
      await acquire(priority);
      stats.calls++;
      if (priority === 'background') stats.backgroundCalls++;
      if (priority === 'live') stats.liveCalls++;
      const signal = priority === 'live' && liveTimeoutMs ? AbortSignal.timeout(liveTimeoutMs) : init.signal;
      const res = await fetchImpl(url, {
        ...init,
        signal,
        headers: { Authorization: `Bearer ${token()}`, Accept: 'application/json', ...(init.headers || {}) },
      }).catch(timedOut(url));
      if (res.status !== 429) return res;
      stats.rateLimited++;
      const header = parseInt(res.headers.get('retry-after'), 10);
      const pauseMs = Math.max(minPauseMs, (Number.isFinite(header) && header >= 0 ? header : 20) * 1000);
      // One log line per pause, not one per call that runs into it
      const alreadyPaused = pausedUntil > now();
      pausedUntil = Math.max(pausedUntil, now() + pauseMs);
      tokens = 0;
      if (!alreadyPaused) console.warn(`[re-client] VEX API rate limit hit; pausing ${Math.round(pauseMs / 1000)}s`);
      if (attempt >= (priority === 'background' ? 5 : 1)) return res;
    }
  }

  async function fetchJson(path, priority) {
    const res = await limitedFetch(base + path, {}, { priority });
    if (!res.ok) {
      throw new ReError(`VEX API ${res.status} for ${path}`, res.status === 429 ? 503 : res.status);
    }
    return readRobotEventsJson(res, path).catch(timedOut(path));
  }

  /** Turns an aborted (timed-out) live call into ReError 504; other errors pass. */
  function timedOut(what) {
    return (err) => {
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        throw new ReError(`VEX API took over ${Math.round(liveTimeoutMs / 1000)}s for ${what}`, 504);
      }
      throw err;
    };
  }

  /** All items of a paginated endpoint, concatenated. */
  async function fetchAllPages(path, priority) {
    const sep = path.includes('?') ? '&' : '?';
    let items = [];
    for (let page = 1; ; page++) {
      const data = await fetchJson(`${path}${sep}per_page=250&page=${page}`, priority);
      items = items.concat(data.data || []);
      const meta = data.meta || {};
      if (!meta.last_page || page >= meta.last_page) return items;
    }
  }

  // ---- cache ----
  function memSet(key, entry) {
    mem.delete(key);
    mem.set(key, entry);
    if (mem.size > memMax) mem.delete(mem.keys().next().value);
  }

  async function dbGet(key) {
    if (!pool) return null;
    try {
      const { rows } = await pool.query('SELECT body, expires_at, fetched_at FROM re_cache WHERE key = $1', [key]);
      if (!rows.length) return null;
      return {
        body: rows[0].body,
        expiresAt: rows[0].expires_at ? new Date(rows[0].expires_at).getTime() : FOREVER,
        fetchedAt: new Date(rows[0].fetched_at).getTime(),
      };
    } catch (err) {
      console.warn(`[re-client] cache read failed: ${err.message}`);
      return null;
    }
  }

  async function dbSet(key, entry) {
    if (!pool) return;
    try {
      await pool.query(
        `INSERT INTO re_cache (key, body, fetched_at, expires_at) VALUES ($1, $2::jsonb, now(), $3)
         ON CONFLICT (key) DO UPDATE SET body = EXCLUDED.body, fetched_at = now(), expires_at = EXCLUDED.expires_at`,
        [key, JSON.stringify(entry.body), entry.expiresAt === FOREVER ? null : new Date(entry.expiresAt)]
      );
    } catch (err) {
      console.warn(`[re-client] cache write failed: ${err.message}`);
    }
  }

  async function store(key, body, ttlMs) {
    const entry = { body, expiresAt: ttlMs === FOREVER ? FOREVER : now() + ttlMs, fetchedAt: now() };
    memSet(key, entry);
    if (ttlMs >= PERSIST_MIN_TTL) await dbSet(key, entry);
    return entry;
  }

  /**
   * Cached GET of an API path.
   *   ttl:       ms, FOREVER, or (body) => either; how long the answer is good
   *   transform: shapes the raw response before it is cached (keep it small)
   *   all:       follow pagination and cache the concatenated `data` items
   *   priority:  'user' (default), 'live' or 'background'
   */
  async function get(path, { ttl, transform = (x) => x, all = false, priority = 'user' }) {
    const key = `${all ? 'all' : 'get'}:${path}`;
    const hit = mem.get(key);
    if (hit && hit.expiresAt > now()) {
      stats.memHits++;
      memSet(key, hit);
      return hit.body;
    }
    if (inflight.has(key)) {
      stats.coalesced++;
      return inflight.get(key);
    }
    const work = (async () => {
      let stale = hit;
      const row = hit ? null : await dbGet(key);
      if (row) {
        if (row.expiresAt > now()) {
          stats.dbHits++;
          memSet(key, row);
          return row.body;
        }
        stale = row;
      }
      try {
        const raw = all ? await fetchAllPages(path, priority) : await fetchJson(path, priority);
        const body = transform(raw);
        await store(key, body, typeof ttl === 'function' ? ttl(body) : ttl);
        return body;
      } catch (err) {
        stats.errors++;
        if (stale && err.status !== 404) {
          stats.staleServed++;
          memSet(key, { body: stale.body, expiresAt: now() + MINUTE, fetchedAt: stale.fetchedAt });
          return stale.body;
        }
        throw err;
      }
    })().finally(() => inflight.delete(key));
    inflight.set(key, work);
    return work;
  }

  /**
   * Put an answer in the cache that was learned from another response.
   * background: written by the background sync, which must not push the
   * pages' working set out of memory. Long-lived answers go to Postgres only
   * (any memory copy is dropped so the next read loads the new one); short-
   * lived ones only refresh a copy already in memory (someone is looking).
   * fresh: the answer was just fetched for this very path (live results), so
   * it replaces the copy in memory even if that one would live longer.
   */
  async function prime(path, body, ttlMs, { all = false, background = false, fresh = false } = {}) {
    const key = `${all ? 'all' : 'get'}:${path}`;
    if (background && ttlMs >= PERSIST_MIN_TTL && pool) {
      mem.delete(key);
      await dbSet(key, { body, expiresAt: ttlMs === FOREVER ? FOREVER : now() + ttlMs });
      return;
    }
    if (background && !mem.has(key)) return;
    const hit = mem.get(key);
    if (!fresh && hit && hit.expiresAt > now() && hit.expiresAt >= (ttlMs === FOREVER ? FOREVER : now() + ttlMs)) return;
    await store(key, body, ttlMs);
  }

  /**
   * When the copy of a path that the last get() returned was fetched from the
   * API (ms), or null if it is not in memory. For "updated X min ago" labels.
   */
  function fetchedAt(path, { all = false } = {}) {
    return mem.get(`${all ? 'all' : 'get'}:${path}`)?.fetchedAt ?? null;
  }

  /**
   * The cached copy of a path whatever its age, without asking the API:
   * { body, expiresAt, fetchedAt } from memory, else Postgres; null if none.
   */
  async function peek(path, { all = false } = {}) {
    const key = `${all ? 'all' : 'get'}:${path}`;
    return mem.get(key) ?? (await dbGet(key));
  }

  /** All items of a paginated path, fetched now (not cached). For background sync. */
  function list(path, { priority = 'user' } = {}) {
    return fetchAllPages(path, priority);
  }

  return {
    get,
    prime,
    list,
    peek,
    fetchedAt,
    fetch: limitedFetch,
    stats: () => ({
      ...stats,
      memEntries: mem.size,
      queued: { user: waiting.user.length, live: waiting.live.length, background: waiting.background.length },
      pausedForMs: Math.max(0, pausedUntil - now()),
      perMinute,
    }),
    attachPool(p) { pool = p; },
    async ensureSchema() {
      await pool.query(`CREATE TABLE IF NOT EXISTS re_cache (
        key TEXT PRIMARY KEY,
        body JSONB NOT NULL,
        fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ)`);
    },
    /** Drop rows that expired more than a week ago. Returns the number removed. */
    async pruneExpired() {
      const { rowCount } = await pool.query(
        `DELETE FROM re_cache WHERE expires_at < now() - interval '${STALE_KEEP_DAYS} days'`);
      return rowCount;
    },
    async dbStats() {
      const { rows } = await pool.query(`SELECT count(*)::int AS rows, count(*) FILTER (WHERE expires_at IS NULL)::int AS permanent,
        pg_total_relation_size('re_cache')::bigint AS bytes FROM re_cache`);
      return rows[0];
    },
  };
}

/** The app-wide client. server.js attaches the pool at startup. */
export const re = createReClient();
