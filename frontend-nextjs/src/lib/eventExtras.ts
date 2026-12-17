// An event's own skills ranking and awards (GET /api/events/:id/skills and
// /awards): their shapes, award names for display, grades, a team's awards
// and when to ask again. Pure functions only, unit tested with `node --test`
// (eventExtras.test.ts).

import { pollGap } from './live.ts';

export type EventPhase = 'upcoming' | 'live' | 'finished';

export interface SkillsKind {
  /** Best score of this kind (0 when not tried) */
  score: number;
  attempts: number;
}
export interface EventSkillsRow {
  /** The event's official skills rank (ties possible) */
  rank: number;
  team: { id: number; number: string; grade: string | null };
  total: number;
  driver: SkillsKind;
  programming: SkillsKind;
}
export interface EventSkills {
  eventId: number;
  phase: EventPhase;
  /** When the server last asked RobotEvents; null before the event */
  checkedAt: string | null;
  teams: EventSkillsRow[];
}

export interface EventAward {
  id: number;
  /** RobotEvents' title, e.g. "Excellence Award (V5)" */
  title: string;
  order: number | null;
  /** e.g. ["World Championship"] */
  qualifications: string[];
  /** Winning team numbers, upper-cased */
  teams: string[];
}
export interface EventAwards {
  eventId: number;
  phase: EventPhase;
  syncedAt: string | null;
  awards: EventAward[];
}

// RobotEvents' program codes at the end of a title: "(V5)", "(IQ)", "(VIQRC/VEXU)"; any other
// bracket (a grade or division, should an event name awards that way) is kept
const PROGRAM_SUFFIX = /\s*\((?:V5|V5RC|VRC|IQ|VIQ|VIQRC|VIQC|VEXU|VURC|VAIRC|ADC|WORKSHOP)(?:\s*\/\s*[A-Z0-9]+)*\)\s*$/i;

/** The award's name without RobotEvents' program suffix: "Excellence Award (VIQRC/VEXU)" → "Excellence Award". */
export const awardName = (title: string) => title.replace(PROGRAM_SUFFIX, '').trim() || title.trim();

/**
 * A short name for a chip: "Excellence Award (V5)" → "Excellence", "Robot Skills Champion (IQ)" →
 * "Robot Skills Champion", "Excellence Award - Middle School (IQ)" → "Excellence - Middle School".
 */
export const awardShort = (title: string) => awardName(title).replace(/\s+Award\b/i, '').trim() || awardName(title);

/** "Qualifies for World Championship", "Qualifies for State Championship and World Championship"; null when none. */
export function qualifiesFor(quals: readonly string[]): string | null {
  const q = quals.map(s => s.trim()).filter(Boolean);
  if (!q.length) return null;
  const list = q.length === 1 ? q[0] : `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}`;
  return `Qualifies for ${list}`;
}

/** The awards a team won here, in award order. */
export const awardsOf = (awards: readonly EventAward[], team: string | null | undefined): EventAward[] => {
  const n = team?.toUpperCase();
  return n ? awards.filter(a => a.teams.includes(n)) : [];
};

/** The Excellence award(s) (one per grade at some VEX IQ events). */
export const excellence = (awards: readonly EventAward[]) => awards.filter(a => /excellence/i.test(a.title));

const GRADE_ORDER = ['ES', 'MS', 'HS', 'COLLEGE'];
const GRADE_LABEL: Record<string, string> = { ES: 'Elementary', MS: 'Middle School', HS: 'High School', COLLEGE: 'College' };
export const gradeLabel = (g: string) => GRADE_LABEL[g.toUpperCase()] ?? g;

/** The grades in the ranking (elementary first); the filter shows only with more than one. */
export function skillsGrades(rows: readonly EventSkillsRow[]): string[] {
  const set = new Set(rows.map(r => r.team.grade).filter((g): g is string => !!g));
  const pos = (g: string) => { const i = GRADE_ORDER.indexOf(g.toUpperCase()); return i < 0 ? GRADE_ORDER.length : i; };
  return [...set].sort((a, b) => pos(a) - pos(b) || a.localeCompare(b));
}

/**
 * The rows to show for a grade (null: all), each with its place within that
 * grade ("2nd of Middle School"): rows keep the official rank, and teams tied
 * on it share a place.
 */
export function skillsRows(rows: readonly EventSkillsRow[], grade: string | null): (EventSkillsRow & { place: number })[] {
  const list = grade ? rows.filter(r => r.team.grade === grade) : [...rows];
  let place = 0;
  return list.map((r, i) => {
    if (i === 0 || r.rank !== list[i - 1].rank) place = i + 1;
    return { ...r, place };
  });
}

/** Whether to keep asking: until the event is finished. */
export const extrasPoll = (phase: EventPhase | undefined) => phase === 'upcoming' || phase === 'live';

/**
 * Milliseconds until the next fetch, or null for never (a finished event):
 * when the server's copy expires (max-age), like the Live tab, but at least
 * `minGap` (a tab not shown asks less often).
 */
export function extrasGap(phase: EventPhase | undefined, maxAgeSec: number | null, now: number, minGap = 0, random = Math.random()): number | null {
  if (!extrasPoll(phase)) return null;
  const gap = pollGap(maxAgeSec ?? 300, null, now, random);
  return gap == null ? null : Math.max(minGap, gap);
}
