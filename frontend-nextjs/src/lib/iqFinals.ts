// VEX IQ finals board, derived from the division's finals matches.
//
// Verified on 13 finished VEX IQ events (2026-11/12):
// - finals are round 15, instance 1, matches 1..N (N = 5 to 21);
// - each match is one pair (two one-team alliances) with one shared score;
// - play goes from the lowest-ranked pair (match 1) to the top pair (match N);
//   pairs are usually qualification ranks 2k-1 + 2k, but not always (a team
//   gone: 1 + 3), so pairs are read from the matches;
// - the highest score wins; equal scores lower down happen (shared places).
// `scored` is false on played finals, so a match with a score counts as played,
// and a 0 once a later match is scored or the division is done (real 0s
// happen mid-finals: 66098 matches 3 and 5).
//
// Not seen yet, handled defensively:
// - a tie for first broken by a replay: a pair listed again plays another
//   match; its later scores break ties with pairs on the same score;
// - finals listed one at a time: no champion until the last pair in order of
//   play holds the best qualification rank (the top pair plays last), unless
//   the division is done. If that team is not in the finals, the champion
//   waits for the division to finish.

import { ROUND, isScored, matchKey, type LiveMatch } from './live.ts';

export interface FinalsRow {
  /** The pair's matches in order of play: the first is its finals match, any later ones replays */
  matches: LiveMatch[];
  /** Team numbers as listed */
  teams: string[];
  /** Score of the pair's first match */
  score: number;
  /** Scores of played replays, in order */
  replays: number[];
  /** The first match is played */
  played: boolean;
  /** 1 = best; equal scores (after replays) share a place; null before playing */
  place: number | null;
}

/** A match still to play, in order of play */
export interface FinalsSlot { row: FinalsRow; match: LiveMatch; replay: boolean }

export interface IqFinals {
  /** One per pair, in order of play */
  rows: FinalsRow[];
  /** Matches still to play, in order of play */
  upcoming: FinalsSlot[];
  allPlayed: boolean;
  /** The pair with the best score once every pair has played; null while a pair is still to play or first place is tied */
  champion: FinalsRow | null;
  /** Every pair played and two or more share first place */
  tiedTop: boolean;
}

const teamsOf = (m: LiveMatch) => m.alliances.flatMap(a => a.teams.map(t => t.team?.name ?? '')).filter(Boolean);
const scoreOf = (m: LiveMatch) => Math.max(0, ...m.alliances.map(a => a.score ?? 0));

/** > 0 when a ranks above b: first score, then replays; a replay one pair has not played yet compares equal. */
function compare(a: FinalsRow, b: FinalsRow): number {
  const x = [a.score, ...a.replays], y = [b.score, ...b.replays];
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/**
 * The finals board, or null before the finals schedule is out.
 * `done`: the division is finished. `ranks`: qualification rank by upper-case team number.
 */
export function iqFinals(matches: readonly LiveMatch[], { done = false, ranks }: { done?: boolean; ranks?: ReadonlyMap<string, number> } = {}): IqFinals | null {
  const finals = matches.filter(m => m.round === ROUND.iqFinal).sort((a, b) => a.instance - b.instance || a.matchnum - b.matchnum);
  if (!finals.length) return null;
  const later = finals.map((_, i) => finals.slice(i + 1).some(isScored));
  const playedAt = finals.map((m, i) => done || isScored(m) || later[i]);
  const played = (m: LiveMatch) => playedAt[finals.indexOf(m)];
  const byPair = new Map<string, FinalsRow>();
  const upcoming: FinalsSlot[] = [];
  for (const m of finals) {
    const teams = teamsOf(m);
    const key = teams.map(t => t.toUpperCase()).sort().join(' ');
    let row = byPair.get(key);
    if (!row) {
      row = { matches: [], teams, score: scoreOf(m), replays: [], played: played(m), place: null };
      byPair.set(key, row);
    } else if (played(m)) row.replays.push(scoreOf(m));
    row.matches.push(m);
    if (!played(m)) upcoming.push({ row, match: m, replay: row.matches.length > 1 });
  }
  const rows = [...byPair.values()];
  for (const r of rows) {
    if (r.played) r.place = 1 + rows.filter(o => o.played && compare(o, r) > 0).length;
  }
  const allPlayed = upcoming.length === 0;
  const top = rows.filter(r => r.place === 1);
  // The top pair plays last: until it has, the list may not be complete
  let topPairIn = true;
  if (!done && ranks?.size) {
    const rankOf = (t: string) => ranks.get(t.toUpperCase()) ?? Infinity;
    const best = Math.min(...ranks.values());
    topPairIn = rows[rows.length - 1].teams.some(t => rankOf(t) === best);
  }
  const settled = allPlayed && topPairIn;
  return {
    rows,
    upcoming,
    allPlayed,
    champion: settled && top.length === 1 ? top[0] : null,
    tiedTop: settled && top.length > 1,
  };
}

/** The finals row a team plays in. */
export function finalsRowOf(f: IqFinals, team: string | null): FinalsRow | null {
  if (!team) return null;
  const t = team.toUpperCase();
  return f.rows.find(r => r.teams.some(n => n.toUpperCase() === t)) ?? null;
}

/** A pair's key for React lists: its first match. */
export const rowKey = (r: FinalsRow) => matchKey(r.matches[0]);

/** 1st, 2nd, 3rd, 4th, 11th, 21st ... */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${s}`;
}
