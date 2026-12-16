'use client';

// One event in the Matches list. The whole row opens the event hub; my teams'
// chips open the hub showing that team (its matches once the event started).

import Link from 'next/link';
import { Heart, MapPin, UserCheck, Users } from 'lucide-react';
import type { EventRow as Row } from '@/hooks/useEventSearch';
import { hubHref } from '@/lib/eventHub';
import { eventStatus, formatDates, formatDistance, formatPlace, isLeague, nextSession } from '@/lib/matches';

const PROGRAM = {
  VRC: { label: 'VRC', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  VEXIQ: { label: 'VEX IQ', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
} as const;
const badge = 'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium';

/** The event hub, with a way back to this list (and a team to show, for a chip). */
export function eventHref(e: Row, returnUrl: string, team?: string) {
  return hubHref(e.id, { team: team ?? null, returnUrl });
}

/** A chip for one of my teams: the hub shows that team (it finds the team's division itself). */
function TeamChip({ e, number, followed, returnUrl }: { e: Row; number: string; followed: boolean; returnUrl: string }) {
  return (
    <Link href={eventHref(e, returnUrl, number)}
      aria-label={`${number}${followed ? ' (my team)' : ' (favorite)'} at ${e.name}`}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold hover:underline ${followed
        ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
        : 'border-rose-200 bg-rose-50 text-rose-700'}`}>
      {followed ? <UserCheck className="h-3 w-3" aria-hidden="true" /> : <Heart className="h-3 w-3" aria-hidden="true" />}
      {number}
    </Link>
  );
}

export function EventRow({ event: e, today, returnUrl, myTeams, followed }: {
  event: Row;
  today: string;
  returnUrl: string;
  myTeams: string[];          // my teams at this event (followed + favorites)
  followed: string | null;    // the followed team's number in this event's program
}) {
  const status = eventStatus(e, today);
  const program = PROGRAM[e.matchType] ?? PROGRAM.VRC;
  const place = formatPlace(e);
  const next = status === 'between' ? nextSession(e.sessions, today) : null;
  const ordered = followed && myTeams.includes(followed) ? [followed, ...myTeams.filter(n => n !== followed)] : myTeams;

  return (
    <li className="relative rounded-lg border border-gray-200 bg-white p-4 shadow-sm transition hover:border-blue-300 hover:shadow">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 flex-1 text-base font-semibold text-gray-900">
          {/* Stretched link: the whole card opens the event; the chips below stay clickable on their own */}
          <Link href={eventHref(e, returnUrl)} className="after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-blue-500">
            {e.name}
          </Link>
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {status === 'today' && (
            <span className={`${badge} border-green-200 bg-green-50 text-green-700`}>
              <span className="mr-1 h-1.5 w-1.5 rounded-full bg-green-500" aria-hidden="true" />Today
            </span>
          )}
          {status === 'past' && <span className={`${badge} border-gray-200 bg-gray-50 text-gray-500`}>Past</span>}
          <span className={`${badge} ${program.cls}`}>{program.label}</span>
          {isLeague(e) && <span className={`${badge} border-amber-200 bg-amber-50 text-amber-700`}>League</span>}
          {e.level && e.level !== 'Other' && <span className={`${badge} border-purple-200 bg-purple-50 text-purple-700`}>{e.level}</span>}
        </div>
      </div>

      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-600">
        <span>{formatDates(e.startDate, e.endDate, today)}</span>
        {next && <span className="text-gray-500">next session {formatDates(next, next, today)}</span>}
        {place && <span>{place}</span>}
        {e.distanceKm != null && (
          <span className="inline-flex items-center gap-1 text-gray-700"><MapPin className="h-3.5 w-3.5" aria-hidden="true" />{formatDistance(e.distanceKm)} away</span>
        )}
        {e.teamCount != null && (
          <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" aria-hidden="true" />{e.teamCount} team{e.teamCount === 1 ? '' : 's'}</span>
        )}
        {e.divisionCount > 1 && <span>{e.divisionCount} divisions</span>}
      </p>

      {ordered.length > 0 && (
        <ul className="relative z-10 mt-2 flex flex-wrap gap-1.5" aria-label="My teams at this event">
          {ordered.map(n => (
            <li key={n}><TeamChip e={e} number={n} followed={n === followed} returnUrl={returnUrl} /></li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function EventRowSkeleton() {
  return (
    <li className="animate-pulse rounded-lg border border-gray-200 bg-white p-4" aria-hidden="true">
      <div className="h-4 w-2/3 rounded bg-gray-200" />
      <div className="mt-2 h-3 w-1/2 rounded bg-gray-100" />
    </li>
  );
}
