// VEX API data the pages need, read through the shared cached client.
//
// How long each kind of answer is kept follows from whether it can still
// change: a finished event's matches, rankings, teams and details never change
// again and are kept for good (in Postgres); a live event's matches are only
// kept for a minute.
import { re as defaultClient, FOREVER, MINUTE, HOUR, DAY } from './reClient.js';

export const PROGRAM_IDS = { VRC: 1, VEXIQ: 41, VEXU: 4 };

// An event counts as finished (results final) this long after it ends.
const FINAL_AFTER_END = 3 * DAY;

/** 'finished' | 'live' | 'upcoming' for an event { start, end }. */
export function eventPhase(event, now = Date.now()) {
  const start = Date.parse(event?.start) || 0;
  const end = Date.parse(event?.end) || start;
  if (now > end + FINAL_AFTER_END) return 'finished';
  if (now >= start - DAY) return 'live';
  return 'upcoming';
}

const ttlByPhase = (finished, live, upcoming) => (event) => {
  const phase = eventPhase(event);
  return phase === 'finished' ? finished : phase === 'live' ? live : upcoming;
};
const EVENT_TTL = ttlByPhase(FOREVER, HOUR, HOUR);
const RESULTS_TTL = ttlByPhase(FOREVER, MINUTE, 10 * MINUTE);   // matches, rankings
const EVENT_TEAMS_TTL = ttlByPhase(FOREVER, 5 * MINUTE, 30 * MINUTE);

/** { lat, lon } when the API gives real coordinates, else null. */
function coordinates(c) {
  const lat = Number(c?.lat);
  const lon = Number(c?.lon);
  if (c?.lat == null || c?.lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  return { lat, lon };
}

/**
 * Session dates of an event longer than 3 days (a league), from the keys of
 * `locations`, when it lists at least two. Multi-day tournaments list only
 * their start date there, so with fewer than two the event counts as running
 * every day from start to end.
 */
export function sessionDates(e) {
  const start = Date.parse(e?.start);
  const end = Date.parse(e?.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start <= 3 * DAY) return null;
  const dates = [...new Set(Object.keys(e.locations || {}).map(k => k.slice(0, 10)))]
    .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return dates.length >= 2 ? dates : null;
}

// Version of the fields slimEvent keeps. The event sync stores slimEvent
// output (re_events.body) and lists a season again when it was stored with an
// older version: bump this when adding a field the stored events should get.
// 2: location.coordinates and league sessions.
export const EVENT_SHAPE = 2;

// Version of the rule that keeps one copy per match (uniqueMatches). The event
// sync fetches a finished league again when its results were stored under an
// older version (eventSync.js ensureSchema).
// 2: keeps every session of a league (before, only the latest of each number).
export const RESULTS_SHAPE = 2;

export function slimEvent(e) {
  if (!e) return null;
  const coords = e.location ? coordinates(e.location.coordinates) : null;
  const sessions = sessionDates(e);
  return {
    id: e.id, sku: e.sku, name: e.name, start: e.start, end: e.end,
    season: e.season ? { id: e.season.id, name: e.season.name } : null,
    program: e.program ? { id: e.program.id, code: e.program.code } : null,
    location: e.location ? {
      venue: e.location.venue, city: e.location.city, region: e.location.region, country: e.location.country,
      ...(coords && { coordinates: coords }),
    } : {},
    divisions: (e.divisions || []).map(d => ({ id: d.id, name: d.name })),
    level: e.level, event_type: e.event_type,
    ...(sessions && { sessions }),
  };
}

/**
 * Whether a match has been played: scored, or with a score entered (the API
 * sometimes leaves scored false). A match in progress (started, 0-0) is not.
 */
export function isScoredMatch(m) {
  return !!m && (m.scored === true || (m.alliances || []).some(a => a.score > 0));
}

/** RobotEvents round 1: practice matches (named "Practice #3"). */
export const isPractice = (m) => m.round === 1;

/**
 * A match's stable key: round-instance-number. RobotEvents match IDs are not
 * stable: at some events every match is re-created (new IDs) with each result
 * upload (seen at 64956, 2026-12-16). Not unique in a league: its numbers start
 * again at 1 every session (see sameMatch).
 */
export const matchKey = (m) => `${m.round}-${m.instance}-${m.matchnum}`;

const SESSION_APART = 12 * HOUR;

const matchTime = (m) => {
  const t = Date.parse(m.scheduled ?? m.started);
  return Number.isFinite(t) ? t : null;
};
const matchTeams = (m) => (m.alliances || [])
  .flatMap(a => (a.teams || []).map(t => t.team?.name)).filter(Boolean).sort().join(' ');

/**
 * Whether two matches with the same key are copies of one match, rather than
 * the same number in two sessions of a league. Copies have the same teams and
 * about the same time; if a team was swapped in between, exactly the same time.
 * (The frontend's lib/live.ts has the same rule: change both.)
 */
export function sameMatch(a, b) {
  if (a.id != null && a.id === b.id) return true;
  const ta = matchTime(a), tb = matchTime(b);
  const x = matchTeams(a), y = matchTeams(b);
  if (!x || !y || x === y) return ta == null || tb == null || Math.abs(ta - tb) < SESSION_APART;
  return ta != null && ta === tb;
}

/**
 * One copy per match. Big divisions come in pages of 250, so matches
 * re-created between two page requests can arrive twice (or not at all).
 * Keeps the scored copy, else the newer (higher ID) one; order is kept.
 * Every session of a league keeps its matches, though their keys repeat.
 */
export function uniqueMatches(matches) {
  const byKey = new Map();   // key -> the best copy of each match with that key
  let kept = 0;
  for (const m of matches) {
    const k = matchKey(m);
    const found = byKey.get(k);
    const i = found ? found.findIndex(o => sameMatch(o, m)) : -1;
    if (i < 0) {
      if (found) found.push(m); else byKey.set(k, [m]);
      kept++;
      continue;
    }
    const s = isScoredMatch(m), cs = isScoredMatch(found[i]);
    if ((s && !cs) || (s === cs && m.id > found[i].id)) found[i] = m;
  }
  if (kept === matches.length) return matches;
  const keep = new Set([...byKey.values()].flat());
  return matches.filter(m => keep.has(m));
}

function slimMatch(m) {
  return {
    id: m.id, name: m.name, round: m.round, instance: m.instance, matchnum: m.matchnum,
    scheduled: m.scheduled, started: m.started, field: m.field, scored: m.scored,
    alliances: (m.alliances || []).map(a => ({
      color: a.color, score: a.score,
      teams: (a.teams || []).map(t => ({ team: t.team ? { id: t.team.id, name: t.team.name } : null, sitting: t.sitting })),
    })),
  };
}

const slimRanking = (r) => ({
  rank: r.rank, team: r.team ? { id: r.team.id, name: r.team.name } : null,
  wins: r.wins, losses: r.losses, ties: r.ties, wp: r.wp, ap: r.ap, sp: r.sp,
  high_score: r.high_score, average_points: r.average_points, total_points: r.total_points,
});

const slimEventTeam = (t) => ({
  id: t.id, number: t.number, team_name: t.team_name, organization: t.organization, grade: t.grade,
});

const slimAward = (a) => ({
  id: a.id, title: a.title, qualifications: a.qualifications || [], order: a.order,
  event: a.event ? { id: a.event.id, name: a.event.name } : null,
});

export function createReData(client = defaultClient) {
  // The event mirror (mirror.js), asked first when attached. A null answer or
  // an error falls back to the API.
  let mirror = null;
  async function fromMirror(name, ...args) {
    if (!mirror) return null;
    try {
      return await mirror[name](...args);
    } catch (err) {
      console.warn(`[re-data] mirror ${name} failed, using the VEX API: ${err.message}`);
      return null;
    }
  }

  /** RobotEvents team { id, number } for a team number, or null if unknown. */
  async function teamByNumber(teamNumber, matchType) {
    const local = await fromMirror('teamByNumber', teamNumber, matchType);
    if (local) return local;
    const programId = PROGRAM_IDS[matchType] || 1;
    const number = String(teamNumber).toUpperCase();
    return client.get(`/teams?number[]=${encodeURIComponent(number)}&program[]=${programId}`, {
      transform: (d) => (d.data?.[0] ? { id: d.data[0].id, number: d.data[0].number } : null),
      // A team number keeps its ID; unknown numbers may be registered later.
      ttl: (team) => (team ? 30 * DAY : HOUR),
    });
  }

  async function event(eventId) {
    const local = await fromMirror('event', eventId);
    if (local) return local;
    return client.get(`/events/${encodeURIComponent(eventId)}`, { transform: slimEvent, ttl: EVENT_TTL });
  }

  /** Events of a team in a season, sorted by start. Also caches each event. */
  async function teamEvents(teamId, seasonId, { isCurrentSeason }) {
    const local = await fromMirror('teamEvents', teamId, seasonId);
    if (local) return local;
    const events = await client.get(`/teams/${teamId}/events?season[]=${seasonId}`, {
      all: true,
      transform: (items) => items.map(slimEvent),
      ttl: isCurrentSeason ? 10 * MINUTE : 7 * DAY,
    });
    await Promise.all(events.map(e => client.prime(`/events/${e.id}`, e, EVENT_TTL(e))));
    return events;
  }

  async function divisionMatches(eventId, divisionId, { priority = 'user' } = {}) {
    const ev = await event(eventId);
    return client.get(`/events/${encodeURIComponent(eventId)}/divisions/${encodeURIComponent(divisionId)}/matches`, {
      all: true,
      transform: (items) => uniqueMatches(items.map(slimMatch)),
      ttl: () => RESULTS_TTL(ev),
      priority,
    });
  }

  async function divisionRankings(eventId, divisionId) {
    const ev = await event(eventId);
    return client.get(`/events/${encodeURIComponent(eventId)}/divisions/${encodeURIComponent(divisionId)}/rankings`, {
      all: true,
      transform: (items) => items.map(slimRanking),
      ttl: () => RESULTS_TTL(ev),
    });
  }

  /**
   * Teams of an event and when that list was fetched (ISO, or null if unknown):
   * from the event mirror when its copy is recent enough, else the VEX API.
   */
  async function eventTeamsWithTime(eventId) {
    const local = await fromMirror('eventTeams', eventId);
    if (local) return { teams: local.teams, updatedAt: local.syncedAt };
    const ev = await event(eventId);
    const path = `/events/${encodeURIComponent(eventId)}/teams`;
    const teams = await client.get(path, {
      all: true,
      transform: (items) => items.map(slimEventTeam),
      ttl: () => EVENT_TEAMS_TTL(ev),
    });
    const at = client.fetchedAt(path, { all: true });
    return { teams, updatedAt: at ? new Date(at).toISOString() : null };
  }

  async function eventTeams(eventId) {
    return (await eventTeamsWithTime(eventId)).teams;
  }

  /** Every award of a team in a season (one call instead of one per event). */
  async function teamSeasonAwards(teamId, seasonId, { isCurrentSeason }) {
    const local = await fromMirror('teamSeasonAwards', teamId, seasonId);
    if (local) return local;
    return client.get(`/teams/${teamId}/awards?season[]=${seasonId}`, {
      all: true,
      transform: (items) => items.map(slimAward),
      ttl: isCurrentSeason ? 15 * MINUTE : 7 * DAY,
    });
  }

  /** Seasons of a program, most recent first: [{ id, name, start, end }]. */
  function programSeasons(matchType) {
    const programId = PROGRAM_IDS[matchType] || 1;
    return client.get(`/seasons?program[]=${programId}`, {
      all: true,
      transform: (items) => items
        .map(s => ({ id: s.id, name: s.name, start: s.start, end: s.end }))
        .sort((a, b) => new Date(b.start).getTime() - new Date(a.start).getTime()),
      ttl: DAY,
    });
  }

  function programs() {
    return client.get('/programs', {
      transform: (d) => (d.data || []).map(p => ({ id: p.id, name: p.name, abbr: p.abbr, code: p.code })),
      ttl: 7 * DAY,
    });
  }

  // ---- background sync ----
  // Fetch fresh copies (never from the cache) at background priority and store
  // them under the same keys, shapes and lifetimes the reads above use, so a
  // page finds them in the cache.
  const BG = { priority: 'background' };
  const STORE = { all: true, background: true };

  /** Every event of a season, slimmed (the sync keeps them in re_events). */
  async function refreshSeasonEvents(seasonId) {
    return (await client.list(`/events?season[]=${encodeURIComponent(seasonId)}`, BG)).map(slimEvent);
  }

  /** Events with the given SKUs (slim; unknown SKUs are left out). */
  async function eventsBySku(skus) {
    if (!skus.length) return [];
    const query = skus.map(s => `sku[]=${encodeURIComponent(s)}`).join('&');
    return (await client.list(`/events?${query}`, BG)).map(slimEvent);
  }

  /** Teams of an event (slim). `ev` is the event's slim details. */
  async function refreshEventTeams(ev) {
    const teams = (await client.list(`/events/${ev.id}/teams`, BG)).map(slimEventTeam);
    await client.prime(`/events/${ev.id}/teams`, teams, EVENT_TEAMS_TTL(ev), STORE);
    return teams;
  }

  /** Rankings and matches of one division of an event (slim). */
  async function refreshDivisionResults(ev, divisionId) {
    const base = `/events/${ev.id}/divisions/${encodeURIComponent(divisionId)}`;
    const rankings = (await client.list(`${base}/rankings`, BG)).map(slimRanking);
    await client.prime(`${base}/rankings`, rankings, RESULTS_TTL(ev), STORE);
    const matches = uniqueMatches((await client.list(`${base}/matches`, BG)).map(slimMatch));
    await client.prime(`${base}/matches`, matches, RESULTS_TTL(ev), STORE);
    return { rankings, matches };
  }

  /** Awards of an event as the API gives them (with teamWinners). */
  function refreshEventAwards(ev) {
    return client.list(`/events/${ev.id}/awards`, BG);
  }

  // ---- live results (live.js) ----
  // Fresh copies (never from the cache) at live priority, stored under the
  // keys the pages read, so the team matches and rankings pages get them too.
  const LIVE = { priority: 'live' };
  const divisionPath = (ev, divisionId) => `/events/${ev.id}/divisions/${encodeURIComponent(divisionId)}`;

  async function liveDivisionMatches(ev, divisionId) {
    const path = `${divisionPath(ev, divisionId)}/matches`;
    const matches = uniqueMatches((await client.list(path, LIVE)).map(slimMatch));
    await client.prime(path, matches, RESULTS_TTL(ev), { all: true, fresh: true });
    return matches;
  }

  async function liveDivisionRankings(ev, divisionId) {
    const path = `${divisionPath(ev, divisionId)}/rankings`;
    const rankings = (await client.list(path, LIVE)).map(slimRanking);
    await client.prime(path, rankings, RESULTS_TTL(ev), { all: true, fresh: true });
    return rankings;
  }

  return {
    teamByNumber, event, teamEvents, divisionMatches, divisionRankings, eventTeams, eventTeamsWithTime, teamSeasonAwards, programSeasons, programs,
    refreshSeasonEvents, refreshEventTeams, refreshDivisionResults, refreshEventAwards, eventsBySku,
    liveDivisionMatches, liveDivisionRankings,
    attachMirror(m) { mirror = m; },
  };
}

export const reData = createReData();
