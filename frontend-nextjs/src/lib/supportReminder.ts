// The support reminder: one small banner after 30 minutes of using the site,
// counted in this browser across visits. Pure functions only (no React, no
// storage), so they can be unit tested with `node --test`
// (supportReminder.test.ts).
//
// - Time counts only while a page is visible. A gap longer than MAX_GAP_MS
//   between two ticks (the computer slept) counts as MAX_GAP_MS.
// - `at` is the moment up to which time has been counted, shared by every tab,
//   so two windows side by side don't count the same minute twice.
// - Answering the banner (either button) keeps it quiet for QUIET_MS; after
//   that, another 30 minutes of use are needed before it shows again.
// - A browser that has given never sees it (SUPPORTED_KEY in support.ts).

export const REMINDER_KEY = 'vexscouting.supportReminder';
export const REMIND_AFTER_MS = 30 * 60 * 1000;
export const QUIET_MS = 30 * 24 * 60 * 60 * 1000;
export const TICK_MS = 15 * 1000;
export const MAX_GAP_MS = 60 * 1000;   // browsers slow timers down to one a minute at most

export interface ReminderStore {
  usedMs: number;       // visible time since the last answer
  at: number;           // counted up to this moment (epoch ms)
  quietUntil: number;   // no counting and no banner before this moment (epoch ms)
}

export const emptyReminder = (): ReminderStore => ({ usedMs: 0, at: 0, quietUntil: 0 });

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The stored text as a store; anything unreadable counts as zero, never thrown. */
export function parseReminder(raw: string | null): ReminderStore {
  if (!raw) return emptyReminder();
  try {
    const d = JSON.parse(raw) as Partial<Record<keyof ReminderStore, unknown>> | null;
    if (!d || typeof d !== 'object') return emptyReminder();
    return { usedMs: Math.min(num(d.usedMs), REMIND_AFTER_MS), at: num(d.at), quietUntil: num(d.quietUntil) };
  } catch {
    return emptyReminder();
  }
}

/** Quiet after an answer. A date further away than QUIET_MS (the clock was changed) is ignored. */
export const isQuiet = (s: ReminderStore, now: number) => now < s.quietUntil && s.quietUntil - now <= QUIET_MS;

export const isDue = (s: ReminderStore, now: number) => s.usedMs >= REMIND_AFTER_MS && !isQuiet(s, now);

/** Adds the visible time from `since` to `now`. Returns the same store when there is nothing to add. */
export function addUse(s: ReminderStore, since: number, now: number): ReminderStore {
  if (isQuiet(s, now) || s.usedMs >= REMIND_AFTER_MS) return s;
  const from = s.at > now ? since : Math.max(since, s.at);   // `at` in the future: the clock was changed
  const add = Math.min(now - from, MAX_GAP_MS);
  if (add <= 0) return s;
  return { ...s, usedMs: Math.min(s.usedMs + add, REMIND_AFTER_MS), at: now };
}

/** Either button on the banner: start over after the quiet time. */
export const answered = (now: number): ReminderStore => ({ usedMs: 0, at: now, quietUntil: now + QUIET_MS });

/** Not on the support pages themselves, nor on admin pages. */
export const showsReminder = (pathname: string) => !/^\/(support|admin)(\/|$)/.test(pathname);
