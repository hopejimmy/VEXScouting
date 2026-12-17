'use client';

// Results at the top of the Live tab once the champions are known: the
// champions (VRC alliance or VEX IQ finals pair), the Excellence award once
// awards are out, and how the followed team did (with its awards).

import Link from 'next/link';
import { Trophy } from 'lucide-react';
import { awardName, awardsOf, excellence, type EventAward } from '@/lib/eventExtras';
import { rankMap, type LiveRanking } from '@/lib/live';
import { allianceOf, type Bracket } from '@/lib/bracket';
import { finalsRowOf, ordinal, type IqFinals } from '@/lib/iqFinals';
import { TeamName, type TeamMarks } from './MatchRow';

/** Whether the summary shows (champions known, or VEX IQ finals tied for first). */
export const summaryShown = (bracket: Bracket | null, finals: IqFinals | null) =>
  !!(bracket?.champion || finals?.champion || finals?.tiedTop);

export function ResultSummary({ bracket, finals, rankings, marks, awards = [], awardsHref }: {
  bracket: Bracket | null; finals: IqFinals | null; rankings: readonly LiveRanking[]; marks: TeamMarks;
  /** The event's awards (empty until published) and the Awards tab */
  awards?: readonly EventAward[]; awardsHref?: string;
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
  const mine = awardsOf(awards, me);
  if (result && mine.length) result += ` · ${mine.map(a => awardName(a.title)).join(' · ')}`;
  const top = excellence(awards);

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
      {awards.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="live-awards">
          {top.map(a => (
            <span key={a.id}>
              <span className="font-semibold">{awardName(a.title)}</span>:{' '}
              <span className="inline-flex flex-wrap gap-x-1">{a.teams.map(t => <TeamName key={t} name={t} marks={marks} />)}</span>
            </span>
          ))}
          {awardsHref && (
            <Link href={awardsHref} replace scroll={false} className="font-medium text-amber-800 underline hover:text-amber-950">
              {top.length ? `All ${awards.length} awards` : `Awards are in (${awards.length})`}
            </Link>
          )}
        </p>
      )}
      {me && result && (
        <p data-testid="live-my-result">
          <b>{me}</b>: {rank != null ? `${ordinal(rank)} in qualifications · ` : ''}{result}
        </p>
      )}
    </div>
  );
}
