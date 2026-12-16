// "My team": the team I'm following, kept in this browser (like favorites).
// Pure functions only (no React, no storage), so they can be unit tested with
// `node --test` (myTeam.test.ts).
//
// - One followed team per program (a family can follow 4010G in VEX IQ and
//   1234A in VRC): `default`.
// - Inside an event the followed team can be switched for that event only:
//   `byEvent[eventId]` (null = following no one there). The last pick also
//   becomes the program's default. The most recent MAX_EVENTS events are kept
//   (by `at`, an increasing counter: object keys that are numbers can't keep
//   their insertion order).
// - Teams for which "Add to favorites?" was answered "Not now":
//   `declinedFavorite`, so the question isn't asked again.

export type MyTeamProgram = 'VRC' | 'VEXIQ';
export const MY_TEAM_PROGRAMS: readonly MyTeamProgram[] = ['VRC', 'VEXIQ'];
export const STORAGE_KEY = 'vex-my-team';
export const MAX_EVENTS = 200;
const MAX_DECLINED = 500;

export interface FollowedTeam {
  number: string;   // upper case
  name: string;
}

export interface EventPick {
  program: MyTeamProgram;
  team: FollowedTeam | null;
  at: number;   // higher = picked more recently
  /**
   * The team picked here was unfollowed on the team page: no pick any more
   * (the program's team applies again), but the event page doesn't guess a
   * favorite here either. Always with team null.
   */
  cleared?: true;
}

export interface MyTeamStore {
  version: 1;
  default: Partial<Record<MyTeamProgram, FollowedTeam>>;
  byEvent: Record<string, EventPick>;
  declinedFavorite: string[];           // favKey(number, program)
}

export const emptyStore = (): MyTeamStore => ({ version: 1, default: {}, byEvent: {}, declinedFavorite: [] });

export const isProgram = (p: unknown): p is MyTeamProgram => p === 'VRC' || p === 'VEXIQ';
/** Number + program (the same number can be a different team in another program). Upper-cased, unlike FavoritesContext's key; the two are never compared. */
export const favKey = (number: string, program: string) => `${number.toUpperCase()}::${program}`;

const TEAM_NUMBER = /^[0-9A-Z]{1,8}$/;
const EVENT_ID = /^\d{1,9}$/;

/** byEvent without its oldest picks beyond MAX_EVENTS. */
function trimEvents(byEvent: Record<string, EventPick>): Record<string, EventPick> {
  const ids = Object.keys(byEvent);
  if (ids.length <= MAX_EVENTS) return byEvent;
  const keep = ids.sort((a, b) => byEvent[b].at - byEvent[a].at).slice(0, MAX_EVENTS);
  return Object.fromEntries(keep.map(id => [id, byEvent[id]]));
}

function cleanTeam(t: unknown): FollowedTeam | null {
  if (!t || typeof t !== 'object') return null;
  const { number, name } = t as Record<string, unknown>;
  if (typeof number !== 'string') return null;
  const n = number.trim().toUpperCase();
  if (!TEAM_NUMBER.test(n)) return null;
  return { number: n, name: typeof name === 'string' ? name.slice(0, 120) : '' };
}

/** The stored text as a store; anything unreadable is dropped, never thrown. */
export function parseStore(raw: string | null): MyTeamStore {
  const s = emptyStore();
  if (!raw) return s;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return s;
  }
  if (!data || typeof data !== 'object') return s;
  const d = data as Record<string, unknown>;
  if (d.default && typeof d.default === 'object') {
    for (const p of MY_TEAM_PROGRAMS) {
      const t = cleanTeam((d.default as Record<string, unknown>)[p]);
      if (t) s.default[p] = t;
    }
  }
  if (d.byEvent && typeof d.byEvent === 'object') {
    for (const [id, v] of Object.entries(d.byEvent as Record<string, unknown>)) {
      if (!EVENT_ID.test(id) || !v || typeof v !== 'object' || !isProgram((v as EventPick).program)) continue;
      const pick = v as Record<string, unknown>;
      const at = typeof pick.at === 'number' && Number.isFinite(pick.at) ? pick.at : 0;
      const team = cleanTeam(pick.team);
      s.byEvent[id] = { program: pick.program as MyTeamProgram, team, at, ...(pick.cleared === true && !team ? { cleared: true as const } : {}) };
    }
    s.byEvent = trimEvents(s.byEvent);
  }
  if (Array.isArray(d.declinedFavorite)) {
    s.declinedFavorite = [...new Set(d.declinedFavorite.filter((k): k is string => typeof k === 'string' && k.length <= 40))]
      .slice(-MAX_DECLINED);
  }
  return s;
}

/**
 * The team followed in a program: at an event, that event's pick if one was
 * made there (possibly no one), else the program's default.
 */
export function followedTeam(s: MyTeamStore, program: MyTeamProgram, eventId?: string | number): FollowedTeam | null {
  if (eventId !== undefined) {
    const pick = s.byEvent[String(eventId)];
    if (pick && pick.program === program && !pick.cleared) return pick.team;
  }
  return s.default[program] ?? null;
}

const sameTeam = (a: FollowedTeam | null | undefined, b: FollowedTeam | null | undefined) =>
  (a?.number ?? null) === (b?.number ?? null) && (a?.name ?? '') === (b?.name ?? '');

/**
 * Follow a team (or no one: null). Without an event it sets the program's
 * default. At an event it sets that event's pick and, for a team, the default
 * too (the last pick is followed at the next event). Returns the same store
 * when nothing changes.
 *
 * Stop following without an event (the team page) means everywhere: the
 * events where that team was picked lose that pick (marked `cleared`, so the
 * program's team applies there again but no favorite is guessed instead). Following another
 * team without an event leaves event picks alone (a choice made at an event
 * stays; the event's switcher changes it).
 */
export function follow(s: MyTeamStore, program: MyTeamProgram, team: FollowedTeam | null, eventId?: string | number): MyTeamStore {
  const t = team ? cleanTeam(team) : null;
  if (team && !t) return s;
  if (eventId === undefined && !t) {
    const old = s.default[program];
    if (!old) return s;
    const def = { ...s.default };
    delete def[program];
    const byEvent = Object.fromEntries(Object.entries(s.byEvent).map(([id, p]) =>
      [id, p.program === program && p.team?.number === old.number ? { program: p.program, team: null, at: p.at, cleared: true as const } : p]));
    return { ...s, default: def, byEvent };
  }
  let next = s;
  if (eventId !== undefined) {
    const id = String(eventId);
    if (!EVENT_ID.test(id)) return s;
    const cur = s.byEvent[id];
    const maxAt = Math.max(0, ...Object.values(s.byEvent).map(p => p.at));
    const isLatest = cur && cur.at === maxAt;
    if (!(cur && cur.program === program && !cur.cleared && sameTeam(cur.team, t) && isLatest)) {
      next = { ...next, byEvent: trimEvents({ ...s.byEvent, [id]: { program, team: t, at: maxAt + 1 } }) };
    }
    if (!t) return next;
  }
  if (sameTeam(next.default[program], t)) return next;
  const def = { ...next.default };
  if (t) def[program] = t;
  else delete def[program];
  return { ...next, default: def };
}

/** Remember "Not now" for adding this team to favorites. */
export function declineFavorite(s: MyTeamStore, number: string, program: MyTeamProgram): MyTeamStore {
  const key = favKey(number, program);
  if (s.declinedFavorite.includes(key)) return s;
  return { ...s, declinedFavorite: [...s.declinedFavorite, key].slice(-MAX_DECLINED) };
}

export const hasDeclinedFavorite = (s: MyTeamStore, number: string, program: string) =>
  s.declinedFavorite.includes(favKey(number, program));
