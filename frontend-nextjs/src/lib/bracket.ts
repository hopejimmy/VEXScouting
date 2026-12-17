// VRC elimination bracket, derived from the division's elimination matches.
//
// Verified on 17 finished VRC events (2026-12):
// - rounds 6 = R16, 3 = QF, 4 = SF, 5 = Final; the bracket starts at the first
//   round that has matches (small events start at QF or SF);
// - byes are missing pairings of the first round (12 alliances: R16 #2, #4,
//   #6, #8 only);
// - the winner of pairing k plays pairing ceil(k / 2) of the next round, as
//   red when k is odd, blue when even;
// - seeds follow from the entry slot: R16 red = 1, 8, 4, 5, 2, 7, 3, 6 and
//   blue = 17 - red; QF red = 1, 4, 2, 3 (blue 9 - red); SF 1, 2 (blue 5 - red);
// - QF / SF are one match (a tie gets a rematch); the Final has 1 to 3 matches
//   depending on the event, so it is decided at 2 wins or when the division is done;
// - `scored` is false on played eliminations: the scores decide (isScored).
// Anything else (unknown round codes, instance numbers out of range) returns
// null, and the page lists the matches by round instead.

import { ROUND, isScored, type LiveMatch } from './live.ts';

export type Side = 'red' | 'blue';

export interface BracketAlliance {
  /** Upper-cased team numbers, sorted, joined with + */
  key: string;
  /** 1 = first seed; null when it can't be told */
  seed: number | null;
  /** Team numbers as the API lists them (captain first) */
  teams: string[];
}

export interface Slot {
  alliance: BracketAlliance | null;
  /** Shown while the alliance isn't known: "Winner QF 2", "Alliance 1" */
  placeholder: string;
}

export interface Game {
  match: LiveMatch;
  red: number;
  blue: number;
  played: boolean;
  winner: Side | 'tie' | null;
}

export interface Pairing {
  round: number;
  instance: number;
  /** "QF 2", "Final" */
  label: string;
  /** A first-round pairing that isn't played (one alliance has a bye) */
  bye: boolean;
  red: Slot;
  blue: Slot;
  games: Game[];
  wins: Record<Side, number>;
  /** More wins so far */
  leader: Side | null;
  /** The pairing is over and `leader` goes through */
  decided: boolean;
}

export interface BracketRound {
  round: number;
  /** "R16", "QF", "SF", "F" */
  short: string;
  pairings: Pairing[];
}

export type AllianceState =
  | { kind: 'champion' }
  | { kind: 'out'; round: string }
  | { kind: 'in'; round: string };

export interface Bracket {
  rounds: BracketRound[];
  /** By seed */
  alliances: { alliance: BracketAlliance; state: AllianceState }[];
  final: Pairing | null;
  champion: BracketAlliance | null;
}

const CHAIN = [ROUND.round16, ROUND.quarterfinal, ROUND.semifinal, ROUND.final] as number[];
const SIZE: Record<number, number> = { [ROUND.round16]: 8, [ROUND.quarterfinal]: 4, [ROUND.semifinal]: 2, [ROUND.final]: 1 };
const SHORT: Record<number, string> = { [ROUND.round16]: 'R16', [ROUND.quarterfinal]: 'QF', [ROUND.semifinal]: 'SF', [ROUND.final]: 'F' };
const SEEDS: Record<number, number[]> = {
  [ROUND.round16]: [1, 8, 4, 5, 2, 7, 3, 6],
  [ROUND.quarterfinal]: [1, 4, 2, 3],
  [ROUND.semifinal]: [1, 2],
  [ROUND.final]: [1],
};

export const pairingLabel = (round: number, instance: number) =>
  round === ROUND.final ? 'Final' : `${SHORT[round] ?? `Round ${round}`} ${instance}`;

const allianceKey = (teams: string[]) => teams.map(t => t.toUpperCase()).sort().join('+');
const score = (m: LiveMatch, side: Side) => m.alliances.find(a => a.color === side)?.score ?? 0;
const teamsOf = (m: LiveMatch, side: Side) =>
  (m.alliances.find(a => a.color === side)?.teams ?? []).map(t => t.team?.name ?? '').filter(Boolean);

/** A Final with every listed game played is over once no new game has appeared for this long. */
const FINAL_SETTLED_AFTER = 15 * 60_000;

/**
 * The bracket, or null when the matches don't fit it (then list them).
 * `done`: the division is finished. For a Final of one game on the day:
 * `checkedAt` (the server's last check) and `changedAt` (when results last
 * changed, server time); the Final is over 15 min after its last result with
 * no new game listed. Never measured from scheduled times (eliminations run
 * late) or the viewer's clock.
 */
export function buildBracket(matches: readonly LiveMatch[], { done = false, checkedAt = null as number | null, changedAt = null as number | null } = {}): Bracket | null {
  const elim = matches.filter(m => CHAIN.includes(m.round));
  if (!elim.length) return null;
  if (matches.some(m => m.round !== ROUND.practice && m.round !== ROUND.qualification && !CHAIN.includes(m.round))) return null;
  if (elim.some(m => m.instance < 1 || m.instance > SIZE[m.round]
    || !teamsOf(m, 'red').length || !teamsOf(m, 'blue').length)) return null;

  const start = CHAIN.find(r => elim.some(m => m.round === r))!;
  const chain = CHAIN.slice(CHAIN.indexOf(start));
  const entrants = 2 * SIZE[start];

  /** Seed of whoever enters at this slot (a bye passes the higher seed on). */
  const slotSeed = (round: number, k: number, side: Side): number => {
    if (round === start) {
      const red = SEEDS[round][k - 1];
      return side === 'red' ? red : entrants + 1 - red;
    }
    const prev = chain[chain.indexOf(round) - 1];
    return slotSeed(prev, side === 'red' ? 2 * k - 1 : 2 * k, 'red');
  };

  const known = new Map<string, BracketAlliance>();
  const allianceAt = (m: LiveMatch, color: Side, side: Side, round: number, k: number, fromBye: boolean): BracketAlliance => {
    const teams = teamsOf(m, color);
    const key = allianceKey(teams);
    let a = known.get(key);
    if (!a) {
      // New here: its seed comes from the slot when it enters at the start or through a bye
      a = { key, teams, seed: round === start || fromBye ? slotSeed(round, k, side) : null };
      known.set(key, a);
    }
    return a;
  };

  const rounds: BracketRound[] = [];
  for (const round of chain) {
    const prev = rounds[rounds.length - 1];
    const pairings: Pairing[] = [];
    for (let k = 1; k <= SIZE[round]; k++) {
      const games = elim.filter(m => m.round === round && m.instance === k).sort((a, b) => a.matchnum - b.matchnum);
      const source = (side: Side) => prev?.pairings[(side === 'red' ? 2 * k - 1 : 2 * k) - 1];
      // The side each alliance of the first game belongs to: from the pairings that feed it, else its colour
      const winnerOf = (src: Pairing | undefined) => (src?.decided && src.leader ? src[src.leader].alliance : null);
      const flipped = games.length > 0 && (
        allianceKey(teamsOf(games[0], 'blue')) === winnerOf(source('red'))?.key
        || allianceKey(teamsOf(games[0], 'red')) === winnerOf(source('blue'))?.key);
      const slot = (side: Side): Slot => {
        const src = source(side);
        if (games.length) {
          const color: Side = flipped ? (side === 'red' ? 'blue' : 'red') : side;
          return { alliance: allianceAt(games[0], color, side, round, k, !!src?.bye), placeholder: '' };
        }
        if (!src) return { alliance: null, placeholder: '' };                       // first round
        if (src.bye) return { alliance: src.red.alliance, placeholder: `Alliance ${slotSeed(round, k, side)}` };
        if (src.decided && src.leader) return { alliance: src[src.leader].alliance, placeholder: '' };
        return { alliance: null, placeholder: `Winner ${src.label}` };
      };
      const red = slot('red');
      const blue = slot('blue');
      const gs: Game[] = games.map((m, i) => {
        // A game listing the alliances the other way round still counts for the right one
        const swapped = !!blue.alliance && allianceKey(teamsOf(m, 'red')) === blue.alliance.key;
        const r = score(m, swapped ? 'blue' : 'red');
        const b = score(m, swapped ? 'red' : 'blue');
        // 0-0 is not scored yet, unless a later game of the pairing is (a 0-0 tie, then the rematch)
        const played = isScored(m) || games.slice(i + 1).some(isScored);
        return { match: m, red: r, blue: b, played, winner: !played ? null : r === b ? 'tie' : r > b ? 'red' : 'blue' };
      });
      const wins = { red: gs.filter(g => g.winner === 'red').length, blue: gs.filter(g => g.winner === 'blue').length };
      const leader: Side | null = wins.red > wins.blue ? 'red' : wins.blue > wins.red ? 'blue' : null;
      const open = gs.some(g => !g.played);
      const startedAt = Date.parse(games[games.length - 1]?.started ?? '');
      const since = Math.max(Number.isFinite(startedAt) ? startedAt : -Infinity, changedAt ?? -Infinity);
      const settled = !open && checkedAt != null && Number.isFinite(since) && checkedAt - since >= FINAL_SETTLED_AFTER;
      const decided = !!leader && (round === ROUND.final
        ? wins[leader] >= 2 || (!open && (done || settled))
        : !open);
      pairings.push({
        round, instance: k, label: pairingLabel(round, k),
        bye: round === start && !games.length,
        red, blue, games: gs, wins, leader, decided,
      });
    }
    // A later round shows who went through even when the scores don't (a 0-0 forfeit, a lost score)
    if (prev) {
      for (const p of pairings) {
        for (const side of ['red', 'blue'] as const) {
          const src = prev.pairings[(side === 'red' ? 2 * p.instance - 1 : 2 * p.instance) - 1];
          const a = p[side].alliance;
          if (!src || src.bye || !a || src.decided) continue;
          const won: Side | null = src.red.alliance?.key === a.key ? 'red' : src.blue.alliance?.key === a.key ? 'blue' : null;
          if (won && p.games.length) { src.leader = won; src.decided = true; }
        }
      }
    }
    rounds.push({ round, short: SHORT[round], pairings });
  }

  const final = rounds.find(r => r.round === ROUND.final)?.pairings[0] ?? null;
  const champion = final?.decided && final.leader ? final[final.leader].alliance : null;

  const alliances = [...known.values()]
    .sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99) || a.key.localeCompare(b.key))
    .map(alliance => ({ alliance, state: stateOf(rounds, alliance, champion) }));
  return { rounds, alliances, final, champion };
}

function stateOf(rounds: BracketRound[], a: BracketAlliance, champion: BracketAlliance | null): AllianceState {
  if (champion?.key === a.key) return { kind: 'champion' };
  let last: Pairing | null = null;
  for (const r of rounds) for (const p of r.pairings) {
    if (p.red.alliance?.key === a.key || p.blue.alliance?.key === a.key) last = p;
  }
  if (!last) return { kind: 'in', round: rounds[0]?.short ?? '' };
  const side: Side = last.red.alliance?.key === a.key ? 'red' : 'blue';
  const short = SHORT[last.round];
  if (last.decided && last.leader && last.leader !== side) return { kind: 'out', round: short };
  return { kind: 'in', round: short };
}

/** The alliance a team is in, if it plays in the eliminations. */
export function allianceOf(b: Bracket, team: string | null): BracketAlliance | null {
  if (!team) return null;
  const t = team.toUpperCase();
  return b.alliances.find(x => x.alliance.teams.some(n => n.toUpperCase() === t))?.alliance ?? null;
}

/** The pairings an alliance is in, in bracket order (played, current, next known). */
export function pathOf(b: Bracket, a: BracketAlliance): Pairing[] {
  return b.rounds.flatMap(r => r.pairings.filter(p => p.red.alliance?.key === a.key || p.blue.alliance?.key === a.key));
}

/** The round to open on phones: the first one still being played, else the last one with games. */
export function currentRound(b: Bracket): number {
  const live = b.rounds.find(r => r.pairings.some(p => !p.bye && !p.decided && (p.games.length > 0 || (p.red.alliance && p.blue.alliance))));
  if (live) return live.round;
  const played = [...b.rounds].reverse().find(r => r.pairings.some(p => p.games.length));
  return (played ?? b.rounds[0]).round;
}
