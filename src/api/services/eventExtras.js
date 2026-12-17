// src/api/services/eventExtras.js
//
// An event's own skills ranking and its awards, for the hub's Skills and
// Awards tabs (GET /api/events/:id/skills, /awards).
//
// Skills: RobotEvents /events/:id/skills, one list per event (skills are not
// per division), paged at 250. It has two rows per team that has made any
// attempt: driver and programming, each with the best score of that kind and
// the number of attempts, and both with the team's event skills rank
// (driver + programming, official tie-breaks; equal ranks happen). A kind not
// tried yet has a row with 0 attempts. Checked on 65927, 64727, 64956.
//   - Read through the shared cache: one call serves every viewer. Kept 5 min
//     on an event day (skills run all day, apart from matches), 30 min on
//     other days of a live event, and for good once the event is finished.
//     Nothing is asked before the event (upcoming: no skills yet).
//   - Calls for a live event come out of the live budget, from a small
//     allowance of their own and only while live results keep a reserve
//     (live.tryCharge): without room, the copy kept is served however old,
//     or 503 + Retry-After if there is none yet. One fetch per event at a time.
//   - The background sync's final sync of an event stores its skills for
//     good, so a finished event's skills cost no call when viewed.
//
// Awards: from the event mirror (re_event_awards, written by the background
// sync every 30 min while the event is live, and at its final sync). On an
// event day, a view finding them older than 10 min refreshes them in the
// background (one shared call, at most every 10 min per event, within the
// live budget, only while the sync writes the mirror; the next poll gets them). Events not in the mirror (earlier seasons) are read from
// the API through the cache. Only awards with a team winner are listed:
// RobotEvents lists every award before the ceremony, without winners.
import { FOREVER, MINUTE, HOUR } from './reClient.js';
import { eventPhase } from './reData.js';
import { isEventDay } from './live.js';

export const SKILLS_TTL = { eventDay: 5 * MINUTE, live: 30 * MINUTE };
export const AWARDS_REFRESH = 10 * MINUTE;

const KINDS = { driver: 'driver', programming: 'programming' };

/** One row per team: rank, team, total, best driver and programming scores with attempts. Sorted by rank. */
export function combineSkills(items) {
  const byTeam = new Map();
  for (const x of items || []) {
    const t = x?.team;
    const kind = KINDS[x?.type];
    if (!t?.name || !kind) continue;
    const key = t.id ?? String(t.name).toUpperCase();
    let r = byTeam.get(key);
    if (!r) {
      r = { rank: null, team: { id: t.id ?? null, number: t.name, grade: t.code ?? null }, total: 0,
        driver: { score: 0, attempts: 0 }, programming: { score: 0, attempts: 0 } };
      byTeam.set(key, r);
    }
    const score = Number(x.score) || 0;
    const attempts = Number(x.attempts) || 0;
    if (score > r[kind].score || (score === r[kind].score && attempts > r[kind].attempts)) r[kind] = { score, attempts };
    if (Number.isFinite(x.rank) && (r.rank == null || x.rank < r.rank)) r.rank = x.rank;
  }
  const rows = [...byTeam.values()];
  for (const r of rows) r.total = r.driver.score + r.programming.score;
  return rows.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || b.total - a.total
    || a.team.number.localeCompare(b.team.number, 'en', { numeric: true }));
}

/** How long an event's skills are kept: for good once finished, 5 min on an event day, else 30 min. */
export function skillsTtl(ev, now = Date.now()) {
  const phase = eventPhase(ev, now);
  if (phase === 'finished') return FOREVER;
  return phase === 'live' && isEventDay(ev, now) ? SKILLS_TTL.eventDay : SKILLS_TTL.live;
}

/** API awards (with teamWinners) → [{ id, title, order, qualifications, teams }], only those with a team winner. */
export function slimEventAwards(items) {
  return (items || [])
    .map(a => ({
      id: a.id, title: a.title ?? '', order: a.order ?? null, qualifications: a.qualifications || [],
      teams: (a.teamWinners || []).map(w => w?.team?.name).filter(Boolean).map(n => String(n).toUpperCase()),
    }))
    .filter(a => a.teams.length)
    .sort((x, y) => (x.order ?? Infinity) - (y.order ?? Infinity) || x.id - y.id);
}

/** Mirror rows (one per award and team) → the same shape as slimEventAwards. */
export function groupAwardRows(rows) {
  const byId = new Map();
  for (const r of rows) {
    if (r.award_id == null) continue;
    let a = byId.get(r.award_id);
    if (!a) {
      a = { id: r.award_id, title: r.title ?? '', order: r.award_order ?? null, qualifications: r.qualifications || [], teams: [] };
      byId.set(r.award_id, a);
    }
    if (r.team_number && !a.teams.includes(r.team_number)) a.teams.push(r.team_number);
  }
  return [...byId.values()].sort((x, y) => (x.order ?? Infinity) - (y.order ?? Infinity) || x.id - y.id);
}

/** Browser cache time (s) for an event's skills or awards. */
export function maxAgeFor(ev, now = Date.now()) {
  const phase = eventPhase(ev, now);
  if (phase === 'finished') return 3600;
  return phase === 'live' && isEventDay(ev, now) ? 60 : 300;
}

/** Thrown when a live event's skills or awards have no copy yet and the live budget has no room now. */
export class ExtrasBusyError extends Error {
  constructor() {
    super('Busy with live results, please try again in a moment');
    this.status = 503;
    this.retryAfter = 30;
  }
}

/**
 * @param client          shared VEX API client
 * @param db              () => pg Pool, or null (no mirror: awards from the API)
 * @param tryCharge       (calls) => boolean: room in the live budget for a live event's call (spent when true)
 * @param charge          (calls) => void: extra pages of a call already allowed
 * @param storeAwards     async (eventId, apiAwards) => void: write awards to the mirror (eventSync)
 * @param canStoreAwards  () => boolean: the mirror is being written (no refresh on view otherwise)
 */
export function createEventExtras({
  client, db = () => null, tryCharge = () => true, charge = () => {}, storeAwards = null,
  canStoreAwards = () => !!storeAwards, now = () => Date.now(),
}) {
  const counts = {
    skillsCalls: 0, awardsCalls: 0, staleServed: 0, busy: 0,
    awardsRefreshes: 0, awardsRefreshDeferred: 0, awardsRefreshErrors: 0, finalSkills: 0,
  };
  const lastAwardsRefresh = new Map();   // eventId -> ms
  const inflight = new Map();            // path -> promise of a live fetch
  const pages = (n) => Math.max(1, Math.ceil(n / 250));
  const skillsPath = (ev) => `/events/${ev.id}/skills`;
  const awardsPath = (ev) => `/events/${ev.id}/awards`;

  /**
   * { body, at } of a path read through the cache. For a live event a fetch
   * needs room in the live budget: without it, the copy kept is served
   * however old, or ExtrasBusyError if there is none. One fetch per path at a time.
   */
  async function read(path, { ttl, transform, phase, kind }) {
    const counted = (items) => {
      counts[kind] += pages(items.length);
      return transform(items);
    };
    if (phase !== 'live') {
      const body = await client.get(path, { all: true, ttl, transform: counted });
      return { body, at: client.fetchedAt(path, { all: true }) };
    }
    const kept = await client.peek(path, { all: true });
    if (kept && kept.expiresAt > now()) return { body: kept.body, at: kept.fetchedAt ?? null };
    if (inflight.has(path)) return inflight.get(path);
    if (!tryCharge(1)) {
      if (kept) {
        counts.staleServed++;
        return { body: kept.body, at: kept.fetchedAt ?? null };
      }
      counts.busy++;
      throw new ExtrasBusyError();
    }
    const work = client.get(path, {
      all: true, ttl, priority: 'live',
      transform: (items) => {
        if (pages(items.length) > 1) charge(pages(items.length) - 1);
        return counted(items);
      },
    }).then(body => ({ body, at: client.fetchedAt(path, { all: true }) }))
      .finally(() => inflight.delete(path));
    inflight.set(path, work);
    return work;
  }

  /** { teams, checkedAt } for an event (no call before the event). */
  async function skills(ev) {
    const t = now();
    const phase = eventPhase(ev, t);
    if (phase === 'upcoming') return { teams: [], checkedAt: null };
    const { body, at } = await read(skillsPath(ev), { ttl: skillsTtl(ev, t), transform: combineSkills, phase, kind: 'skillsCalls' });
    return { teams: body, checkedAt: at };
  }

  /** The final sync's copy of a finished event's skills, kept for good (background priority). */
  async function storeFinalSkills(ev) {
    const path = skillsPath(ev);
    const teams = combineSkills(await client.list(path, { priority: 'background' }));
    await client.prime(path, teams, FOREVER, { all: true, background: true });
    counts.finalSkills++;
    return teams;
  }

  function refreshAwardsLater(ev) {
    const t = now();
    if (!storeAwards || !canStoreAwards() || t - (lastAwardsRefresh.get(ev.id) ?? 0) < AWARDS_REFRESH) return;
    // No room in the live budget now: the next view tries again
    if (!tryCharge(1)) {
      counts.awardsRefreshDeferred++;
      return;
    }
    lastAwardsRefresh.set(ev.id, t);
    if (lastAwardsRefresh.size > 1000) lastAwardsRefresh.delete(lastAwardsRefresh.keys().next().value);
    counts.awardsRefreshes++;
    (async () => {
      const items = await client.list(awardsPath(ev), { priority: 'live' });
      if (pages(items.length) > 1) charge(pages(items.length) - 1);
      await storeAwards(ev.id, items);
    })().catch(err => {
      counts.awardsRefreshErrors++;
      console.warn(`[event-extras] awards refresh of ${ev.id} failed: ${err.message}`);
    });
  }

  /** { awards, syncedAt } for an event: from the mirror, else the API through the cache. */
  async function awards(ev) {
    const t = now();
    const phase = eventPhase(ev, t);
    const pool = db();
    if (pool) {
      const { rows } = await pool.query(`
        SELECT e.awards_synced_at, a.award_id, a.title, a.award_order, a.qualifications, a.team_number
          FROM re_events e LEFT JOIN re_event_awards a ON a.event_id = e.id
         WHERE e.id = $1
         ORDER BY a.award_order, a.award_id, a.team_number`, [ev.id]);
      const syncedAt = rows[0]?.awards_synced_at ?? null;
      if (syncedAt) {
        if (phase === 'live' && isEventDay(ev, t) && t - new Date(syncedAt).getTime() > AWARDS_REFRESH) refreshAwardsLater(ev);
        return { awards: groupAwardRows(rows), syncedAt: new Date(syncedAt).toISOString() };
      }
    }
    if (phase === 'upcoming') return { awards: [], syncedAt: null };
    const ttl = phase === 'finished' ? FOREVER : phase === 'live' && isEventDay(ev, t) ? AWARDS_REFRESH : HOUR;
    const { body, at } = await read(awardsPath(ev), { ttl, transform: slimEventAwards, phase, kind: 'awardsCalls' });
    return { awards: body, syncedAt: at ? new Date(at).toISOString() : null };
  }

  return { skills, awards, storeFinalSkills, stats: () => ({ ...counts }) };
}
