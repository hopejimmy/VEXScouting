'use client';

// VRC eliminations on the Live tab: champion banner, the followed team's
// alliance, the bracket (columns on desktop, one round at a time on phones)
// and the alliances by seed.

import { useState } from 'react';
import { Trophy } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { clock, rankMap, roundName, type LiveRanking } from '@/lib/live';
import { allianceOf, currentRound, pathOf, type Bracket, type BracketAlliance, type Pairing, type Side } from '@/lib/bracket';
import { TeamName, type TeamMarks } from './MatchRow';

const other = (s: Side): Side => (s === 'red' ? 'blue' : 'red');
const sideOf = (p: Pairing, a: BracketAlliance): Side | null =>
  p.red.alliance?.key === a.key ? 'red' : p.blue.alliance?.key === a.key ? 'blue' : null;
const allianceName = (a: BracketAlliance) => (a.seed ? `Alliance ${a.seed}` : 'Alliance');
const mineIn = (p: Pairing, team: string | null) =>
  !!team && [p.red.alliance, p.blue.alliance].some(a => a?.teams.some(t => t.toUpperCase() === team));

export function Eliminations({ bracket, rankings, marks }: { bracket: Bracket; rankings: readonly LiveRanking[]; marks: TeamMarks }) {
  return (
    <div className="space-y-4" data-testid="live-elims">
      <ChampionBanner bracket={bracket} marks={marks} />
      <MyAlliance bracket={bracket} marks={marks} />
      <DesktopBracket bracket={bracket} marks={marks} />
      <PhoneBracket bracket={bracket} marks={marks} />
      <Alliances bracket={bracket} rankings={rankings} marks={marks} />
    </div>
  );
}

function ChampionBanner({ bracket, marks }: { bracket: Bracket; marks: TeamMarks }) {
  const f = bracket.final;
  if (bracket.champion) {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="live-champion">
        <Trophy className="h-4 w-4 text-amber-500" aria-hidden="true" />
        <span className="font-semibold">Champions: {allianceName(bracket.champion)}</span>
        <span className="flex flex-wrap gap-x-1">{bracket.champion.teams.map(t => <TeamName key={t} name={t} marks={marks} />)}</span>
      </div>
    );
  }
  const lead = f?.leader ? f[f.leader].alliance : null;
  if (!f || !lead || !f.games.some(g => g.played)) return null;
  return (
    <p className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-800" data-testid="live-champion">
      Final: {allianceName(lead)} leads {f.wins[f.leader!]}–{f.wins[other(f.leader!)]}
    </p>
  );
}

/** The followed team's alliance: partner, what's next, the way so far. */
function MyAlliance({ bracket, marks }: { bracket: Bracket; marks: TeamMarks }) {
  const a = allianceOf(bracket, marks.followed);
  if (!a) return null;
  const path = pathOf(bracket, a);
  const state = bracket.alliances.find(x => x.alliance.key === a.key)?.state;
  const now = path.find(p => !p.decided);
  const partner = a.teams.filter(t => t.toUpperCase() !== marks.followed);
  const vs = (p: Pairing) => {
    const s = sideOf(p, a)!;
    const o = p[other(s)];
    return o.alliance ? `${allianceName(o.alliance)} (${o.alliance.teams.join(' ')})` : o.placeholder || 'to be decided';
  };
  return (
    <Card className="py-0" data-testid="live-my-alliance">
      <CardContent className="space-y-1 p-4 text-sm">
        <h3 className="font-semibold text-gray-900">
          {marks.followed} · {allianceName(a)}{partner.length ? ` with ${partner.join(', ')}` : ''}
        </h3>
        <p className="text-gray-700">
          {state?.kind === 'champion' ? 'Champions!'
            : state?.kind === 'out' ? (state.round === 'F' ? 'Runners-up' : `Out in the ${roundWord(state.round)}`)
            : now ? `${now.label} vs ${vs(now)}${nextTime(now)}`
            : 'Waiting for the next round'}
        </p>
        {path.filter(p => p.decided).length > 0 && (
          <ul className="text-gray-600">
            {path.filter(p => p.decided).map(p => {
              const s = sideOf(p, a)!;
              const won = p.leader === s;
              const games = p.games.filter(g => g.played);
              const result = games.length === 1 ? `${games[0][s]}–${games[0][other(s)]}` : `${p.wins[s]}–${p.wins[other(s)]}`;
              return <li key={p.label}>{p.label}: {won ? 'won' : 'lost'} {result} vs {vs(p)}</li>;
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const roundWord = (short: string) =>
  ({ R16: 'round of 16', QF: 'quarterfinals', SF: 'semifinals', F: 'final' } as Record<string, string>)[short] ?? short;

function nextTime(p: Pairing): string {
  const m = p.games.find(g => !g.played)?.match;
  const t = clock(m?.scheduled);
  return t ? ` at ${t}${m?.field ? ` on ${m.field}` : ''}` : '';
}

function DesktopBracket({ bracket, marks }: { bracket: Bracket; marks: TeamMarks }) {
  return (
    <div className="hidden gap-3 lg:flex" data-testid="live-bracket">
      {bracket.rounds.map(r => (
        <section key={r.round} className="flex min-w-0 flex-1 flex-col" aria-label={roundName(r.round, 'VRC')}>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">{roundName(r.round, 'VRC')}</h3>
          <div className="flex flex-1 flex-col justify-around gap-3">
            {r.pairings.map(p => <PairingBox key={p.label} pairing={p} marks={marks} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

function PhoneBracket({ bracket, marks }: { bracket: Bracket; marks: TeamMarks }) {
  // A tapped round sticks until the round being played moves on
  const live = currentRound(bracket);
  const [choice, setChoice] = useState<{ round: number; live: number } | null>(null);
  const pick = choice?.live === live ? choice.round : live;
  const shown = bracket.rounds.find(r => r.round === pick) ?? bracket.rounds[0];
  return (
    <div className="space-y-3 lg:hidden" data-testid="live-bracket-phone">
      <div role="group" aria-label="Round" className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5">
        {bracket.rounds.map(r => (
          <button key={r.round} type="button" aria-pressed={r.round === shown.round} onClick={() => setChoice({ round: r.round, live })}
            title={roundName(r.round, 'VRC')}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${r.round === shown.round ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}>
            {r.short}
          </button>
        ))}
      </div>
      <div className="space-y-2">
        {shown.pairings.filter(p => !p.bye).map(p => <PairingBox key={p.label} pairing={p} marks={marks} />)}
      </div>
    </div>
  );
}

function PairingBox({ pairing: p, marks }: { pairing: Pairing; marks: TeamMarks }) {
  // A bye keeps its place, so the next round's boxes line up between their two sources
  if (p.bye) return <div className="invisible h-[5.25rem]" aria-hidden="true" />;
  const mine = mineIn(p, marks.followed);
  const time = p.decided ? '' : nextTime(p).replace(/^ at /, '');
  return (
    <div data-testid="live-pairing" data-pairing={p.label}
      className={`rounded-md border bg-white text-sm ${mine ? 'border-indigo-300 ring-1 ring-indigo-200' : 'border-gray-200'}`}>
      <div className="flex justify-between gap-2 px-2 pt-1 text-[11px] text-gray-500">
        <span className="font-medium">{p.label}</span>
        <span className="truncate">{time}</span>
      </div>
      <SlotRow pairing={p} side="red" marks={marks} />
      <SlotRow pairing={p} side="blue" marks={marks} />
    </div>
  );
}

function SlotRow({ pairing: p, side, marks }: { pairing: Pairing; side: Side; marks: TeamMarks }) {
  const slot = p[side];
  const won = p.decided && p.leader === side;
  const lost = p.decided && !!p.leader && p.leader !== side;
  return (
    <div className={`flex items-center gap-2 border-l-4 px-2 py-1 ${side === 'red' ? 'border-red-400' : 'border-blue-400'} ${lost ? 'opacity-50' : ''} ${won ? 'font-semibold' : ''}`}>
      <span className="w-5 shrink-0 text-xs text-gray-500">
        {slot.alliance?.seed != null && <><span className="sr-only">Alliance </span>{slot.alliance.seed}</>}
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap gap-x-1">
        {slot.alliance
          ? slot.alliance.teams.map(t => <TeamName key={t} name={t} marks={marks} />)
          : <span className="italic text-gray-400">{slot.placeholder || 'To be decided'}</span>}
      </span>
      <span className="flex shrink-0 gap-1.5 tabular-nums">
        {p.games.filter(g => g.played).map(g => (
          <span key={g.match.matchnum} className={g.winner === side ? 'font-bold text-gray-900' : 'text-gray-500'}>{g[side]}</span>
        ))}
      </span>
    </div>
  );
}

function Alliances({ bracket, rankings, marks }: { bracket: Bracket; rankings: readonly LiveRanking[]; marks: TeamMarks }) {
  const ranks = rankMap(rankings);
  return (
    <Card className="py-0" data-testid="live-alliances">
      <CardContent className="p-4">
        <h3 className="mb-1 text-sm font-semibold text-gray-900">Alliances</h3>
        <p className="mb-2 text-xs text-gray-500">Seeds from the elimination schedule; qualification rank in brackets.</p>
        <ul className="divide-y divide-gray-100 text-sm">
          {bracket.alliances.map(({ alliance: a, state }) => (
            <li key={a.key} className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 ${state.kind === 'out' ? 'text-gray-500' : ''}`}>
              <span className="w-6 shrink-0 font-semibold tabular-nums text-gray-900">{a.seed ?? '–'}</span>
              <span className="flex min-w-0 flex-1 flex-wrap gap-x-2">
                {a.teams.map(t => (
                  <span key={t} className="inline-flex items-center gap-1">
                    <TeamName name={t} marks={marks} />
                    {ranks.get(t.toUpperCase()) != null && <span className="text-xs text-gray-500">(#{ranks.get(t.toUpperCase())})</span>}
                  </span>
                ))}
              </span>
              <span className="text-xs">
                {state.kind === 'champion' ? <span className="font-semibold text-amber-700">Champions</span>
                  : state.kind === 'out' ? (state.round === 'F' ? 'Runners-up' : `Out in ${state.round}`)
                  : `In ${state.round}`}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
