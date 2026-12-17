'use client';

// Results at the top of the Live tab once the champions are known: the
// champions (VRC alliance or VEX IQ finals pair) and how the followed team did.

import { Trophy } from 'lucide-react';
import { rankMap, type LiveRanking } from '@/lib/live';
import { allianceOf, type Bracket } from '@/lib/bracket';
import { finalsRowOf, ordinal, type IqFinals } from '@/lib/iqFinals';
import { TeamName, type TeamMarks } from './MatchRow';

export function ResultSummary({ bracket, finals, rankings, marks }: {
  bracket: Bracket | null; finals: IqFinals | null; rankings: readonly LiveRanking[]; marks: TeamMarks;
}) {
  const champTeams = bracket?.champion?.teams ?? finals?.champion?.teams ?? null;
  const tied = !champTeams && finals?.tiedTop ? finals.rows.filter(r => r.place === 1) : null;
  if (!champTeams && !tied) return null;

  const me = marks.followed;
  const rank = me ? rankMap(rankings).get(me) : undefined;
  let result: string | null = null;
  if (me && bracket) {
    const a = allianceOf(bracket, me);
    const state = a && bracket.alliances.find(x => x.alliance.key === a.key)?.state;
    result = !state ? 'not in the eliminations'
      : state.kind === 'champion' ? 'Champions'
      : state.kind === 'out' ? (state.round === 'F' ? 'Runners-up' : `out in ${state.round}`)
      : `in ${state.round}`;
  } else if (me && finals) {
    const row = finalsRowOf(finals, me);
    result = !row ? 'not in the finals' : row.place ? `finals ${ordinal(row.place)} (${[`${row.score} pts`, ...row.replays.map(x => `replay ${x}`)].join(', ')})` : 'finals still to play';
  }

  return (
    <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="live-champion">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Trophy className="h-4 w-4 text-amber-500" aria-hidden="true" />
        {champTeams ? (
          <>
            <span className="font-semibold">
              Champions{bracket?.champion?.seed ? `: Alliance ${bracket.champion.seed}` : ''}
            </span>
            <span className="flex flex-wrap gap-x-1">{champTeams.map(t => <TeamName key={t} name={t} marks={marks} />)}</span>
            {finals?.champion && <span>· {finals.champion.score} pts</span>}
          </>
        ) : (
          <span className="font-semibold">
            Finals: tied for first at {tied![0].score} pts ({tied!.map(r => r.teams.join(' + ')).join(' and ')})
          </span>
        )}
      </p>
      {me && result && (
        <p data-testid="live-my-result">
          <b>{me}</b>: {rank != null ? `${ordinal(rank)} in qualifications · ` : ''}{result}
        </p>
      )}
    </div>
  );
}
