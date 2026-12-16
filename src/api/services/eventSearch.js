// src/api/services/eventSearch.js
//
// Event search for the Matches page. Reads only the event mirror (re_events,
// re_event_teams, filled by eventSync.js): no VEX API calls.
//
// Every search must be narrowed (a date or date range, search text, or "events
// of my teams") and returns one page of at most 50 slim rows, so a request can
// never ask for the whole table. The table is small (a few thousand events per
// season), so the JSON body is filtered directly; team counts are only
// computed for the page returned.
//
// A date or range matches an event running on one of those days (its local
// dates). A league (longer than 3 days) that lists its session dates only
// matches on a session day.
//
// Order: for a date or range with `near`, nearest first (events without
// coordinates last); otherwise events of up to 4 days first, then long ones
// (leagues: RobotEvents leaves event_type empty, so length is the only sign),
// each by start date. For a text or team search without dates: current and
// upcoming events first (soonest first), then past ones (latest first); `near`
// then only adds the distance to each row. `within` (needs `near`) keeps only
// events at most that many km away; events without coordinates are left out.
//
// `near` is the user's position, rounded to 2 decimals (about 1 km). It is not
// stored, and redactUrl() keeps it out of the request log.

export const NORTH_AMERICA = ['United States', 'Canada', 'Mexico', 'Puerto Rico'];

export const LIMITS = {
  maxRangeDays: 31,
  minQuery: 2,
  maxQuery: 60,
  maxWords: 6,
  maxTeams: 100,
  defaultLimit: 25,
  maxLimit: 50,
  maxOffset: 1000,
  maxWithinKm: 5000,
};

const PROGRAMS = ['VRC', 'VEXIQ'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TEAM = /^[0-9A-Z]{1,8}$/;
const NEAR = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export class SearchError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SearchError';
    this.status = 400;
  }
}

function validDate(value, name) {
  if (!DATE.test(value)) throw new SearchError(`${name} must be a date like 2027-01-16`);
  const t = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== value) {
    throw new SearchError(`${name} is not a real date`);
  }
  return t;
}

const one = (v) => (Array.isArray(v) ? v[0] : v);
const text = (v, max) => {
  const s = one(v);
  if (s === undefined || s === null || s === '') return null;
  const t = String(s).trim().replace(/\s+/g, ' ');
  if (t.length > max) throw new SearchError(`Text longer than ${max} characters`);
  return t || null;
};
const int = (v, name, min, max, fallback) => {
  const s = one(v);
  if (s === undefined || s === '') return fallback;
  if (!/^\d+$/.test(String(s))) throw new SearchError(`${name} must be a whole number`);
  const n = Number(s);
  if (n < min || n > max) throw new SearchError(`${name} must be between ${min} and ${max}`);
  return n;
};

/**
 * Checks and normalises the query of GET /api/events. Throws SearchError
 * (400) for anything invalid or a search that isn't narrowed.
 *   date=YYYY-MM-DD            events running that day (their local dates)
 *   from=&to=                  events overlapping the range (at most 31 days)
 *   q=                         name / SKU / city / venue / state, every word must match
 *   teams=1234A,5678B          adds myTeams to each row; with mine=1 only events of these teams
 *   program=VRC|VEXIQ
 *   area=NA (default; all with near) | all;   country= / region= narrow further (country overrides area)
 *   near=LAT,LON               the user's position: rounded to 2 decimals; adds distanceKm, and sorts a date search by it
 *   within=KM                  with near: only events at most KM away (1 to 5000)
 *   limit= (25, max 50), offset=
 *   today=YYYY-MM-DD           the user's local date, for ordering text / team searches
 *   facets=1                   also return countries / states with event counts
 */
export function parseSearch(query = {}, now = Date.now()) {
  const p = {};
  const date = text(query.date, 10);
  const from = text(query.from, 10);
  const to = text(query.to, 10);
  if (date && (from || to)) throw new SearchError('Use date, or from and to, not both');
  if (date) {
    validDate(date, 'date');
    p.from = date;
    p.to = date;
  } else if (from || to) {
    if (!from || !to) throw new SearchError('from and to go together');
    const a = validDate(from, 'from');
    const b = validDate(to, 'to');
    if (b < a) throw new SearchError('to is before from');
    if ((b - a) / DAY_MS + 1 > LIMITS.maxRangeDays) throw new SearchError(`A date range can be at most ${LIMITS.maxRangeDays} days`);
    p.from = from;
    p.to = to;
  }

  const q = text(query.q, LIMITS.maxQuery);
  if (q) {
    if (q.length < LIMITS.minQuery) throw new SearchError(`Search text needs at least ${LIMITS.minQuery} characters`);
    const words = q.toLowerCase().split(' ');
    if (words.length > LIMITS.maxWords) throw new SearchError(`Search text can have at most ${LIMITS.maxWords} words`);
    // At least one word of 2+ letters or digits: "- -" would match every event
    if (!words.some(w => (w.match(/[\p{L}\p{N}]/gu) || []).length >= LIMITS.minQuery)) {
      throw new SearchError(`Search text needs a word of at least ${LIMITS.minQuery} letters or digits`);
    }
    p.words = words;
  }

  const teams = text(query.teams, 1000);
  if (teams) {
    const list = [...new Set(teams.toUpperCase().split(',').map(s => s.trim()).filter(Boolean))];
    if (list.length > LIMITS.maxTeams) throw new SearchError(`At most ${LIMITS.maxTeams} teams`);
    const bad = list.find(t => !TEAM.test(t));
    if (bad) throw new SearchError(`Not a team number: ${bad.slice(0, 12)}`);
    p.teams = list;
  }
  p.mine = one(query.mine) === '1';
  if (p.mine && !p.teams?.length) throw new SearchError('mine=1 needs teams');

  if (!p.from && !p.words && !p.mine) {
    throw new SearchError('Narrow the search: a date, a date range, search text, or your teams (mine=1)');
  }

  const program = text(query.program, 10);
  if (program) {
    if (!PROGRAMS.includes(program)) throw new SearchError('program must be VRC or VEXIQ');
    p.program = program;
  }
  if (query.near !== undefined && typeof query.near !== 'string') throw new SearchError('near must be latitude,longitude');
  const near = text(query.near, 40);
  if (near) {
    const m = NEAR.exec(near);
    const lat = m && Number(m[1]);
    const lon = m && Number(m[2]);
    if (!m || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new SearchError('near must be latitude,longitude');
    p.near = { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 };
  }
  const within = int(query.within, 'within', 1, LIMITS.maxWithinKm, null);
  if (within !== null) {
    if (!p.near) throw new SearchError('within needs near');
    p.within = within;
  }
  // Nearest first makes the area moot, and a visitor abroad would see nothing nearby in North America
  const area = text(query.area, 10) || (p.near ? 'all' : 'NA');
  if (!['NA', 'all'].includes(area)) throw new SearchError('area must be NA or all');
  p.country = text(query.country, 60);
  p.region = text(query.region, 60);
  p.area = p.country ? null : area;

  p.limit = int(query.limit, 'limit', 1, LIMITS.maxLimit, LIMITS.defaultLimit);
  p.offset = int(query.offset, 'offset', 0, LIMITS.maxOffset, 0);
  const today = text(query.today, 10);
  if (today) validDate(today, 'today');
  p.today = today || new Date(now).toISOString().slice(0, 10);
  p.facets = one(query.facets) === '1';
  return p;
}

/** A stable cache key for parsed search params. */
export function searchKey(p) {
  // today only orders searches without dates
  return JSON.stringify([p.from, p.to, p.words, p.teams, p.mine, p.program, p.area, p.country, p.region,
    p.near, p.within ?? null, p.limit, p.offset, p.from ? null : p.today, p.facets]);
}

/**
 * A request URL for the log, with the user's position blanked out: any
 * parameter whose decoded name is near (near=, near[]=, %6Eear=, NEAR=).
 */
export function redactUrl(url) {
  const s = String(url);
  const q = s.indexOf('?');
  if (q < 0) return s;
  const params = s.slice(q + 1).split('&').map((part) => {
    const eq = part.indexOf('=');
    const rawKey = eq < 0 ? part : part.slice(0, eq);
    let key = rawKey;
    try { key = decodeURIComponent(rawKey.replace(/\+/g, ' ')); } catch { /* keep it raw */ }
    return /^\s*near\s*(\[|\.|$)/i.test(key) ? `${rawKey}=-` : part;
  });
  return `${s.slice(0, q)}?${params.join('&')}`;
}

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Distance in km from `near` to the event (NULL without coordinates); `add` binds a value. */
function distanceSql(near, add) {
  const lat = add(near.lat);
  const lon = add(near.lon);
  const c = `e.body->'location'->'coordinates'`;
  // Haversine; the coordinates were checked when the event was stored (reData.slimEvent)
  return `CASE WHEN jsonb_typeof(${c}->'lat') = 'number' AND jsonb_typeof(${c}->'lon') = 'number' THEN
      12742 * asin(least(1, sqrt(
        power(sin(radians((${c}->>'lat')::float - ${lat}::float) / 2), 2)
        + cos(radians(${lat}::float)) * cos(radians((${c}->>'lat')::float))
          * power(sin(radians((${c}->>'lon')::float - ${lon}::float) / 2), 2)))) END`;
}

/**
 * WHERE clause and values for parsed params. `withPlace: false` leaves out the
 * area / country / region filters (for the facet counts).
 */
export function buildWhere(p, { withPlace = true } = {}) {
  const values = [];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  const where = [];
  if (p.from) {
    // Dates are the event's local midnight with offset: the first 10 characters are its local date
    const to = add(p.to);
    const from = add(p.from);
    where.push(`left(e.body->>'start', 10) <= ${to}`);
    where.push(`left(COALESCE(e.body->>'end', e.body->>'start'), 10) >= ${from}`);
    // A league with listed session dates: only on those days
    where.push(`(jsonb_typeof(e.body->'sessions') IS DISTINCT FROM 'array'
      OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(e.body->'sessions') s(d) WHERE s.d BETWEEN ${from} AND ${to}))`);
  }
  if (p.program) where.push(`e.program = ${add(p.program)}`);
  for (const w of p.words || []) {
    where.push(`concat_ws(' ', e.body->>'name', e.body->>'sku', e.body->'location'->>'city',
      e.body->'location'->>'venue', e.body->'location'->>'region') ILIKE ${add(`%${escapeLike(w)}%`)}`);
  }
  if (p.mine) {
    where.push(`EXISTS (SELECT 1 FROM re_event_teams t WHERE t.event_id = e.id AND t.team_number = ANY(${add(p.teams)}))`);
  }
  // The radius stays in the facet counts too: it isn't one of the area pickers
  if (p.near && p.within) where.push(`${distanceSql(p.near, add)} <= ${add(p.within)}`);
  if (withPlace) {
    if (p.country) where.push(`e.body->'location'->>'country' = ${add(p.country)}`);
    else if (p.area === 'NA') where.push(`e.body->'location'->>'country' = ANY(${add(NORTH_AMERICA)})`);
    if (p.region) where.push(`e.body->'location'->>'region' = ${add(p.region)}`);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', values };
}

function slimRow(r) {
  const b = r.body || {};
  const loc = b.location || {};
  return {
    id: r.id, sku: b.sku, name: b.name, matchType: r.program,
    start: b.start, end: b.end, startDate: r.start_date, endDate: r.end_date,
    city: loc.city || null, region: loc.region || null, country: loc.country || null, venue: loc.venue || null,
    level: b.level || null, seasonId: b.season?.id ?? null,
    divisionCount: (b.divisions || []).length,
    divisions: (b.divisions || []).map(d => ({ id: d.id, name: d.name })),   // the team-at-event page needs the division
    long: r.long,
    ...(Array.isArray(b.sessions) && { sessions: b.sessions }),
    ...(r.distance_km != null && { distanceKm: Math.round(Number(r.distance_km) * 10) / 10 }),
    teamCount: null,
  };
}

/**
 * Runs a parsed search. Returns { events, total, offset, limit, nextOffset }
 * and, with facets, { facets: { countries, regions } }.
 */
export async function searchEvents(pool, p) {
  const { sql: where, values } = buildWhere(p);
  const v = [...values];
  const add = (x) => { v.push(x); return `$${v.length}`; };
  const distance = p.near ? distanceSql(p.near, add) : 'NULL::float';
  let order;
  if (p.from) {
    order = p.near ? 'distance_km ASC NULLS LAST, long, start_date, name, id' : 'long, start_date, name, id';
  } else {
    const today = add(p.today);   // only added when used: Postgres rejects unused parameters
    order = `(end_date < ${today}), CASE WHEN end_date >= ${today} THEN start_date END ASC NULLS LAST, start_date DESC, name, id`;
  }
  const limit = add(p.limit);
  const offset = add(p.offset);
  const { rows } = await pool.query(`
    WITH ev AS (
      SELECT e.id, e.program, e.body, e.teams_synced_at,
             left(e.body->>'start', 10) AS start_date,
             left(COALESCE(e.body->>'end', e.body->>'start'), 10) AS end_date,
             COALESCE(e.end_at - e.start_at > interval '3 days', false) AS long,
             e.body->>'name' AS name,
             ${distance} AS distance_km
        FROM re_events e
        ${where}
    )
    SELECT ev.*, count(*) OVER () AS total
      FROM ev
     ORDER BY ${order}
     LIMIT ${limit} OFFSET ${offset}`, v);

  let total = rows.length ? Number(rows[0].total) : 0;
  if (!rows.length && p.offset > 0) {
    // Past the end (e.g. the list shrank between pages): the window count had no row to ride on
    ({ rows: [{ n: total }] } = await pool.query(`SELECT count(*)::int AS n FROM re_events e ${where}`, values));
  }
  const events = rows.map(slimRow);

  // Team counts (and my teams) for this page only; null when the event's teams were never synced
  const synced = rows.filter(r => r.teams_synced_at).map(r => r.id);
  if (synced.length) {
    const { rows: counts } = await pool.query(`
      SELECT event_id, count(*)::int AS n,
             array_agg(team_number ORDER BY team_number) FILTER (WHERE team_number = ANY($2)) AS mine
        FROM re_event_teams WHERE event_id = ANY($1) GROUP BY event_id`, [synced, p.teams || []]);
    const byId = new Map(counts.map(c => [c.event_id, c]));
    for (const e of events) {
      if (!synced.includes(e.id)) continue;
      const c = byId.get(e.id);
      e.teamCount = c?.n ?? 0;
      if (p.teams) e.myTeams = c?.mine || [];
    }
  }
  // Never-synced teams: unknown (null), not "none of my teams"
  if (p.teams) for (const e of events) if (e.myTeams === undefined) e.myTeams = null;

  const result = {
    events, total, offset: p.offset, limit: p.limit,
    nextOffset: p.offset + events.length < total ? p.offset + events.length : null,
  };

  if (p.facets) {
    // Countries for the same search without the place filters; states of the
    // chosen country (or of North America) for the state picker.
    const base = buildWhere(p, { withPlace: false });
    const and = (cond) => `${base.sql ? `${base.sql} AND` : 'WHERE'} ${cond}`;
    const { rows: countries } = await pool.query(`
      SELECT e.body->'location'->>'country' AS name, count(*)::int AS n
        FROM re_events e ${and(`e.body->'location'->>'country' IS NOT NULL`)}
       GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 100`, base.values);
    const scope = p.country ? [p.country] : (p.area === 'NA' ? NORTH_AMERICA : null);
    let regions = [];
    if (scope) {
      const bv = [...base.values, scope];
      ({ rows: regions } = await pool.query(`
        SELECT e.body->'location'->>'country' AS country, e.body->'location'->>'region' AS name, count(*)::int AS n
          FROM re_events e
          ${and(`e.body->'location'->>'country' = ANY($${bv.length}) AND e.body->'location'->>'region' IS NOT NULL`)}
         GROUP BY 1, 2 ORDER BY 2, 1 LIMIT 200`, bv));
    }
    result.facets = { countries, regions };
  }
  return result;
}

/**
 * A small in-memory cache of search results (the mirror changes at most once
 * a minute, event lists hourly). Entries live `ttlMs`; at most `max` kept.
 */
export function createSearchCache({ ttlMs = 5 * 60 * 1000, max = 300, now = Date.now } = {}) {
  const map = new Map();
  return {
    get(key) {
      const hit = map.get(key);
      if (!hit) return null;
      map.delete(key);
      if (hit.expiresAt <= now()) return null;
      map.set(key, hit);   // most recently used last: evicted last
      return hit.value;
    },
    set(key, value) {
      map.delete(key);
      map.set(key, { value, expiresAt: now() + ttlMs });
      while (map.size > max) map.delete(map.keys().next().value);
    },
    size: () => map.size,
  };
}
