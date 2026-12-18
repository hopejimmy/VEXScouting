'use client';

// One match on the Live tab.
// VRC:    Q12  10:42 · Field 2 │ 1234A 5678B  42 – 37  9012C 3456D   (winner bold, loser dimmed)
// VEX IQ: Q12  10:42 · Field 1 │ 1234A + 5678B · 34 pts              (one shared score)

import Link from 'next/link';
import { Star } from 'lucide-react';
import { clock, isScored, matchKey, matchLabel, winner, type LiveAlliance, type LiveMatch, type Program } from '@/lib/live';

export interface TeamMarks {
  onOpenMatch?: () => void;
  matchHref?: (key: string) => string;
  /** The followed (or viewed) team, upper-cased */
  followed: string | null;
  /** Favorites, upper-cased */
  favorites: ReadonlySet<string>;
  /** Where a team's number links (its matches on the My team tab); plain text without it */
  href?: (team: string) => string;
  /** When a match not started yet should start, while the event runs late (else null: its scheduled time) */
  estimate?: (m: LiveMatch) => number | null;
}

/** A team number as a link to that team's matches, or plain text without `marks.href` */
export function TeamLink({ team, marks, className = '', children }: {
  team: string; marks: TeamMarks; className?: string; children: React.ReactNode;
}) {
  if (!marks.href) return <span className={className}>{children}</span>;
  return <Link href={marks.href(team)} className={`relative pointer-events-auto hover:underline ${className}`}>{children}</Link>;
}

export function TeamName({ name, sitting, marks }: { name: string; sitting?: boolean; marks: TeamMarks }) {
  const n = name.toUpperCase();
  const me = n === marks.followed;
  const fav = marks.favorites.has(n);
  return (
    <span className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1 ${me ? 'bg-indigo-100 font-bold text-indigo-800' : ''} ${sitting ? 'line-through opacity-60' : ''}`}
      title={sitting ? `${name} sits out` : undefined} data-team={n}>
      {fav && <Star className="h-3 w-3 fill-amber-400 text-amber-400" role="img" aria-label="favorite" />}
      <TeamLink team={n} marks={marks}>{name}</TeamLink>
    </span>
  );
}

function Teams({ alliance, marks, align, stacked }: { alliance: LiveAlliance | undefined; marks: TeamMarks; align: 'left' | 'right'; stacked: boolean }) {
  if (!alliance) return <span />;
  return (
    <span className={`flex min-w-0 flex-col gap-0.5 ${stacked ? '' : 'sm:flex-row sm:flex-wrap sm:gap-x-1'} ${align === 'right' ? `items-end ${stacked ? '' : 'sm:justify-end'}` : 'items-start'}`}>
      {alliance.teams.map(t => <TeamName key={t.team.id ?? t.team.name} name={t.team.name} sitting={t.sitting} marks={marks} />)}
    </span>
  );
}

export function MatchRow({ match, program, marks, onField = false, compact = false }: {
  match: LiveMatch;
  program: Program;
  marks: TeamMarks;
  onField?: boolean;
  /** In a narrow card: a narrower label, teams always one per line */
  compact?: boolean;
}) {
  const scored = isScored(match);
  // Running late: an upcoming match shows its estimated time (~), its scheduled time in the tooltip
  const est = marks.estimate?.(match) ?? null;
  const when = est != null ? `~${clock(new Date(est).toISOString())}` : clock(match.started ?? match.scheduled);
  const tip = [est != null ? `Scheduled ${clock(match.scheduled)}, estimated from the current delay` : '', match.field ?? ''].filter(Boolean).join(' · ');
  const red = match.alliances.find(a => a.color === 'red');
  const blue = match.alliances.find(a => a.color === 'blue');
  const win = winner(match, program);
  const dim = (c: 'red' | 'blue') => (win && win !== 'tie' && win !== c ? 'opacity-50' : '');
  const strong = (c: 'red' | 'blue') => (win === c ? 'font-bold' : '');

  return (
    <div className="relative flex items-center gap-2 rounded py-2 text-sm hover:bg-gray-50 sm:gap-3 [&>div]:pointer-events-none" data-match={matchLabel(match)}>
      {marks.matchHref && <Link href={marks.matchHref(matchKey(match))} onNavigate={marks.onOpenMatch} scroll={false} prefetch={false}
        className="absolute inset-0 rounded focus-visible:ring-2" aria-label={`Match details for ${matchLabel(match)}`} />}
      <div className={`shrink-0 ${compact ? 'w-20' : 'w-20 sm:w-36'}`}>
        <div className="flex items-center gap-1 font-semibold text-gray-900">
          {onField && <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-green-500" role="img" aria-label="on the field" />}
          {matchLabel(match)}
        </div>
        <div className="truncate text-xs text-gray-500" title={tip || undefined}>
          {when}{when && match.field ? ' · ' : ''}{match.field ?? ''}
        </div>
      </div>
      {program === 'VEXIQ' ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="flex flex-wrap items-center gap-x-1">
            {match.alliances.flatMap(a => a.teams).map((t, i) => (
              <span key={t.team.id ?? t.team.name} className="inline-flex items-center gap-1">
                {i > 0 && <span className="text-gray-400">+</span>}
                <TeamName name={t.team.name} sitting={t.sitting} marks={marks} />
              </span>
            ))}
          </span>
          <span className={`ml-auto whitespace-nowrap tabular-nums ${scored ? 'font-semibold text-gray-900' : 'text-gray-400'}`}>
            {scored ? `${Math.max(...match.alliances.map(a => a.score))} pts` : '–'}
          </span>
        </div>
      ) : (
        <div className="grid min-w-0 flex-1 grid-cols-[1fr_auto_1fr] items-center gap-1 sm:gap-2">
          <span className={`flex justify-end border-r-4 border-red-400 pr-1 text-red-900 sm:pr-2 ${dim('red')} ${strong('red')}`}>
            <Teams alliance={red} marks={marks} align="right" stacked={compact} />
          </span>
          <span className="whitespace-nowrap text-center tabular-nums">
            {scored ? (
              <>
                <span className={`${strong('red')} ${dim('red')} text-red-700`}>{red?.score ?? 0}</span>
                <span className="mx-1 text-gray-400">–</span>
                <span className={`${strong('blue')} ${dim('blue')} text-blue-700`}>{blue?.score ?? 0}</span>
                {win === 'tie' && <span className="ml-1 text-xs text-gray-500">tie</span>}
              </>
            ) : <span className="text-gray-400">vs</span>}
          </span>
          <span className={`flex justify-start border-l-4 border-blue-400 pl-1 text-blue-900 sm:pl-2 ${dim('blue')} ${strong('blue')}`}>
            <Teams alliance={blue} marks={marks} align="left" stacked={compact} />
          </span>
        </div>
      )}
    </div>
  );
}
