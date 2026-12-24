// The event hub (/matches/[eventId]): one page per event with tabs. What the
// URL asks for (tab, team, division, way back), links into the hub, the
// default tab and who is followed there. Pure functions only, unit tested
// with `node --test` (eventHub.test.ts).

import { isDateKey } from './matches.ts';
import type { FollowedTeam } from './myTeam.ts';
import type { EventRanking, Team } from '@/types/skills';

export type HubTab = 'live' | 'skills' | 'awards' | 'teams' | 'team' | 'scouting';
export const HUB_TABS: readonly { id: HubTab; label: string }[] = [
  { id: 'live', label: 'Live' },
  { id: 'skills', label: 'Skills' },
  { id: 'awards', label: 'Awards' },
  { id: 'teams', label: 'Teams' },
  { id: 'team', label: 'My team' },
  { id: 'scouting', label: 'Scouting' },
];

/** `division` value for every team of a multi-division event */
export const ALL_DIVISIONS = 0;

export interface HubParams {
  match?: string; // Live matchKey (round-instance-matchnum) within the linked division
  tab: HubTab | null;          // null: the default tab
  team: string | null;         // a team to view (a shared link); null: the followed team
  division: number | null;     // null: the viewed team's division (multi-division events); ALL_DIVISIONS: all
  returnUrl: string | null;    // where Back goes (a page of this site)
}

const TEAM_NUMBER = /^[0-9A-Z]{1,8}$/;
const ID = /^\d{1,9}$/;

/**
 * A way back inside this site only: a path such as "/matches?q=cup", never
 * another site ("//evil.com", "/\evil.com", "https://…") or a script URL.
 */
export function safeReturnUrl(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 500 || raw[0] !== '/' || raw[1] === '/' || raw[1] === '\\') return null;
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  return raw;
}

export function parseHubParams(sp: URLSearchParams): HubParams {
  const tab = sp.get('tab');
  const match = sp.get('match') ?? '';
  const team = (sp.get('team') ?? '').trim().toUpperCase();
  const division = sp.get('division') ?? '';
  return {
    ...(tab === 'live' && /^\d{1,9}-\d{1,9}-\d{1,9}(-\d{1,3})?$/.test(match) ? { match } : {}),
    tab: HUB_TABS.some(t => t.id === tab) ? tab as HubTab : null,
    team: TEAM_NUMBER.test(team) ? team : null,
    division: ID.test(division) ? Number(division) : null,
    returnUrl: safeReturnUrl(sp.get('returnUrl')),
  };
}

/** A link to the hub; only what is given goes in the URL. */
export function hubHref(eventId: string | number, p: Partial<HubParams> = {}): string {
  const sp = new URLSearchParams();
  if (p.tab) sp.set('tab', p.tab);
  if (p.tab === 'live' && p.match) sp.set('match', p.match);
  if (p.team) sp.set('team', p.team.toUpperCase());
  if (p.division != null) sp.set('division', String(p.division));
  const back = safeReturnUrl(p.returnUrl);
  if (back) sp.set('returnUrl', back);
  const q = sp.toString();
  return `/matches/${eventId}${q ? `?${q}` : ''}`;
}

/**
 * The tab shown when the link names none: before the event's first day the
 * Teams tab (who is coming); from that day on (and after the event) Live, or
 * My team when the link names a team (a team page's or a team chip's link:
 * that team's matches). With the Live tab turned off: My team from the first
 * day when there is a team to show, else Teams. `startDate` is the event's
 * local start date (YYYY-MM-DD).
 */
export function defaultTab(startDate: string, today: string, hasTeam: boolean, liveOn = true, teamLink = false): HubTab {
  const started = isDateKey(startDate) && isDateKey(today) && today >= startDate;
  if (!started) return 'teams';
  if (teamLink) return 'team';
  return liveOn ? 'live' : hasTeam ? 'team' : 'teams';
}

/**
 * The hub's tabs: without Live when it is turned off; Skills and Awards only
 * once the event has them (or when they are the tab shown, from a link).
 * Once the event is over (`over`: the day after its last day) Live is named
 * Results; its id (and `tab=live` in links) stays.
 */
export const hubTabs = (liveOn: boolean, has: { skills?: boolean; awards?: boolean } = {}, current: HubTab | null = null, over = false) =>
  HUB_TABS.filter(t => (t.id === 'live' ? liveOn
    : t.id === 'skills' ? has.skills || current === 'skills'
    : t.id === 'awards' ? has.awards || current === 'awards'
    : true))
    .map(t => (t.id === 'live' && over ? { ...t, label: 'Results' } : t));

/** The event's local date from its start (e.g. "2026-12-18T00:00:00-05:00"). */
export const localDate = (iso: string | null | undefined) => (iso && isDateKey(iso.slice(0, 10)) ? iso.slice(0, 10) : '');

export interface HubFollowInput {
  /** The pick made at this event: a team, null (no one), or undefined (no pick made here) */
  pick: FollowedTeam | null | undefined;
  /** The program's followed team (the last pick anywhere) */
  def: FollowedTeam | null;
  /** My favorites in this event's program */
  favorites: FollowedTeam[];
  /** Upper-cased numbers of the event's teams; null while unknown (loading or failed) */
  attending: ReadonlySet<string> | null;
  /** False where my pick here was unfollowed: no favorite is guessed then */
  guessFavorite?: boolean;
}

/**
 * Who is followed at this event: the pick made here (possibly no one); else
 * the program's team if it attends; else the only one of my favorites that
 * attends. While the event's teams are unknown, the program's team.
 * Nothing is saved by this: only a pick in the hub's switcher is.
 */
export function hubFollowed({ pick, def, favorites, attending, guessFavorite = true }: HubFollowInput): FollowedTeam | null {
  if (pick !== undefined) return pick;
  if (!attending) return def;
  if (def && attending.has(def.number)) return def;
  if (!guessFavorite) return null;
  const here = favorites.filter(f => attending.has(f.number.toUpperCase()));
  return here.length === 1 ? { number: here[0].number.toUpperCase(), name: here[0].name } : null;
}

/** My teams at this event, the followed one first, then favorites by number. */
export function myTeamsHere(followed: FollowedTeam | null, favorites: FollowedTeam[], attending: ReadonlySet<string> | null): FollowedTeam[] {
  if (!attending) return [];
  const out = new Map<string, FollowedTeam>();
  if (followed && attending.has(followed.number)) out.set(followed.number, followed);
  [...favorites]
    .map(f => ({ number: f.number.toUpperCase(), name: f.name }))
    .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }))
    .forEach(f => { if (attending.has(f.number) && !out.has(f.number)) out.set(f.number, f); });
  return [...out.values()];
}

/** The event's teams matching a search by number or name (number matches first), at most `limit`. */
export function searchTeams(teams: readonly EventRanking[], query: string, limit = 50): EventRanking[] {
  const q = query.trim().toLowerCase();
  const byNumber = (a: EventRanking, b: EventRanking) => a.teamNumber.localeCompare(b.teamNumber, undefined, { numeric: true });
  if (!q) return [...teams].sort(byNumber).slice(0, limit);
  const starts = teams.filter(t => t.teamNumber.toLowerCase().startsWith(q)).sort(byNumber);
  const rest = teams.filter(t => !t.teamNumber.toLowerCase().startsWith(q)
    && (t.teamNumber.toLowerCase().includes(q) || (t.teamName ?? '').toLowerCase().includes(q))).sort(byNumber);
  return [...starts, ...rest].slice(0, limit);
}

/** An event's team as a favorite (the favorites list stores the search page's team shape). */
export function rankingToTeam(r: EventRanking, matchType: string): Team {
  return {
    teamNumber: r.teamNumber, teamName: r.teamName ?? '', organization: r.organization ?? '',
    eventRegion: r.region ?? '', city: '', country: r.country ?? '', countryRegion: r.region ?? '',
    grade: r.grade ?? null, rank: r.worldRank ?? null, score: r.combinedScore ?? null,
    autonomousSkills: r.autonomousSkills ?? null, driverSkills: r.driverSkills ?? null,
    highestAutonomousSkills: r.highestAutonomousSkills ?? null, highestDriverSkills: r.highestDriverSkills ?? null,
    highestAutonomousTimestamp: null, highestDriverTimestamp: null,
    highestAutonomousStopTime: null, highestDriverStopTime: null,
    matchType,
  };
}

type Query = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
/** A route segment may arrive still percent-encoded */
const decodeSafe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * Where an old event link goes in the hub (bookmarks, shared links, the guide):
 * - /event-rankings/[id]?highlightTeam=&divisionId=&returnUrl=  → Teams tab
 * - /scout/[id]?returnUrl=                                        → Scouting tab
 * - /team/[n]/event/[id]?divisionId=                              → My team tab, team n
 * The event's name, program, season and dates are no longer needed in the URL.
 * A malformed event ID goes to the Matches list.
 */
export function legacyHubHref(kind: 'rankings' | 'scout' | 'team', eventId: string, q: Query, teamNumber?: string): string {
  if (!ID.test(eventId)) return '/matches';
  const division = first(q.divisionId) ?? '';
  const team = decodeSafe((kind === 'team' ? teamNumber : kind === 'rankings' ? first(q.highlightTeam) : null) ?? '').trim().toUpperCase();
  return hubHref(eventId, {
    tab: kind === 'rankings' ? 'teams' : kind === 'scout' ? 'scouting' : 'team',
    team: TEAM_NUMBER.test(team) ? team : null,
    division: ID.test(division) ? Number(division) : null,
    returnUrl: safeReturnUrl(first(q.returnUrl)) ?? legacyBack(kind, team, q),
  });
}

// Where the old page's Back went when the link carried no returnUrl: the
// scouted events list, or the team's page (same program and season)
function legacyBack(kind: 'rankings' | 'scout' | 'team', team: string, q: Query): string | null {
  if (kind === 'scout') return '/scout';
  if (kind !== 'team' || !TEAM_NUMBER.test(team)) return null;
  const matchType = first(q.matchType);
  const season = first(q.season) ?? '';
  const sp = new URLSearchParams({
    ...(matchType === 'VRC' || matchType === 'VEXIQ' ? { matchType } : {}),
    ...(ID.test(season) ? { season } : {}),
  }).toString();
  return `/team/${team}${sp ? `?${sp}` : ''}`;
}
