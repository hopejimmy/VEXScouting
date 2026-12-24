// The Live tab of the event hub: what GET /api/events/:id/live?division=
// returns, and everything the tab derives from one division's matches and
// rankings (no extra calls): the stage, the progress line, the matches on the
// field / up next / just played, the schedule in time blocks, standings with
// rank movement, when to poll again. Pure functions only, unit tested with
// `node --test` (live.test.ts).

export type LiveTier = 'hot' | 'warm' | 'cold' | 'done';

export interface LiveTeamRef { team: { id: number; name: string }; sitting?: boolean }
export interface LiveAlliance { color: 'red' | 'blue'; score: number; teams: LiveTeamRef[] }
export interface LiveMatch {
  id: number;
  name: string;
  round: number;
  instance: number;
  matchnum: number;
  scheduled: string | null;
  started: string | null;
  field: string | null;
  scored?: boolean;
  alliances: LiveAlliance[];
  /** 2, 3, ... for a number played again in a later session of a league (set by uniqueMatches) */
  repeat?: number;
}
export interface LiveRanking {
  rank: number;
  team: { id: number; name: string };
  wins: number;
  losses: number;
  ties: number;
  wp: number;
  ap: number;
  sp: number;
  high_score: number;
  average_points: number;
  total_points: number;
}
export interface LiveDivision {
  eventId: number;
  divisionId: number;
  tier: LiveTier;
  changedAt: string | null;
  rankingsAt: string | null;
  matches: LiveMatch[];
  rankings: LiveRanking[];
}

export type Program = 'VRC' | 'VEXIQ';

/** RobotEvents round codes */
export const ROUND = { practice: 1, qualification: 2, quarterfinal: 3, semifinal: 4, final: 5, round16: 6, iqFinal: 15 } as const;
const ELIM_ORDER: Record<number, number> = { 6: 1, 3: 2, 4: 3, 5: 4, 15: 5 };

const MIN = 60_000;
const ON_FIELD_FOR = 20 * MIN;         // a match started this recently and not scored is on the field
const BLOCK_GAP = 30 * MIN;            // a longer gap in the schedule starts a new time block
const STALE_AFTER = 15 * MIN;          // no new result for this long while matches are due
const OVERDUE_WITHIN = 3 * 60 * MIN;   // ... and a match was due in this window
const MIN_POLL = 10_000;
const MAX_POLL = 25 * MIN;             // under the server's 30 min: it forgets a division nobody asked for
const POLL_JITTER = 10_000;
const LATE_FROM = 5 * MIN;             // an event this late (or later) shows estimated times
const LATE_MAX = 3 * 60 * MIN;         // later than this is a data problem, not a delay
const SESSION_GAP = 3 * 60 * MIN;      // a longer gap in the schedule ends a session (overnight)
const SESSION_APART = 12 * 60 * MIN;   // the same match number further apart is another session of a league

const time = (s: string | null | undefined): number | null => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};

/** As the backend: scored, or any score above 0 (RobotEvents leaves `scored` false on some events). */
export const isScored = (m: LiveMatch) => m.scored === true || m.alliances.some(a => a.score > 0);
export const isPractice = (m: LiveMatch) => m.round === ROUND.practice;
export const isQualification = (m: LiveMatch) => m.round === ROUND.qualification;
/** Eliminations (VRC) or finals (VEX IQ): any round that is neither practice nor qualification. */
export const isFinalRound = (m: LiveMatch) => !isPractice(m) && !isQualification(m);

/**
 * A match's stable key: round-instance-number. RobotEvents' match IDs are not
 * stable: some events get every match re-created (new IDs) with each result
 * upload, so IDs are only used within one answer. A league's numbers start
 * again at 1 every session: from the second match with the same number on, the
 * key ends in -2, -3, ... (uniqueMatches sets `repeat`).
 */
export const matchKey = (m: LiveMatch) => `${m.round}-${m.instance}-${m.matchnum}${m.repeat ? `-${m.repeat}` : ''}`;

const baseKey = (m: LiveMatch) => `${m.round}-${m.instance}-${m.matchnum}`;
const matchTime = (m: LiveMatch) => time(m.scheduled ?? m.started);

/**
 * Whether two matches with the same number are copies of one match, rather than
 * the same number in two sessions of a league. Copies have the same teams and
 * about the same time; if a team was swapped in between, exactly the same time.
 * (The backend's services/reData.js has the same rule: change both.)
 */
function sameMatch(a: LiveMatch, b: LiveMatch): boolean {
  if (a.id === b.id) return true;
  const ta = matchTime(a), tb = matchTime(b);
  const x = matchTeams(a).sort().join(' '), y = matchTeams(b).sort().join(' ');
  if (!x || !y || x === y) return ta == null || tb == null || Math.abs(ta - tb) < SESSION_APART;
  return ta != null && ta === tb;
}

/**
 * One copy per match. RobotEvents pages large divisions (250 a page), so
 * matches re-created between two page requests can arrive twice. Keeps the
 * scored copy, else the newer (higher ID) one; order is kept. A number played
 * again in a later session of a league is another match: it stays, marked with
 * `repeat` (2, 3, ... by time) so its key is its own.
 */
export function uniqueMatches(ms: LiveMatch[]): LiveMatch[] {
  const byKey = new Map<string, LiveMatch[]>();   // number -> the best copy of each match with it
  let kept = 0;
  for (const x of ms) {
    const k = baseKey(x), found = byKey.get(k);
    const i = found ? found.findIndex(o => sameMatch(o, x)) : -1;
    if (i < 0) {
      if (found) found.push(x); else byKey.set(k, [x]);
      kept++;
    } else if ((isScored(x) && !isScored(found![i])) || (isScored(x) === isScored(found![i]) && x.id > found![i].id)) found![i] = x;
  }
  if (kept === ms.length && byKey.size === ms.length) return ms;
  const keep = new Map<LiveMatch, LiveMatch>();
  for (const found of byKey.values()) {
    found.sort((a, b) => (matchTime(a) ?? Infinity) - (matchTime(b) ?? Infinity) || a.id - b.id)
      .forEach((x, i) => keep.set(x, i ? { ...x, repeat: i + 1 } : x));
  }
  return ms.flatMap(x => keep.get(x) ?? []);
}

/** Upper-cased team numbers in a match (sitting teams too: they are on the alliance). */
export function matchTeams(m: LiveMatch): string[] {
  return m.alliances.flatMap(a => a.teams.map(t => (t.team?.name ?? '').toUpperCase())).filter(Boolean);
}

/** Short label: Q12, P3, QF 2-1, SF 1-1, F 1-2, R16 4-1, IQ finals F3; else the API's name. */
export function matchLabel(m: LiveMatch): string {
  switch (m.round) {
    case ROUND.qualification: return `Q${m.matchnum}`;
    case ROUND.practice: return `P${m.matchnum}`;
    case ROUND.round16: return `R16 ${m.instance}-${m.matchnum}`;
    case ROUND.quarterfinal: return `QF ${m.instance}-${m.matchnum}`;
    case ROUND.semifinal: return `SF ${m.instance}-${m.matchnum}`;
    case ROUND.final: return `F ${m.instance}-${m.matchnum}`;
    case ROUND.iqFinal: return `F${m.matchnum}`;
    default: return m.name || `Match ${m.matchnum}`;
  }
}

/** The name of a round of final matches, for headings. */
export function roundName(round: number, program: Program): string {
  switch (round) {
    case ROUND.round16: return 'Round of 16';
    case ROUND.quarterfinal: return 'Quarterfinals';
    case ROUND.semifinal: return 'Semifinals';
    case ROUND.final: return 'Finals';
    case ROUND.iqFinal: return program === 'VEXIQ' ? 'Finals' : 'Final round';
    default: return `Round ${round}`;
  }
}

/** Schedule order: scheduled time (unscheduled last), then round, instance, match number. */
export function byOrder(a: LiveMatch, b: LiveMatch): number {
  const ta = time(a.scheduled) ?? Infinity;
  const tb = time(b.scheduled) ?? Infinity;
  if (ta !== tb) return ta < tb ? -1 : 1;
  const ra = a.round === ROUND.practice ? 0 : a.round === ROUND.qualification ? 1 : 1 + (ELIM_ORDER[a.round] ?? 9);
  const rb = b.round === ROUND.practice ? 0 : b.round === ROUND.qualification ? 1 : 1 + (ELIM_ORDER[b.round] ?? 9);
  return ra - rb || a.instance - b.instance || a.matchnum - b.matchnum;
}

/** When a match was played (started, else scheduled), for "just played". */
const playedAt = (m: LiveMatch) => time(m.started) ?? time(m.scheduled) ?? 0;

/**
 * Qualifications left unscored while at least 3 later ones were scored: a
 * no-show 0-0 that RobotEvents never marks scored. They don't hold up the
 * stage, "up next" or the "no new results" note. (A match postponed to the
 * end of the qualifications counts too: it leaves "up next" until it is
 * played, and still shows in the schedule.)
 */
export function skipped(matches: readonly LiveMatch[]): Set<number> {
  const quals = matches.filter(isQualification).sort(byOrder);
  const out = new Set<number>();
  let laterScored = 0;
  for (let i = quals.length - 1; i >= 0; i--) {
    if (isScored(quals[i])) laterScored++;
    else if (laterScored >= 3) out.add(quals[i].id);
  }
  return out;
}

export type Stage = 'none' | 'qualifications' | 'between' | 'finals' | 'done';

/**
 * Where the division is: no schedule yet; qualifications; between
 * (qualifications done, no final rounds yet: VRC alliance selection); final
 * rounds (VRC eliminations / VEX IQ finals); done (every final match scored).
 * Final rounds count once one has started or every qualification is scored
 * (a final match listed early doesn't end the qualifications).
 */
export function stageOf(matches: readonly LiveMatch[]): Stage {
  const real = matches.filter(m => !isPractice(m));
  if (!real.length) return 'none';
  const finals = real.filter(isFinalRound);
  const skip = skipped(matches);
  const qualsDone = real.filter(isQualification).every(m => isScored(m) || skip.has(m.id));
  if (finals.length && (qualsDone || finals.some(m => isScored(m) || !!m.started))) {
    return finals.every(isScored) ? 'done' : 'finals';
  }
  return qualsDone ? (finals.length ? 'finals' : 'between') : 'qualifications';
}

export interface Progress { played: number; total: number; next: LiveMatch | null }

/** Qualifications played / scheduled, and the next one to play (not started yet). */
export function qualProgress(matches: readonly LiveMatch[]): Progress {
  const quals = matches.filter(isQualification);
  const left = quals.filter(m => !isScored(m)).sort(byOrder);
  const skip = skipped(matches);
  return { played: quals.length - left.length, total: quals.length, next: left.find(m => !m.started && !skip.has(m.id)) ?? null };
}

export interface NowNext { onField: LiveMatch[]; upNext: LiveMatch[]; justPlayed: LiveMatch[] }

/**
 * The matches on the field now (started in the last 20 min, no score yet),
 * the next ones by schedule (not started) and the last ones scored. Practice matches are left out.
 */
export function nowAndNext(matches: readonly LiveMatch[], now: number, count = 3): NowNext {
  const real = matches.filter(m => !isPractice(m));
  const unscored = real.filter(m => !isScored(m)).sort(byOrder);
  const onField = unscored.filter(m => {
    const s = time(m.started);
    return s != null && s <= now && now - s < ON_FIELD_FOR;
  });
  // A match started long ago without a score (score late or lost) is neither on the field nor next
  const skip = skipped(matches);
  const upNext = unscored.filter(m => !m.started && !skip.has(m.id)).slice(0, count);
  const justPlayed = real.filter(isScored).sort((a, b) => playedAt(b) - playedAt(a) || byOrder(b, a)).slice(0, count);
  return { onField, upNext, justPlayed };
}

export interface Delay {
  /** How late matches start, in ms (median of the last few) */
  ms: number;
  /** The last scheduled time of the session under way: later matches (the next day) aren't shifted */
  until: number;
  /** Matches passed over (see skipped): never played, so no estimate */
  passed: ReadonlySet<number>;
  /** Scheduled time of the next match due in the session (null when none is left) */
  next: number | null;
}

/**
 * How late the event runs: the median of start − schedule over the last 3 started
 * matches of the session under way (practice left out). null when no match has
 * started, or the delay is under 5 min (or early, or over 3 h).
 */
export function scheduleDelay(matches: readonly LiveMatch[]): Delay | null {
  const real = matches.filter(m => !isPractice(m) && time(m.scheduled) != null);
  const started = real.filter(m => time(m.started) != null).sort((a, b) => time(b.started)! - time(a.started)!);
  if (!started.length) return null;
  const last = time(started[0].scheduled)!;
  const lates = started.filter(m => Math.abs(last - time(m.scheduled)!) < SESSION_GAP).slice(0, 3)
    .map(m => time(m.started)! - time(m.scheduled)!).sort((a, b) => a - b);
  const ms = lates[Math.floor(lates.length / 2)];
  if (ms < LATE_FROM || ms > LATE_MAX) return null;
  // The session runs on from the last started match until a gap of 3 h in the schedule
  const times = real.map(m => time(m.scheduled)!).filter(t => t >= last).sort((a, b) => a - b);
  let until = last;
  for (const t of times) {
    if (t - until > SESSION_GAP) break;
    until = t;
  }
  const passed = skipped(matches);
  const due = real.filter(m => !m.started && !isScored(m) && !passed.has(m.id)).map(m => time(m.scheduled)!)
    .filter(t => t <= until).sort((a, b) => a - b);
  return { ms, until, passed, next: due[0] ?? null };
}

/**
 * The delay as of now: when the next match is overdue even with the delay (the
 * field stalled), the event is at least that late, so estimates never fall in the past.
 * Over 3 h overdue (left unplayed, moved to the next day, data stopped) the
 * gap means nothing: null, so the schedule shows as is.
 */
export function behind(delay: Delay | null, now: number): Delay | null {
  if (!delay || delay.next == null || now - delay.next <= delay.ms) return delay;
  if (now - delay.next > LATE_MAX) return null;
  return { ...delay, ms: now - delay.next };
}

/** When a match not started yet should start given the delay (its session only), else null. */
export function estimatedStart(m: LiveMatch, delay: Delay | null): number | null {
  const s = time(m.scheduled);
  if (!delay || s == null || m.started || isScored(m) || isPractice(m) || s > delay.until || delay.passed.has(m.id)) return null;
  return s + delay.ms;
}

/** "35 min" / "1 h 5 min" for a delay. */
export function lateBy(ms: number): string {
  const min = Math.round(ms / MIN);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

/** Matches with any of these (upper-cased) teams, in schedule order; practice left out. */
export function matchesOf(matches: readonly LiveMatch[], teams: ReadonlySet<string>): LiveMatch[] {
  if (!teams.size) return [];
  return matches.filter(m => !isPractice(m) && matchTeams(m).some(t => teams.has(t))).sort(byOrder);
}

export interface TimeBlock { key: string; start: number | null; end: number | null; matches: LiveMatch[]; played: boolean }

/**
 * The schedule in blocks split at gaps over 30 min (morning, after lunch, the
 * next day); matches without a time form the last block.
 */
export function timeBlocks(matches: readonly LiveMatch[]): TimeBlock[] {
  const sorted = [...matches].sort(byOrder);
  const blocks: TimeBlock[] = [];
  let cur: TimeBlock | null = null;
  for (const m of sorted) {
    const t = time(m.scheduled);
    const gap = cur && (t == null ? cur.end != null : cur.end == null || t - cur.end > BLOCK_GAP);
    if (!cur || gap) {
      cur = { key: matchKey(m), start: t, end: t, matches: [], played: true };
      blocks.push(cur);
    }
    cur.matches.push(m);
    if (t != null) cur.end = t;
    if (!isScored(m)) cur.played = false;
  }
  return blocks;
}

export interface StandingRow extends LiveRanking {
  number: string;   // upper-cased team number
  played: number;   // qualification matches scored
  left: number;     // qualification matches still to play
  move: number;     // places gained (+) or lost (-) since the previous rankings seen; 0 if unknown
}

/** Rankings in rank order with qualification matches played / left per team and rank movement. */
export function standings(rankings: readonly LiveRanking[], matches: readonly LiveMatch[],
  moves: ReadonlyMap<string, number> = new Map()): StandingRow[] {
  const played = new Map<string, number>();
  const left = new Map<string, number>();
  for (const m of matches) {
    if (!isQualification(m)) continue;
    const into = isScored(m) ? played : left;
    for (const a of m.alliances) {
      for (const t of a.teams) {
        const n = (t.team?.name ?? '').toUpperCase();
        if (n && !t.sitting) into.set(n, (into.get(n) ?? 0) + 1);
      }
    }
  }
  return [...rankings].sort((a, b) => a.rank - b.rank).map(r => {
    const number = (r.team?.name ?? '').toUpperCase();
    return { ...r, number, played: played.get(number) ?? 0, left: left.get(number) ?? 0, move: moves.get(number) ?? 0 };
  });
}

/** Team number → rank. */
export function rankMap(rankings: readonly LiveRanking[]): Map<string, number> {
  return new Map(rankings.map(r => [(r.team?.name ?? '').toUpperCase(), r.rank]));
}

/** Places each team moved from the previous ranks (+2 = up two); teams that didn't move or are new are left out. */
export function rankMoves(prev: ReadonlyMap<string, number> | null, rankings: readonly LiveRanking[]): Map<string, number> {
  const out = new Map<string, number>();
  if (!prev) return out;
  for (const [team, rank] of rankMap(rankings)) {
    const before = prev.get(team);
    if (before != null && before !== rank) out.set(team, before - rank);
  }
  return out;
}

/**
 * Minutes without a new result while matches are due (a match scheduled
 * between 3 h and 15 min ago still unscored, and nothing scored in the last
 * 15 min), else null: "No new results for N min" (RobotEvents late, or the
 * event behind schedule).
 */
export function quietFor(matches: readonly LiveMatch[], now: number): number | null {
  const real = matches.filter(m => !isPractice(m));
  const skip = skipped(matches);
  const due = real.filter(m => !isScored(m) && !skip.has(m.id)).map(m => time(m.scheduled))
    .filter((s): s is number => s != null && now - s > STALE_AFTER && now - s < OVERDUE_WITHIN);
  if (!due.length) return null;
  const last = Math.max(0, ...real.filter(isScored).map(playedAt));
  if (last && now - last <= STALE_AFTER) return null;
  // Since the last result, or (none yet in this window) since the first overdue match was due
  const since = Math.max(last, Math.min(...due));
  return Math.floor((now - since) / MIN);
}

/**
 * Whether the tab keeps polling this division: until its event is finished
 * (hot every minute, warm every 5, cold every 30, as the server refreshes).
 */
export const polls = (tier: LiveTier | undefined) => tier === 'hot' || tier === 'warm' || tier === 'cold';

/**
 * Milliseconds until the next poll: when the server's copy expires (its
 * Cache-Control max-age, relative, so a wrong clock on the viewer's computer
 * doesn't matter), plus 0–10 s so viewers spread out, never sooner than 10 s.
 * Without max-age: from X-Next-Update-At. At most 25 min apart (cold: 30
 * min), so the server still has the division and the poll stays cheap.
 * Null: no next update.
 */
export function pollGap(maxAgeSec: number | null, nextUpdateAt: number | null, now: number, random: number = Math.random()): number | null {
  const base = maxAgeSec != null && Number.isFinite(maxAgeSec) ? maxAgeSec * 1000 : nextUpdateAt != null ? nextUpdateAt - now : null;
  if (base == null) return null;
  return Math.min(MAX_POLL, Math.max(MIN_POLL, base)) + Math.floor(random * POLL_JITTER);
}

/** A failed request worth trying again: offline (0), too many requests, or a server error. Not 400 / 404. */
export const retryable = (status: number) => status === 0 || status === 429 || status >= 500;

const BACKOFF_MAX = 5 * MIN;

/**
 * Delay before trying again after `fails` failures in a row: the server's
 * Retry-After (s) if given, else 30 s, 1, 2, 4, then every 5 min; at least 5 s,
 * plus up to 3 s from `seed` (stable for one failure, so the time doesn't move).
 */
export function retryDelay(fails: number, retryAfter: number | null | undefined, seed = 0): number {
  const base = retryAfter != null && Number.isFinite(retryAfter) && retryAfter >= 0
    ? retryAfter * 1000
    : Math.min(BACKOFF_MAX, 30_000 * 2 ** Math.max(0, fails - 1));
  return Math.max(MIN_POLL / 2, base) + (Math.abs(Math.floor(seed)) % 3000);
}

export type Segment = 'quals' | 'finals';

/** The segment the tab opens on: final rounds once they exist, else qualifications. */
export const defaultSegment = (stage: Stage): Segment => (stage === 'finals' || stage === 'done' ? 'finals' : 'quals');

/** "Sat" in the viewer's time zone, for blocks on different days. */
export function weekday(t: number, locale?: string): string {
  return new Date(t).toLocaleDateString(locale, { weekday: 'short' });
}

/** The day of a schedule block: "Sat", or "Sat, Dec 5" when the schedule runs a week or longer (a league). */
export function dayLabel(t: number, starts: readonly number[], locale?: string): string {
  if (Math.max(...starts) - Math.min(...starts) < 6 * 24 * 60 * MIN) return weekday(t, locale);
  return new Date(t).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' });
}

/** The viewer's local date of a time (YYYY-MM-DD). */
export const localDay = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** "10:42" in the viewer's time zone. */
export function clock(iso: string | null | undefined, locale?: string): string {
  const t = time(iso);
  return t == null ? '' : new Date(t).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

/** The winner's color, 'tie', or null before a score (VEX IQ: always null, the score is shared). */
export function winner(m: LiveMatch, program: Program): 'red' | 'blue' | 'tie' | null {
  if (program === 'VEXIQ' || !isScored(m)) return null;
  const red = m.alliances.find(a => a.color === 'red')?.score ?? 0;
  const blue = m.alliances.find(a => a.color === 'blue')?.score ?? 0;
  return red === blue ? 'tie' : red > blue ? 'red' : 'blue';
}

/** Only active robots contribute to a prediction, even on three-team alliances. */
export function playingTeams(alliances: LiveAlliance[], color: LiveAlliance['color']): string[] {
  return alliances.find(a => a.color === color)?.teams.filter(t => !t.sitting).map(t => t.team.name.toUpperCase()) ?? [];
}
