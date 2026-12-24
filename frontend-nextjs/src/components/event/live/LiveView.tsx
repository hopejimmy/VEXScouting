'use client';

// The event hub's Live tab for one division: progress, freshness, the matches
// on the field / up next / just played, my teams' matches, the schedule in
// time blocks and the standings (side by side on desktop, a segment on
// phones). Final rounds (VRC eliminations, VEX IQ finals) are a plain list
// for now, under their own segment. Everything comes from one poll of
// GET /api/events/:id/live (useLiveDivision).

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight, Loader2, RefreshCw, Trophy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useLiveDivision, willRetry, type LiveResult } from '@/hooks/useLiveDivision';
import {
  ROUND, behind, byOrder, clock, estimatedStart, lateBy, scheduleDelay, skipped, matchKey, defaultSegment, isFinalRound, isPractice, isQualification, isScored, matchLabel, matchTeams,
  localDay, matchesOf, nowAndNext, polls, qualProgress, quietFor, rankMap, rankMoves, roundName, stageOf, standings, timeBlocks, dayLabel,
  type LiveDivision, type LiveMatch, type Program, type Segment, type Stage,
} from '@/lib/live';
import { buildBracket } from '@/lib/bracket';
import { iqFinals } from '@/lib/iqFinals';
import type { EventAward } from '@/lib/eventExtras';
import { Eliminations } from './Bracket';
import { IqFinalsBoard } from './IqFinals';
import { ResultSummary, summaryShown } from './ResultSummary';
import { MatchRow, type TeamMarks } from './MatchRow';
import { MatchDetail } from './MatchDetail';
import { Standings } from './Standings';

/** A clock for "updated 40 s ago" and the on-field window. */
export function useNow(everyMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${Math.floor(s / 10) * 10} s ago`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
}

// Rank movement: the ranks last seen per division, kept while the page is open
// (tab changes unmount this view), and the moves of the last change.
const seenRanks = new Map<string, { ranks: Map<string, number>; moves: Map<string, number> }>();
const sameRanks = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) =>
  a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

function useRankMoves(key: string, data: LiveDivision | undefined): ReadonlyMap<string, number> {
  return useMemo(() => {
    if (!data?.rankings.length) return new Map();
    const ranks = rankMap(data.rankings);
    const seen = seenRanks.get(key);
    if (!seen) {
      seenRanks.set(key, { ranks, moves: new Map() });
      return new Map();
    }
    if (sameRanks(seen.ranks, ranks)) return seen.moves;
    const moves = rankMoves(seen.ranks, data.rankings);
    seenRanks.set(key, { ranks, moves });
    return moves;
  }, [key, data]);
}

export interface LiveViewProps {
  detail?: string;
  season?: string;
  closeDetail: () => void;
  eventId: string;
  program: Program;
  division: { id: number; name: string } | null;
  /** Looking up the followed team's division */
  divisionPending?: boolean;
  marks: TeamMarks;
  /** The followed team and favorites at this event, upper-cased */
  myTeams: readonly string[];
  /** The event's awards (empty until published) and the Awards tab */
  awards?: readonly EventAward[];
  awardsHref?: string;
}

export function LiveView({ detail, season, closeDetail, eventId, program, division, divisionPending = false, marks, myTeams, awards = [], awardsHref }: LiveViewProps) {
  const q = useLiveDivision(eventId, division?.id ?? null);

  if (divisionPending) {
    return (
      <div className="space-y-3" aria-busy="true">
        <p className="inline-flex items-center gap-2 text-sm text-gray-600"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Finding {marks.followed}&apos;s division…</p>
        <LiveSkeleton />
      </div>
    );
  }
  if (!division) {
    return <Empty>Divisions and the match schedule aren&apos;t out yet. They usually appear on the morning of the event.</Empty>;
  }
  if (!q.data) {
    const err = q.error;
    if (!err) return <LiveSkeleton />;
    if (err.status === 404) {
      return (
        <Empty>
          RobotEvents has no results for {division.name} of this event.
          <div><Button variant="outline" className="mt-4" onClick={() => q.refetch()} disabled={q.isFetching}>Try again</Button></div>
        </Empty>
      );
    }
    const retrying = willRetry(err);
    return (
      <Card className={`py-0 ${retrying ? 'border-amber-200 bg-amber-50' : 'border-red-200 bg-red-50'}`}>
        <CardContent className="p-6 text-center">
          <p className={retrying ? 'text-amber-900' : 'text-red-900'}>{err.message}</p>
          {retrying
            ? <p className="mt-1 inline-flex items-center gap-2 text-sm text-amber-800"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Trying again shortly…</p>
            : <Button variant="outline" className="mt-3 bg-white" onClick={() => q.refetch()} disabled={q.isFetching}>Try again</Button>}
        </CardContent>
      </Card>
    );
  }
  const { matches, tier } = q.data.data;
  const match = detail ? matches.find(m => matchKey(m) === detail) : undefined;
  return (
    <>
      {detail && <MatchDetail match={match} program={program} marks={marks} season={season} close={closeDetail}
        upcoming={!!match && tier !== 'done' && !match.started && !isScored(match) && !skipped(matches).has(match.id)} />}
      <LiveBody key={`${eventId}:${division.id}`} result={q.data} program={program} marks={marks} myTeams={myTeams}
      refetch={() => q.refetch()} fetching={q.isFetching} refused={q.error} awards={awards} awardsHref={awardsHref} />
    </>
  );
}

function LiveBody({ result, program, marks: baseMarks, myTeams, refetch, fetching, refused, awards, awardsHref }: {
  result: LiveResult;
  program: Program;
  marks: TeamMarks;
  myTeams: readonly string[];
  refetch: () => void;
  fetching: boolean;
  refused: Error | null;
  awards: readonly EventAward[];
  awardsHref?: string;
}) {
  const { data } = result;
  const now = useNow(10_000);
  const stage = stageOf(data.matches);
  const hasFinals = data.matches.some(isFinalRound);
  const moves = useRankMoves(`${data.eventId}:${data.divisionId}`, data);
  const rows = useMemo(() => standings(data.rankings, data.matches, moves), [data, moves]);
  const progress = qualProgress(data.matches);
  // Running late: upcoming rows show estimated times (scheduled + the current delay)
  // (a stalled field makes it later as time goes by: behind)
  const schedDelay = useMemo(() => scheduleDelay(data.matches), [data.matches]);
  const delay = useMemo(() => behind(schedDelay, now), [schedDelay, now]);
  const marks = useMemo<TeamMarks>(() => (delay ? { ...baseMarks, estimate: (m: LiveMatch) => estimatedStart(m, delay) } : baseMarks), [baseMarks, delay]);
  const nextAt = progress.next ? estimatedStart(progress.next, delay) : null;
  const onEventDay = data.tier === 'hot' || data.tier === 'warm';
  const quiet = onEventDay ? quietFor(data.matches, now) : null;
  const finished = data.tier === 'done';
  const stopped = !polls(data.tier) || (!!refused && !willRetry(refused));   // no more polling: offer Refresh
  // VRC eliminations as a bracket; anything that doesn't fit it stays a list by round
  // (a Final of one game is over 15 min after its result with no new game listed, in server time)
  const bracket = useMemo(() => (program === 'VRC'
    ? buildBracket(data.matches, { done: finished, checkedAt: result.checkedAt, changedAt: data.changedAt ? Date.parse(data.changedAt) : null })
    : null), [data.matches, data.changedAt, program, finished, result.checkedAt]);
  const finals = useMemo(() => (program === 'VEXIQ' ? iqFinals(data.matches, { done: finished, ranks: rankMap(data.rankings) }) : null), [data.matches, data.rankings, program, finished]);

  // The segment follows the stage; a choice sticks until the stage changes
  const [choice, setChoice] = useState<{ segment: Segment; stage: Stage } | null>(null);
  const segment: Segment = hasFinals && choice?.stage === stage ? choice.segment : hasFinals ? defaultSegment(stage) : 'quals';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <p className="text-gray-800" data-testid="live-progress">
          {progress.total ? (
            <>
              <b>Qualifications {progress.played} / {progress.total}</b> played
              {progress.next && (
                <span className="text-gray-600">
                  {' · next '}<b>{matchLabel(progress.next)}</b>
                  {progress.next.field ? ` on ${progress.next.field}` : ''}
                  {nextAt != null ? ` at ~${clock(new Date(nextAt).toISOString())}` : progress.next.scheduled ? ` at ${clock(progress.next.scheduled)}` : ''}
                  {nextAt != null && delay && (
                    <span className="text-amber-700" data-testid="live-late"
                      title={`Scheduled ${clock(progress.next.scheduled)}. Times marked ~ are the schedule plus the current delay.`}>
                      {` · running ~${lateBy(delay.ms)} late`}
                    </span>
                  )}
                </span>
              )}
            </>
          ) : !data.matches.length ? 'Match schedule not out yet' : stage === 'none' ? 'Practice matches only so far' : null}
        </p>
        <p className="ml-auto inline-flex items-center gap-2 text-gray-500" data-testid="live-fresh">
          {fetching && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          <span>Updated {ago(now - result.checkedAt)}</span>
          {stopped && (
            <Button variant="outline" size="sm" className="h-7 px-2" onClick={refetch} disabled={fetching} aria-label="Refresh results">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          )}
        </p>
      </div>

      {(quiet != null || refused) && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="live-note">
          {refused
            ? `${refused.message}. Showing the last results${willRetry(refused) ? '; trying again shortly' : ''}.`
            : `No new results for ${quiet} min.`}
        </p>
      )}
      {stage === 'between' && !finished && (
        <p className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
          Qualifications done: {program === 'VRC' ? 'alliance selection next' : 'finals next'}.
        </p>
      )}

      {awards.length > 0 && awardsHref && !summaryShown(bracket, finals) && (
        <Link href={awardsHref} replace scroll={false} data-testid="live-awards-badge"
          className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-sm font-medium text-amber-900 hover:bg-amber-100">
          <Trophy className="h-4 w-4 text-amber-500" aria-hidden="true" />Awards are in · see all {awards.length}
        </Link>
      )}
      <ResultSummary bracket={bracket} finals={finals} rankings={data.rankings} marks={marks} awards={awards} awardsHref={awardsHref} />

      {hasFinals && (
        <div role="group" aria-label="Stage" className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5">
          {(['quals', 'finals'] as const).map(s => (
            <button key={s} type="button" aria-pressed={segment === s}
              onClick={() => setChoice({ segment: s, stage })}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${segment === s ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}>
              {s === 'quals' ? 'Qualifications' : program === 'VRC' ? 'Eliminations' : 'Finals'}
            </button>
          ))}
        </div>
      )}

      {segment === 'finals' ? (
        bracket ? (
          <>
            <Eliminations bracket={bracket} rankings={data.rankings} marks={marks} />
            <details className="group rounded-md border border-gray-200 bg-white" data-testid="live-elim-list">
              <summary className="cursor-pointer select-none px-4 py-2 text-sm font-medium text-gray-700">All elimination matches</summary>
              <div className="border-t border-gray-100 p-3"><FinalRounds matches={data.matches} program={program} marks={marks} /></div>
            </details>
          </>
        ) : finals ? (
          <>
            <IqFinalsBoard finals={finals} rankings={data.rankings} marks={marks} />
            <details className="group rounded-md border border-gray-200 bg-white" data-testid="live-elim-list">
              <summary className="cursor-pointer select-none px-4 py-2 text-sm font-medium text-gray-700">All finals matches</summary>
              <div className="border-t border-gray-100 p-3"><FinalRounds matches={data.matches} program={program} marks={marks} /></div>
            </details>
          </>
        ) : <FinalRounds matches={data.matches} program={program} marks={marks} />
      ) : !data.matches.length ? (
        <Empty>The match schedule isn&apos;t out yet. It usually appears on the morning of the event{polls(data.tier) ? '; this page checks again on its own' : ''}.</Empty>
      ) : (
        <Qualifications data={data} program={program} marks={marks} myTeams={myTeams} rows={rows} now={now} finished={finished} />
      )}
    </div>
  );
}

function Qualifications({ data, program, marks, myTeams, rows, now, finished }: {
  data: LiveDivision; program: Program; marks: TeamMarks; myTeams: readonly string[];
  rows: ReturnType<typeof standings>; now: number; finished: boolean;
}) {
  const nn = nowAndNext(data.matches.filter(m => !isFinalRound(m)), now);
  const mine = useMemo(() => matchesOf(data.matches.filter(isQualification), new Set(myTeams)), [data.matches, myTeams]);
  const [pane, setPane] = useState<'matches' | 'standings'>('matches');   // phones

  return (
    <div className="space-y-4">
      {!finished && (nn.onField.length > 0 || nn.upNext.length > 0 || nn.justPlayed.length > 0) && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <MatchCard title={nn.onField.length ? 'On the field' : 'Up next'} testId="live-now"
            matches={nn.onField.length ? nn.onField : nn.upNext.slice(0, 1)} program={program} marks={marks} onField={nn.onField.length > 0} />
          <MatchCard title={nn.onField.length ? 'Up next' : 'After that'} testId="live-next"
            matches={nn.onField.length ? nn.upNext : nn.upNext.slice(1)} program={program} marks={marks} />
          <MatchCard title="Just played" testId="live-played" matches={nn.justPlayed} program={program} marks={marks} />
        </div>
      )}

      {mine.length > 0 && (
        <Card className="py-0" data-testid="live-mine">
          <CardContent className="p-4">
            <h3 className="mb-1 text-sm font-semibold text-gray-900">My teams&apos; matches</h3>
            <MyMatches matches={mine} program={program} marks={marks} />
          </CardContent>
        </Card>
      )}

      <div role="group" aria-label="View" className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5 lg:hidden">
        {(['matches', 'standings'] as const).map(p => (
          <button key={p} type="button" aria-pressed={pane === p} onClick={() => setPane(p)}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${pane === p ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'}`}>
            {p === 'matches' ? 'Schedule' : 'Standings'}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className={`min-w-0 ${pane === 'matches' ? '' : 'hidden lg:block'}`}>
          <Schedule matches={data.matches.filter(m => !isFinalRound(m))} program={program} marks={marks} myTeams={myTeams} />
        </div>
        <div className={`min-w-0 ${pane === 'standings' ? '' : 'hidden lg:block'}`}>
          <Card className="py-0">
            <CardContent className="p-4">
              <h3 className="mb-2 text-sm font-semibold text-gray-900">Standings</h3>
              {rows.length
                ? <Standings rows={rows} program={program} marks={marks} />
                : <p className="text-sm text-gray-600">Standings appear after the first scored qualification match.</p>}
              {data.rankingsAt && rows.length > 0 && (
                <p className="mt-2 text-xs text-gray-500">Movement (▲▼) since the previous standings seen on this page.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function MatchCard({ title, matches, program, marks, onField = false, testId }: {
  title: string; matches: LiveMatch[]; program: Program; marks: TeamMarks; onField?: boolean; testId: string;
}) {
  return (
    <Card className="py-0" data-testid={testId}>
      <CardContent className="p-4">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{title}</h3>
        {matches.length
          ? <div className="divide-y divide-gray-100">{matches.map(m => <MatchRow key={matchKey(m)} match={m} program={program} marks={marks} onField={onField} compact />)}</div>
          : <p className="py-2 text-sm text-gray-500">–</p>}
      </CardContent>
    </Card>
  );
}

/** My teams' matches: the next ones first, then the ones played (newest first) behind a toggle. */
function MyMatches({ matches, program, marks }: { matches: LiveMatch[]; program: Program; marks: TeamMarks }) {
  const [showPlayed, setShowPlayed] = useState(false);
  const upcoming = matches.filter(m => !isScored(m));
  const played = matches.filter(isScored).reverse();
  return (
    <div>
      {upcoming.length
        ? <div className="divide-y divide-gray-100">{upcoming.map(m => <MatchRow key={matchKey(m)} match={m} program={program} marks={marks} />)}</div>
        : <p className="py-1 text-sm text-gray-600">No qualification matches left.</p>}
      {played.length > 0 && (
        <>
          <button type="button" className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-indigo-700 hover:underline"
            aria-expanded={showPlayed} onClick={() => setShowPlayed(v => !v)}>
            {showPlayed ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
            Played ({played.length})
          </button>
          {showPlayed && <div className="divide-y divide-gray-100">{played.map(m => <MatchRow key={matchKey(m)} match={m} program={program} marks={marks} />)}</div>}
        </>
      )}
    </div>
  );
}

function Schedule({ matches, program, marks, myTeams }: {
  matches: LiveMatch[]; program: Program; marks: TeamMarks; myTeams: readonly string[];
}) {
  const [onlyMine, setOnlyMine] = useState(false);
  const [team, setTeam] = useState('');
  const [upcoming, setUpcoming] = useState(false);
  // Practice matches: shown while there is nothing else, until the viewer chooses
  const [practiceChoice, setPractice] = useState<boolean | null>(null);
  const practice = practiceChoice ?? !matches.some(m => !isPractice(m));
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const hasPractice = matches.some(isPractice);
  const query = team.trim().toUpperCase();
  const mine = useMemo(() => new Set(myTeams), [myTeams]);
  const filtering = onlyMine || !!query || upcoming;

  const shown = useMemo(() => matches.filter(m => {
    if (isPractice(m) && !practice) return false;
    if (upcoming && isScored(m)) return false;
    const teams = matchTeams(m);
    if (onlyMine && !teams.some(t => mine.has(t))) return false;
    if (query && !teams.some(t => t.includes(query))) return false;
    return true;
  }), [matches, practice, upcoming, onlyMine, query, mine]);
  const blocks = useMemo(() => timeBlocks(shown), [shown]);
  const starts = blocks.flatMap(b => (b.start != null ? [b.start] : []));
  const days = new Set(starts.map(localDay));

  const chip = (on: boolean) => `rounded-full border px-3 py-1 text-sm font-medium ${on
    ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-300 bg-white text-gray-700 hover:border-gray-400'}`;

  return (
    <Card className="py-0">
      <CardContent className="p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-semibold text-gray-900">Schedule</h3>
          {myTeams.length > 0 && (
            <button type="button" className={chip(onlyMine)} aria-pressed={onlyMine} onClick={() => setOnlyMine(v => !v)}>My teams</button>
          )}
          <button type="button" className={chip(upcoming)} aria-pressed={upcoming} onClick={() => setUpcoming(v => !v)}>Upcoming only</button>
          {hasPractice && (
            <button type="button" className={chip(practice)} aria-pressed={practice} onClick={() => setPractice(!practice)}>Practice</button>
          )}
          <input type="search" value={team} onChange={e => setTeam(e.target.value)} placeholder="Team" aria-label="Filter by team"
            className="w-24 rounded-md border border-gray-300 px-2 py-1 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200" />
        </div>
        {!blocks.length && <p className="py-2 text-sm text-gray-600">No matches{filtering ? ' match these filters' : ''}.</p>}
        <div className="space-y-2">
          {blocks.map(b => {
            const isOpen = open[b.key] ?? (!b.played || filtering);
            const playedCount = b.matches.filter(isScored).length;
            return (
              <section key={b.key} className="rounded-md border border-gray-100" data-testid="live-block">
                <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-gray-50"
                  aria-expanded={isOpen} onClick={() => setOpen(o => ({ ...o, [b.key]: !isOpen }))}>
                  {isOpen ? <ChevronDown className="h-4 w-4 text-gray-500" aria-hidden="true" /> : <ChevronRight className="h-4 w-4 text-gray-500" aria-hidden="true" />}
                  <span className="font-medium text-gray-900">
                    {b.start != null
                      ? `${days.size > 1 ? `${dayLabel(b.start, starts)} ` : ''}${clock(new Date(b.start).toISOString())} – ${clock(new Date(b.end ?? b.start).toISOString())}`
                      : 'Time not set'}
                  </span>
                  <span className="ml-auto text-gray-500">
                    {b.played ? `${b.matches.length} played` : `${playedCount} / ${b.matches.length} played`}
                  </span>
                </button>
                {isOpen && (
                  <div className="divide-y divide-gray-100 px-2 sm:px-3">
                    {b.matches.map(m => <MatchRow key={matchKey(m)} match={m} program={program} marks={marks} />)}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

/** Eliminations / finals as a list by round (VEX IQ finals, and VRC rounds that don't fit the bracket); unknown rounds are listed too. */
function FinalRounds({ matches, program, marks }: { matches: LiveMatch[]; program: Program; marks: TeamMarks }) {
  const order = [ROUND.round16, ROUND.quarterfinal, ROUND.semifinal, ROUND.final, ROUND.iqFinal] as number[];
  const finals = matches.filter(isFinalRound);
  const rounds = [...new Set(finals.map(m => m.round))].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a - b;
  });
  return (
    <div className="space-y-3" data-testid="live-finals">
      {rounds.map(r => (
        <Card key={r} className="py-0">
          <CardContent className="p-4">
            <h3 className="text-sm font-semibold text-gray-900">{roundName(r, program)}</h3>
            <div className="divide-y divide-gray-100">
              {finals.filter(m => m.round === r).sort(byOrder).map(m => <MatchRow key={matchKey(m)} match={m} program={program} marks={marks} />)}
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Card className="border-dashed py-0">
      <CardContent className="p-10 text-center text-gray-700">{children}</CardContent>
    </Card>
  );
}

function LiveSkeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      <Skeleton className="h-5 w-2/3" />
      <div className="grid gap-3 md:grid-cols-3">
        <Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" />
      </div>
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
