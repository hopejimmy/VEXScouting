'use client';

// The Awards tab: each award with its winning team(s) and what it qualifies
// for; teams open My team. Also the followed team's awards as chips (hub
// header) and as a strip (My team tab).

import Link from 'next/link';
import { Star, Trophy } from 'lucide-react';
import type { UseQueryResult } from '@tanstack/react-query';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { TeamMarks } from '@/components/event/live/MatchRow';
import { awardName, awardShort, qualifiesFor, type EventAward, type EventAwards } from '@/lib/eventExtras';
import type { ExtrasLoadError, ExtrasResult } from '@/hooks/useEventExtras';
import { Empty, LoadError } from './EventSkillsView';

export function EventAwardsView({ q, marks, teamHref }: {
  q: UseQueryResult<ExtrasResult<EventAwards>, ExtrasLoadError>;
  marks: TeamMarks;
  teamHref: (team: string) => string;
}) {
  const data = q.data?.data;
  if (!data) {
    if (!q.error) {
      return (
        <div className="space-y-2" aria-hidden="true">
          {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-14 w-full" />)}
        </div>
      );
    }
    return <LoadError error={q.error} retry={() => q.refetch()} busy={q.isFetching} />;
  }
  if (!data.awards.length) {
    return (
      <Empty>
        {data.phase === 'finished' ? 'No awards were published for this event.'
          : 'Awards aren’t out yet. They’re usually announced at the end of the event and show here soon after.'}
      </Empty>
    );
  }
  return (
    <Card className="py-0" data-testid="awards-tab">
      <CardContent className="p-0">
        <ul className="divide-y divide-gray-100">
          {data.awards.map(a => {
            const mine = !!marks.followed && a.teams.includes(marks.followed);
            const qual = qualifiesFor(a.qualifications);
            return (
              <li key={a.id} className={`flex flex-wrap items-start gap-x-4 gap-y-1 px-4 py-3 ${mine ? 'bg-indigo-50' : ''}`} data-testid="award-row">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 font-medium text-gray-900">
                    <Trophy className={`h-4 w-4 shrink-0 ${/excellence|champion/i.test(a.title) ? 'text-amber-500' : 'text-gray-400'}`} aria-hidden="true" />
                    {awardName(a.title)}
                  </p>
                  {qual && <p className="mt-0.5 text-xs text-emerald-700">{qual}</p>}
                </div>
                <p className="flex flex-wrap gap-x-2 gap-y-1 text-sm">
                  {a.teams.map(n => {
                    const me = n === marks.followed;
                    return (
                      <Link key={n} href={teamHref(n)} replace scroll={false} data-team={n}
                        className={`inline-flex items-center gap-0.5 rounded px-1 hover:underline ${me ? 'bg-indigo-100 font-bold text-indigo-800' : 'text-gray-900'}`}>
                        {marks.favorites.has(n) && <Star className="h-3 w-3 fill-amber-400 text-amber-400" role="img" aria-label="favorite" />}
                        {n}
                      </Link>
                    );
                  })}
                </p>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

/** The team's awards as small chips ("🏆 Excellence"), for the hub header; links to the Awards tab. */
export function AwardChips({ awards, href }: { awards: readonly EventAward[]; href: string }) {
  if (!awards.length) return null;
  return (
    <Link href={href} replace scroll={false} data-testid="hub-team-awards"
      className="inline-flex flex-wrap items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-sm text-amber-900 hover:bg-amber-100">
      <Trophy className="h-4 w-4 text-amber-500" aria-hidden="true" />
      <span className="sr-only">Awards: </span>
      {awards.map((a, i) => <span key={a.id}>{i ? ' · ' : ''}{awardShort(a.title)}</span>)}
    </Link>
  );
}

/** The viewed team's awards at this event, for the My team tab. */
export function TeamAwardsStrip({ team, awards }: { team: string; awards: readonly EventAward[] }) {
  if (!awards.length) return null;
  return (
    <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="team-awards">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Trophy className="h-4 w-4 text-amber-500" aria-hidden="true" />
        <b>{team}</b> won
        {awards.map((a, i) => {
          const q = qualifiesFor(a.qualifications);
          return (
            <span key={a.id}>
              {i ? '· ' : ''}<b>{awardName(a.title)}</b>{q ? <span className="text-amber-800"> ({q.replace(/^Qualifies/, 'qualifies')})</span> : null}
            </span>
          );
        })}
      </p>
    </div>
  );
}
