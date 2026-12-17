// VEX IQ finals board, derived from the division's finals matches.
//
// Verified on 13 finished VEX IQ events (2026-11/12):
// - finals are round 15, instance 1, matches 1..N (N = 5 to 21), all listed
//   when the finals schedule is published;
// - each match is one pair (two one-team alliances) with one shared score;
// - play goes from the lowest-ranked pair (match 1) to the top pair (match N);
//   pairs are usually qualification ranks 2k-1 + 2k, but not always (a team
//   gone: 1 + 3), so pairs are read from the matches;
// - the highest score wins; equal scores lower down happen (shared places).
// `scored` is false on played finals: the score decides, and a 0-0 match
// counts as played once a later match is scored.

import { ROUND, isScored, type LiveMatch } from './live.ts';

export interface FinalsRow {
  match: LiveMatch;
  /** Team numbers as listed */
  teams: string[];
  score: number;
  played: boolean;
  /** 1 = best score; equal scores share a place; null before playing */
  place: number | null;
}

export interface IqFinals {
  /** In order of play */
  rows: FinalsRow[];
  allPlayed: boolean;
  /** The pair with the best score once every pair has played; null while a pair is still to play or the top score is tied */
  champion: FinalsRow | null;
  /** Every pair played and two or more share the top score */
  tiedTop: boolean;
}

/** The finals board, or null before the finals schedule is out. `done`: the division is finished. */
export function iqFinals(matches: readonly LiveMatch[], { done = false } = {}): IqFinals | null {
  const finals = matches.filter(m => m.round === ROUND.iqFinal).sort((a, b) => a.instance - b.instance || a.matchnum - b.matchnum);
  if (!finals.length) return null;
  const rows: FinalsRow[] = finals.map((m, i) => ({
    match: m,
    teams: m.alliances.flatMap(a => a.teams.map(t => t.team?.name ?? '')).filter(Boolean),
    score: Math.max(0, ...m.alliances.map(a => a.score ?? 0)),
    played: done || isScored(m) || finals.slice(i + 1).some(isScored),
    place: null,
  }));
  for (const r of rows) {
    if (r.played) r.place = 1 + rows.filter(o => o.played && o.score > r.score).length;
  }
  const allPlayed = rows.every(r => r.played);
  const top = rows.filter(r => r.place === 1);
  return {
    rows,
    allPlayed,
    champion: allPlayed && top.length === 1 ? top[0] : null,
    tiedTop: allPlayed && top.length > 1,
  };
}

/** The finals row a team plays in. */
export function finalsRowOf(f: IqFinals, team: string | null): FinalsRow | null {
  if (!team) return null;
  const t = team.toUpperCase();
  return f.rows.find(r => r.teams.some(n => n.toUpperCase() === t)) ?? null;
}

/** 1st, 2nd, 3rd, 4th, 11th, 21st ... */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${s}`;
}
