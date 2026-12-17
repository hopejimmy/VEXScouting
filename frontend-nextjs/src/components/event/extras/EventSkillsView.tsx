'use client';

// The Skills tab: the event's own skills ranking (RobotEvents' official order),
// each team's total, best driver and autonomous score with attempts. The
// followed team stands out, favorites carry a star; a grade filter when the
// event has more than one grade. Refreshes during the event.

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Loader2, Star } from 'lucide-react';
import type { UseQueryResult } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ago, useNow } from '@/components/event/live/LiveView';
import type { TeamMarks } from '@/components/event/live/MatchRow';
import { retryable } from '@/lib/live';
import { gradeLabel, skillsGrades, skillsRows, type EventSkills, type SkillsKind } from '@/lib/eventExtras';
import type { ExtrasLoadError, ExtrasResult } from '@/hooks/useEventExtras';

const th = 'px-2 py-2 text-left text-xs font-medium uppercase tracking-wide text-gray-500';
const td = 'px-2 py-1.5 tabular-nums';

export function EventSkillsView({ q, marks, teamHref }: {
  q: UseQueryResult<ExtrasResult<EventSkills>, ExtrasLoadError>;
  marks: TeamMarks;
  /** The My team tab on a team */
  teamHref: (team: string) => string;
}) {
  const now = useNow(10_000);
  const [grade, setGrade] = useState<string | null>(null);
  const data = q.data?.data;
  const grades = useMemo(() => skillsGrades(data?.teams ?? []), [data]);
  const shown = grades.length > 1 && grade && grades.includes(grade) ? grade : null;
  const rows = useMemo(() => skillsRows(data?.teams ?? [], shown), [data, shown]);

  if (!data) {
    if (!q.error) return <SkillsSkeleton />;
    return <LoadError error={q.error} retry={() => q.refetch()} busy={q.isFetching} />;
  }
  if (!data.teams.length) {
    return (
      <Empty>
        {data.phase === 'upcoming' ? 'Skills results show here once the event starts.'
          : data.phase === 'live' ? 'No skills runs yet. Results show here as teams play their skills runs.'
          : 'This event has no skills results.'}
      </Empty>
    );
  }
  const checked = data.checkedAt ? Date.parse(data.checkedAt) : null;
  return (
    <div className="space-y-3" data-testid="skills-tab">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <p className="text-gray-800"><b>{data.teams.length}</b> team{data.teams.length === 1 ? '' : 's'} with skills runs</p>
        {grades.length > 1 && (
          <div role="group" aria-label="Grade" className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5">
            {[null, ...grades].map(g => (
              <button key={g ?? 'all'} type="button" aria-pressed={shown === g} onClick={() => setGrade(g)}
                className={`rounded-md px-3 py-1 text-sm font-medium ${shown === g ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}>
                {g ? gradeLabel(g) : 'All'}
              </button>
            ))}
          </div>
        )}
        <p className="ml-auto inline-flex items-center gap-2 text-gray-500" data-testid="skills-fresh">
          {q.isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {data.phase === 'finished' ? 'Final results' : checked != null ? `Updated ${ago(now - checked)}` : null}
        </p>
      </div>
      {q.error && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {q.error.message}. Showing the last results{retryable(q.error.status) ? '; trying again shortly' : ''}.
        </p>
      )}
      <Card className="py-0">
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Skills ranking">
              <thead className="border-b border-gray-200">
                <tr>
                  <th className={th} scope="col" title={shown ? `Place in ${gradeLabel(shown)} (event rank)` : 'Event skills rank'}>
                    <span aria-hidden="true">#</span><span className="sr-only">{shown ? `Place in ${gradeLabel(shown)}` : 'Rank'}</span>
                  </th>
                  <th className={th} scope="col">Team</th>
                  <th className={th} scope="col" title="Best driver + best autonomous">Total</th>
                  <th className={th} scope="col" title="Best driver score (attempts)">Driver</th>
                  <th className={th} scope="col" title="Best autonomous coding score (attempts)">
                    <span aria-hidden="true">Auton</span><span className="sr-only">Autonomous</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map(r => {
                  const n = r.team.number.toUpperCase();
                  const me = n === marks.followed;
                  return (
                    <tr key={r.team.id ?? n} className={me ? 'bg-indigo-50' : undefined} data-team={n} data-testid="skills-row">
                      <td className={`${td} whitespace-nowrap`}>
                        <span className="font-semibold text-gray-900">{shown ? r.place : r.rank}</span>
                        {shown && r.place !== r.rank && <>{' '}<span className="text-xs text-gray-400" title="Event rank"><span className="sr-only">event rank </span>#{r.rank}</span></>}
                      </td>
                      <td className={`${td} whitespace-nowrap`}>
                        <Link href={teamHref(n)} replace scroll={false}
                          className={`inline-flex items-center gap-0.5 hover:underline ${me ? 'font-bold text-indigo-800' : 'text-gray-900'}`}>
                          {marks.favorites.has(n) && <Star className="h-3 w-3 fill-amber-400 text-amber-400" role="img" aria-label="favorite" />}
                          {r.team.number}
                        </Link>
                        {!shown && grades.length > 1 && r.team.grade && <>{' '}<span className="text-xs text-gray-400">{r.team.grade}</span></>}
                      </td>
                      <td className={`${td} font-semibold text-gray-900`}>{r.total}</td>
                      <td className={td}><Score kind={r.driver} /></td>
                      <td className={td}><Score kind={r.programming} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
      <p className="text-xs text-gray-500">Best score of each kind; ×n is the number of attempts. The order is the event&apos;s official skills ranking.</p>
    </div>
  );
}

function Score({ kind }: { kind: SkillsKind }) {
  if (!kind.attempts) return <span className="text-gray-400" title="Not tried yet"><span aria-hidden="true">—</span><span className="sr-only">not tried</span></span>;
  return (
    <span className="whitespace-nowrap">
      {kind.score}{' '}
      <span className="text-xs text-gray-400" title={`${kind.attempts} attempt${kind.attempts === 1 ? '' : 's'}`}>
        <span aria-hidden="true">×{kind.attempts}</span><span className="sr-only">({kind.attempts} attempt{kind.attempts === 1 ? '' : 's'})</span>
      </span>
    </span>
  );
}

export function LoadError({ error, retry, busy }: { error: ExtrasLoadError; retry: () => void; busy: boolean }) {
  const again = retryable(error.status);
  return (
    <Card className={`py-0 ${again ? 'border-amber-200 bg-amber-50' : 'border-red-200 bg-red-50'}`}>
      <CardContent className="p-6 text-center">
        <p className={again ? 'text-amber-900' : 'text-red-900'}>{error.message}</p>
        {again ? (
          <p className="mt-1 inline-flex items-center gap-2 text-sm text-amber-800"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Trying again shortly…</p>
        ) : (
          <Button variant="outline" className="mt-3 bg-white" onClick={retry} disabled={busy}>Try again</Button>
        )}
      </CardContent>
    </Card>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Card className="border-dashed py-0">
      <CardContent className="p-10 text-center text-gray-700">{children}</CardContent>
    </Card>
  );
}

function SkillsSkeleton() {
  return (
    <div className="space-y-3" aria-hidden="true">
      <Skeleton className="h-6 w-1/3" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
