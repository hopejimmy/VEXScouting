// The Matches list (/matches): date ranges, URL state, the GET /api/events query,
// and how a row reads (dates, status, distance). Pure, so it is unit-tested.

export type Range = 'today' | 'weekend' | 'next14' | 'last14' | 'date' | 'any';
export type ProgramFilter = 'all' | 'VRC' | 'VEXIQ';

export const RANGES: { id: Range; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'weekend', label: 'This weekend' },
  { id: 'next14', label: 'Next 14 days' },
  { id: 'last14', label: 'Last 14 days' },
  { id: 'date', label: 'Pick a date' },
  { id: 'any', label: 'Any date' },
];

/** What the page shows; kept in the URL (except the area, which the browser remembers). */
export interface MatchesState {
  range: Range;
  date: string | null;      // for range 'date'
  q: string;
  program: ProgramFilter;
  mine: boolean;            // only events with my teams
}

/** Area filter; remembered in the browser once the user picks one. */
export interface AreaChoice { area: 'NA' | 'all'; country: string | null; region: string | null }
export const AREA_KEY = 'vex-matches-area';
export const NEAR_KEY = 'vex-matches-near';   // '1' = use my position, '0' = don't (the position itself is never stored)
export const RADIUS_KEY = 'vex-matches-radius';
export const RADII = [100, 250, 500, 1000] as const;   // km: Near me only lists dated events this close
export const DEFAULT_RADIUS = 250;
export const MY_TEAMS_DAYS = 14;
export const MAX_TEAMS = 100;                  // the API's limit for teams=
export const MAX_QUERY = 60;                   // the API's limits for q=: characters, words
export const MAX_WORDS = 6;
export const MAX_OFFSET = 1000;                // the API's deepest page start

/** Search text the API accepts: at most 60 characters and 6 words, one of them with 2+ letters or digits. */
export function searchable(text: string): boolean {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t || t.length > MAX_QUERY) return false;
  const words = t.split(' ');
  return words.length <= MAX_WORDS && words.some(w => (w.match(/[\p{L}\p{N}]/gu) || []).length >= 2);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 24 * 60 * 60 * 1000;

/** The user's local calendar date, YYYY-MM-DD. */
export function localDateKey(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const keyTime = (key: string) => Date.parse(`${key}T00:00:00Z`);
export function isDateKey(s: unknown): s is string {
  return typeof s === 'string' && DATE.test(s) && !Number.isNaN(keyTime(s)) && new Date(keyTime(s)).toISOString().startsWith(s);
}
export const addDays = (key: string, n: number) => new Date(keyTime(key) + n * DAY).toISOString().slice(0, 10);
const weekday = (key: string) => new Date(keyTime(key)).getUTCDay();   // 0 = Sunday

/** Saturday and Sunday of this weekend: the coming one on a weekday, the current one on Sat / Sun. */
export function weekend(today: string): { from: string; to: string } {
  const d = weekday(today);
  const sat = d === 6 ? today : d === 0 ? addDays(today, -1) : addDays(today, 6 - d);
  return { from: sat, to: addDays(sat, 1) };
}

/** The dates a range covers: one day, a span, or none ('any'). */
export function rangeDates(range: Range, today: string, date: string | null): { from: string; to: string } | null {
  switch (range) {
    case 'today': return { from: today, to: today };
    case 'weekend': return weekend(today);
    case 'next14': return { from: today, to: addDays(today, MY_TEAMS_DAYS - 1) };
    case 'last14': return { from: addDays(today, -(MY_TEAMS_DAYS - 1)), to: today };
    case 'date': return isDateKey(date) ? { from: date, to: date } : { from: today, to: today };
    case 'any': return null;
  }
}

/**
 * Reads the page state from the URL. Without a range: Today, or Any date when
 * searching text or only my teams (a name search shouldn't stop at today).
 */
export function parseMatchesParams(sp: URLSearchParams, defaultProgram: ProgramFilter = 'all'): MatchesState {
  const raw = (sp.get('q') || '').trim().replace(/\s+/g, ' ');
  const q = searchable(raw) ? raw : '';   // e.g. a hand-edited link: ignored rather than a failed search
  const mine = sp.get('mine') === '1';
  const r = sp.get('range');
  const date = isDateKey(sp.get('date')) ? sp.get('date') : null;
  let range: Range = RANGES.some(x => x.id === r) ? (r as Range) : (q.trim() || mine ? 'any' : 'today');
  if (range === 'date' && !date) range = 'today';
  // The API needs a date, text or my teams
  if (range === 'any' && !q.trim() && !mine) range = 'today';
  const p = sp.get('program');
  const program: ProgramFilter = p === 'VRC' || p === 'VEXIQ' || p === 'all' ? p : defaultProgram;
  return { range, date, q, program, mine };
}

/**
 * "Only my teams" needs teams saved on this device (a shared link may have none):
 * without them it is off, and Any date falls back to Today.
 */
export function normalizeState(s: MatchesState, hasTeams: boolean): MatchesState {
  if (!s.mine || hasTeams) return s;
  return { ...s, mine: false, range: s.range === 'any' && !s.q.trim() ? 'today' : s.range };
}

/** The range after a change of search text or "only my teams": a search from Today looks at any date, and back. */
export function rangeFor(prev: MatchesState, next: { q: string; mine: boolean }): Range {
  const narrowed = !!next.q.trim() || next.mine;
  const wasNarrowed = !!prev.q.trim() || prev.mine;
  if (narrowed && !wasNarrowed && prev.range === 'today') return 'any';
  if (!narrowed && prev.range === 'any') return 'today';
  return prev.range;
}

/** The URL for a state; defaults are left out so links stay short. */
export function matchesUrl(s: MatchesState, defaultProgram: ProgramFilter = 'all'): string {
  const sp = new URLSearchParams();
  const q = s.q.trim();
  const implied: Range = q || s.mine ? 'any' : 'today';
  if (s.range !== implied) sp.set('range', s.range);
  if (s.range === 'date' && s.date) sp.set('date', s.date);
  if (q) sp.set('q', q);
  if (s.program !== defaultProgram) sp.set('program', s.program);
  if (s.mine) sp.set('mine', '1');
  const qs = sp.toString();
  return qs ? `/matches?${qs}` : '/matches';
}

/** A remembered Near me radius; anything else is the default. */
export function parseRadius(raw: string | null): number {
  const n = Number(raw);
  return (RADII as readonly number[]).includes(n) ? n : DEFAULT_RADIUS;
}

/** The next wider radius, or null at the widest. */
export function widerRadius(km: number): number | null {
  return RADII.find(r => r > km) ?? null;
}

/** Reads the remembered area; anything unreadable is "not chosen" (null). */
export function parseArea(raw: string | null): AreaChoice | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || (v.area !== 'NA' && v.area !== 'all')) return null;
    const str = (x: unknown) => (typeof x === 'string' && x.length > 0 && x.length <= 60 ? x : null);
    const country = str(v.country);
    return { area: v.area, country, region: country || v.area === 'NA' ? str(v.region) : null };
  } catch {
    return null;
  }
}

export interface MyTeamRef { number: string; program: string }

/** My teams for teams=: followed teams first, then favorites; upper-cased, no repeats, at most 100. */
export function myTeamNumbers(teams: MyTeamRef[]): string[] {
  return [...new Set(teams.map(t => t.number.trim().toUpperCase()).filter(Boolean))].slice(0, MAX_TEAMS);
}

/** Of a row's myTeams, the ones that are mine in that event's program (a number can exist in both). */
export function myTeamsAt(row: { matchType: string; myTeams?: string[] | null }, mine: MyTeamRef[]): string[] {
  if (!row.myTeams?.length) return [];
  const set = new Set(mine.filter(t => t.program === row.matchType).map(t => t.number.toUpperCase()));
  return row.myTeams.filter(n => set.has(n.toUpperCase()));
}

export interface SearchOptions {
  today: string;
  area: AreaChoice | null;          // null = not chosen
  near: { lat: number; lon: number } | null;
  radius?: number;                  // km, with near: dated searches list only events this close
  teams: string[];
  offset?: number;
  facets?: boolean;
}

/** Rounds the position to 2 decimals (about 1 km) before it leaves the device. */
export const roundPosition = (lat: number, lon: number) => ({ lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 });

/** The GET /api/events query for the main list. */
export function searchQuery(s: MatchesState, o: SearchOptions): URLSearchParams {
  const sp = new URLSearchParams();
  const dates = rangeDates(s.range, o.today, s.date);
  if (dates) {
    if (dates.from === dates.to) sp.set('date', dates.from);
    else { sp.set('from', dates.from); sp.set('to', dates.to); }
  }
  const q = s.q.trim().replace(/\s+/g, ' ');
  if (q && searchable(q)) sp.set('q', q);
  if (o.teams.length) sp.set('teams', o.teams.join(','));
  if (s.mine && o.teams.length) sp.set('mine', '1');
  // The API needs a date, text or my teams: never send a search it would reject
  if (!sp.has('date') && !sp.has('from') && !sp.has('q') && !sp.has('mine')) sp.set('date', o.today);
  if (s.program !== 'all') sp.set('program', s.program);
  placeParams(sp, o.area, !!o.near);
  if (o.near) {
    sp.set('near', `${o.near.lat.toFixed(2)},${o.near.lon.toFixed(2)}`);
    // Near me narrows a dated list; a name or my-teams search still finds the event wherever it is
    if (o.radius && radiusApplies(s)) sp.set('within', String(o.radius));
  }
  sp.set('today', o.today);
  if (o.offset) sp.set('offset', String(o.offset));
  if (o.facets) sp.set('facets', '1');
  return sp;
}

/**
 * Whether Near me's radius applies: a dated list without search text or "my teams".
 * A name or my-teams search finds the event wherever it is (still nearest first with dates).
 */
export const radiusApplies = (s: MatchesState) => s.range !== 'any' && !s.q.trim() && !s.mine;

/** Area params: a chosen area always applies; otherwise North America, or everywhere when near me is on. */
function placeParams(sp: URLSearchParams, area: AreaChoice | null, near: boolean) {
  if (!area) { sp.set('area', near ? 'all' : 'NA'); return; }
  if (area.country) sp.set('country', area.country);
  else sp.set('area', area.area);
  if (area.region) sp.set('region', area.region);
}

/** The "My teams' events" strip: my teams' events today and in the next 13 days, anywhere. */
export function myTeamsQuery(today: string, teams: string[]): URLSearchParams {
  return new URLSearchParams({
    from: today, to: addDays(today, MY_TEAMS_DAYS - 1), teams: teams.join(','), mine: '1', area: 'all', limit: '50', today,
  });
}

export type EventStatus = 'today' | 'upcoming' | 'past' | 'between';

/**
 * Whether an event runs on `today`. A league with listed session days runs only
 * on those days ('between' on the others, while its season is on).
 */
export function eventStatus(e: { startDate: string; endDate: string; sessions?: string[] }, today: string): EventStatus {
  if (e.endDate < today) return 'past';
  if (e.startDate > today) return 'upcoming';
  if (e.sessions?.length && !e.sessions.includes(today)) return 'between';
  return 'today';
}

/** The next session day on or after today, for a league between sessions. */
export const nextSession = (sessions: string[] | undefined, today: string) => sessions?.find(d => d >= today) ?? null;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const parts = (key: string) => {
  const d = new Date(keyTime(key));
  return { y: d.getUTCFullYear(), m: MONTHS[d.getUTCMonth()], d: d.getUTCDate(), wd: DAYS[d.getUTCDay()] };
};

/** "Sat, Dec 13" · "Dec 12–13" · "Nov 29 – Dec 1" · years added when not this year or spanning years. */
export function formatDates(start: string, end: string, today: string): string {
  if (!isDateKey(start)) return '';
  const a = parts(start);
  const thisYear = parts(isDateKey(today) ? today : start).y;
  if (!isDateKey(end) || end <= start) return `${a.wd}, ${a.m} ${a.d}${a.y !== thisYear ? `, ${a.y}` : ''}`;
  const b = parts(end);
  if (a.y !== b.y) return `${a.m} ${a.d}, ${a.y} – ${b.m} ${b.d}, ${b.y}`;
  const year = a.y !== thisYear ? `, ${a.y}` : '';
  return a.m === b.m ? `${a.m} ${a.d}–${b.d}${year}` : `${a.m} ${a.d} – ${b.m} ${b.d}${year}`;
}

/** "under 1 km" · "8.4 km" · "37 km" · "1,250 km". */
export function formatDistance(km: number): string {
  if (km < 1) return 'under 1 km';
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString('en-US')} km`;
}

/** "Toronto, Ontario" in North America; "Shanghai, China" elsewhere. */
export function formatPlace(e: { city: string | null; region: string | null; country: string | null }): string {
  const na = ['United States', 'Canada', 'Mexico', 'Puerto Rico'];
  const second = e.country && !na.includes(e.country) ? e.country : e.region;
  return [e.city, second].filter((x, i, all) => x && all.indexOf(x) === i).join(', ');
}

/**
 * A league: lists session days, or runs over 3 days with "league" in its name.
 * (RobotEvents leaves event_type empty, so this is read from the dates; prod 2026-12:
 * 147 with sessions + 8 named; the other 15 long events are week-long contests.)
 */
export const isLeague = (e: { long?: boolean; sessions?: string[]; name: string }) =>
  !!e.sessions?.length || (!!e.long && /league/i.test(e.name));
