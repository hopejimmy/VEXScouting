'use client';

// Matches: find events (VRC and VEX IQ) — today by default, this weekend, any
// date, by name, near me — and my teams' events in the next two weeks. Rows open
// the event hub (/matches/[eventId]).

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CalendarDays, Loader2, LocateFixed, Search, X } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { Button } from '@/components/ui/button';
import { EventRow, EventRowSkeleton } from '@/components/matches/EventRow';
import { AreaPicker } from '@/components/matches/AreaPicker';
import { useEventSearch, useMyTeamsEvents, useNearMe, type EventRow as Row } from '@/hooks/useEventSearch';
import { useDebounce } from '@/hooks/useDebounce';
import { useMyTeam } from '@/contexts/MyTeamContext';
import { useFavorites } from '@/contexts/FavoritesContext';
import { MY_TEAM_PROGRAMS, isProgram } from '@/lib/myTeam';
import {
  AREA_KEY, MAX_QUERY, RADII, RADIUS_KEY, RANGES, isDateKey, localDateKey, matchesUrl, myTeamNumbers, myTeamsAt, myTeamsQuery,
  normalizeState, parseArea, parseMatchesParams, parseRadius, radiusApplies, rangeFor, searchable, searchQuery, widerRadius,
  type AreaChoice, type MatchesState, type MyTeamRef, type ProgramFilter,
} from '@/lib/matches';

const STRIP_ROWS = 5;
const chip = 'rounded-full border px-3 py-1 text-sm font-medium transition';
const chipOn = 'border-blue-600 bg-blue-600 text-white';
const chipOff = 'border-gray-300 bg-white text-gray-700 hover:border-blue-400 hover:text-blue-700';

export default function MatchesPage() {
  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <div className="mb-6">
          <h1 className="flex items-center gap-2 text-3xl font-bold text-gray-900"><CalendarDays className="h-7 w-7" /> Matches</h1>
          <p className="mt-1 text-gray-600">VRC and VEX IQ events: today, this weekend, near you, or by name.</p>
        </div>
        <Suspense fallback={<ListSkeleton />}>
          <MatchesView />
        </Suspense>
      </main>
    </div>
  );
}

function ListSkeleton() {
  return <ul className="space-y-3">{Array.from({ length: 4 }, (_, i) => <EventRowSkeleton key={i} />)}</ul>;
}

function MatchesView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const myTeam = useMyTeam();
  const { favorites } = useFavorites();

  // Browser-only inputs (local date, remembered area and radius), read after mount to match the server render
  const [today, setToday] = useState<string | null>(null);
  const [area, setAreaState] = useState<AreaChoice | null>(null);
  const [radius, setRadiusState] = useState(() => parseRadius(null));
  useEffect(() => {
    setToday(localDateKey());
    try {
      setAreaState(parseArea(localStorage.getItem(AREA_KEY)));
      setRadiusState(parseRadius(localStorage.getItem(RADIUS_KEY)));
    } catch { /* storage off */ }
    // A tab left open past midnight: Today moves on when the page is looked at again
    const refresh = () => { if (document.visibilityState === 'visible') setToday(localDateKey()); };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => { document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh); };
  }, []);
  const setArea = (a: AreaChoice) => {
    setAreaState(a);
    try { localStorage.setItem(AREA_KEY, JSON.stringify(a)); } catch { /* storage off */ }
  };
  const setRadius = (km: number) => {
    setRadiusState(km);
    try { localStorage.setItem(RADIUS_KEY, String(km)); } catch { /* storage off */ }
  };

  // My teams: followed teams first, then favorites
  const followedBy = Object.fromEntries(MY_TEAM_PROGRAMS.map(p => [p, myTeam.followed(p)?.number ?? null])) as Record<string, string | null>;
  const mine: MyTeamRef[] = useMemo(() => [
    ...MY_TEAM_PROGRAMS.flatMap(p => (followedBy[p] ? [{ number: followedBy[p]!, program: p }] : [])),
    ...favorites.map(f => ({ number: f.teamNumber, program: f.matchType })),
  ], [followedBy.VRC, followedBy.VEXIQ, favorites]);   // eslint-disable-line react-hooks/exhaustive-deps
  const teams = useMemo(() => myTeamNumbers(mine), [mine]);
  const followedPrograms = MY_TEAM_PROGRAMS.filter(p => followedBy[p]);
  const favoriteKeys = useMemo(() => new Set(favorites.map(f => `${f.teamNumber.toUpperCase()}::${f.matchType}`)), [favorites]);
  const defaultProgram: ProgramFilter = followedPrograms.length === 1 ? followedPrograms[0] : 'all';

  const hasTeams = teams.length > 0;
  const state = normalizeState(parseMatchesParams(searchParams, defaultProgram), hasTeams);
  /**
   * Changes the page state (kept in the URL). Builds on the latest requested URL,
   * not this render's, so two quick changes (a click while the search box updates,
   * before the first navigation commits) don't undo each other.
   */
  const requested = useRef<string | null>(null);   // query of a URL change not committed yet
  useEffect(() => {
    if (requested.current === searchParams.toString()) requested.current = null;
  }, [searchParams]);
  useEffect(() => {
    const reset = () => { requested.current = null; };   // back / forward: the URL wins
    window.addEventListener('popstate', reset);
    return () => window.removeEventListener('popstate', reset);
  }, []);
  const update = (change: (cur: MatchesState) => Partial<MatchesState>) => {
    const base = requested.current ?? window.location.search;
    const cur = normalizeState(parseMatchesParams(new URLSearchParams(base), defaultProgram), hasTeams);
    const url = matchesUrl({ ...cur, ...change(cur) }, defaultProgram);
    const query = url.split('?')[1] ?? '';
    // No change (e.g. the active chip again): nothing to wait for, so nothing to remember
    if (query === base.replace(/^\?/, '')) return;
    requested.current = query;
    router.replace(url, { scroll: false });
  };
  const setState = (next: Partial<MatchesState>) => update(() => next);
  const returnUrl = `${pathname}${searchParams.toString() ? `?${searchParams}` : ''}`;

  // Search box: typed text reaches the URL (and the API) 300 ms after the last key
  const [text, setText] = useState(state.q);
  const debounced = useDebounce(text, 300);
  const pushedQ = useRef(state.q);
  // Only a URL change from elsewhere (back button, a link) replaces what's in the box;
  // our own update arrives after the user may have typed more
  useEffect(() => {
    if (state.q !== pushedQ.current) { pushedQ.current = state.q; setText(state.q); }
  }, [state.q]);
  useEffect(() => {
    const t = debounced.trim().replace(/\s+/g, ' ');
    if (t === state.q) return;
    if (t && !searchable(t)) return;   // the API's rules: wait for more (or less) text
    pushedQ.current = t;
    update(cur => ({ q: t, range: rangeFor(cur, { q: t, mine: cur.mine }) }));
  }, [debounced]);   // eslint-disable-line react-hooks/exhaustive-deps

  const near = useNearMe();
  // Wait for a remembered Near me (at most a few seconds) instead of searching twice
  const ready = !!today && myTeam.loaded && !near.pending;
  const effectiveArea: AreaChoice = area ?? { area: near.position ? 'all' : 'NA', country: null, region: null };

  const params = useMemo(() => (ready ? searchQuery(state, {
    today: today!, area, near: near.position, radius, teams, facets: true,
  }) : null), [ready, today, area, near.position, radius, teams, state.range, state.date, state.q, state.program, state.mine]);   // eslint-disable-line react-hooks/exhaustive-deps
  const search = useEventSearch(params);
  const strip = useMyTeamsEvents(ready && teams.length ? myTeamsQuery(today!, teams) : null);

  if (!ready) return <ListSkeleton />;

  const pages = search.data?.pages ?? [];
  const events = pages.flatMap(p => p.events);
  const total = pages[0]?.total ?? 0;
  const facets = pages[0]?.facets;
  // Chips at an event: the team followed there (my team, or the one picked there) and favorites
  const row = (e: Row) => {
    const here = isProgram(e.matchType) ? myTeam.followed(e.matchType, e.id)?.number ?? null : null;
    const picked = here !== null && myTeam.store.byEvent[String(e.id)]?.team?.number === here;
    const teams = myTeamsAt(e, mine).filter(n => n.toUpperCase() === here || favoriteKeys.has(`${n.toUpperCase()}::${e.matchType}`));
    if (picked && !teams.some(n => n.toUpperCase() === here)) teams.unshift(here);   // picked there, so it attends
    return <EventRow key={e.id} event={e} today={today!} returnUrl={returnUrl} myTeams={teams} followed={here} />;
  };

  return (
    <div className="space-y-6">
      {teams.length > 0 && <MyTeamsStrip rows={strip.data?.events} total={strip.data?.total ?? 0} loading={strip.isLoading} row={row} />}

      <section aria-label="Find events" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_QUERY}
            placeholder="Event name, SKU, city or venue" aria-label="Search events"
            className="h-10 w-full rounded-md border border-gray-300 pl-9 pr-9 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30" />
          {text && (
            <button type="button" onClick={() => setText('')} aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Dates">
          {RANGES.filter(r => r.id !== 'any' || state.q.trim() || state.mine).map(r => (
            <button key={r.id} type="button" aria-pressed={state.range === r.id}
              className={`${chip} ${state.range === r.id ? chipOn : chipOff}`}
              onClick={() => setState({ range: r.id, date: r.id === 'date' ? (state.date ?? today) : state.date })}>
              {r.label}
            </button>
          ))}
          {state.range === 'date' && (
            <input type="date" aria-label="Date" value={state.date ?? today!}
              onChange={(e) => { if (isDateKey(e.target.value)) setState({ date: e.target.value }); }}
              className="h-9 rounded-md border border-gray-300 px-2 text-sm" />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex overflow-hidden rounded-md border border-gray-300" role="group" aria-label="Program">
            {(['all', 'VRC', 'VEXIQ'] as const).map(p => (
              <button key={p} type="button" aria-pressed={state.program === p} onClick={() => setState({ program: p })}
                className={`px-3 py-1.5 text-sm font-medium ${state.program === p ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>
                {p === 'all' ? 'All' : p === 'VRC' ? 'VRC' : 'VEX IQ'}
              </button>
            ))}
          </div>
          <AreaPicker effective={effectiveArea} facets={facets} onChange={setArea} />
          <Button type="button" variant="outline" size="sm" onClick={near.toggle} aria-pressed={near.status === 'on'}
            className={near.status === 'on' ? 'border-blue-300 bg-blue-50 text-blue-700' : ''}>
            {near.status === 'locating' ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />}
            Near me
          </Button>
          {near.status === 'on' && radiusApplies(state) && (
            <select aria-label="Distance" value={radius} onChange={(e) => setRadius(Number(e.target.value))}
              className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm">
              {RADII.map(km => <option key={km} value={km}>within {km.toLocaleString('en-US')} km</option>)}
            </select>
          )}
          {teams.length > 0 && (
            <label className="inline-flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={state.mine} className="h-4 w-4 rounded border-gray-300"
                onChange={(e) => { const on = e.target.checked; update(cur => ({ mine: on, range: rangeFor(cur, { q: cur.q, mine: on }) })); }} />
              Only events with my teams
            </label>
          )}
        </div>
        {near.status === 'denied' && <p className="text-sm text-amber-700">Location is blocked for this site, so the list isn&apos;t sorted by distance. You can allow it in your browser&apos;s site settings.</p>}
        {near.status === 'unavailable' && <p className="text-sm text-amber-700">Couldn&apos;t get your location right now.</p>}
      </section>

      <section aria-label="Events" aria-busy={search.isFetching}>
        <h2 className="sr-only">Events</h2>
        {search.isError && events.length === 0 ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {search.error instanceof Error ? search.error.message : 'Could not load events.'}{' '}
            <button type="button" className="font-semibold underline" onClick={() => search.refetch()}>Try again</button>
          </div>
        ) : search.isLoading || (events.length === 0 && search.isPlaceholderData) ? <ListSkeleton /> : events.length === 0 ? (
          <EmptyState state={state} area={effectiveArea} near={!!near.position} radius={radius}
            onAllAreas={() => setArea({ area: 'all', country: null, region: null })} onRadius={setRadius}
            onNext14={() => setState({ range: 'next14' })} />
        ) : (
          <>
            <p className="mb-3 text-sm text-gray-500" aria-live="polite">
              {total === events.length ? `${total} event${total === 1 ? '' : 's'}` : `Showing ${events.length} of ${total} events`}
              {/* the radius only once the list for it has arrived (the old list stays on screen meanwhile) */}
              {near.position && radiusApplies(state) && !search.isPlaceholderData ? ` within ${radius.toLocaleString('en-US')} km` : ''}
              {near.position && state.range !== 'any' ? ', nearest first' : ''}
            </p>
            <ul className={`space-y-3 transition-opacity ${search.isPlaceholderData ? 'opacity-60' : ''}`}>{events.map(row)}</ul>
            {search.hasNextPage && (
              <div className="mt-4 text-center">
                <Button type="button" variant="outline" onClick={() => search.fetchNextPage()} disabled={search.isFetchingNextPage}>
                  {search.isFetchingNextPage ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Load more
                </Button>
                {search.isFetchNextPageError && <p className="mt-2 text-sm text-red-700">Couldn&apos;t load more events. Try again.</p>}
                {total > 100 && <p className="mt-2 text-xs text-gray-500">Narrow by program or area to find an event faster.</p>}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function MyTeamsStrip({ rows, total, loading, row }: {
  rows: Row[] | undefined; total: number; loading: boolean; row: (e: Row) => React.ReactNode;
}) {
  const [all, setAll] = useState(false);
  if (!loading && !rows?.length) return null;   // none of my teams have events in the next 2 weeks
  const shown = all ? rows ?? [] : (rows ?? []).slice(0, STRIP_ROWS);
  return (
    <section aria-labelledby="my-teams-events">
      <h2 id="my-teams-events" className="mb-2 text-lg font-semibold text-gray-900">My teams&apos; events <span className="text-sm font-normal text-gray-500">next 14 days</span></h2>
      {loading ? <ListSkeleton /> : (
        <>
          <ul className="space-y-3">{shown.map(row)}</ul>
          {!all && (rows?.length ?? 0) > STRIP_ROWS && (
            <button type="button" onClick={() => setAll(true)} className="mt-2 text-sm font-semibold text-blue-700 hover:underline">
              Show all ({total})
            </button>
          )}
          {all && total > (rows?.length ?? 0) && (
            <p className="mt-2 text-xs text-gray-500">Showing {rows?.length} of {total}. Use “Only events with my teams” below to see the rest.</p>
          )}
        </>
      )}
    </section>
  );
}

function EmptyState({ state, area, near, radius, onAllAreas, onRadius, onNext14 }: {
  state: MatchesState; area: AreaChoice; near: boolean; radius: number;
  onAllAreas: () => void; onRadius: (km: number) => void; onNext14: () => void;
}) {
  const where = area.region ?? area.country ?? (area.area === 'NA' ? 'North America' : null);
  const when = RANGES.find(r => r.id === state.range)?.label.toLowerCase();
  const inRadius = near && radiusApplies(state);
  const wider = inRadius ? widerRadius(radius) : null;
  return (
    <div className="rounded-lg border border-dashed border-gray-300 bg-white p-6 text-center text-sm text-gray-600">
      <p>
        No events found{state.q.trim() ? ` for “${state.q.trim()}”` : ''}
        {inRadius ? ` within ${radius.toLocaleString('en-US')} km` : ''}{where ? ` in ${where}` : ''}
        {state.range !== 'any' && when ? ` (${when})` : ''}.
      </p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {wider && (
          <Button type="button" variant="outline" size="sm" onClick={() => onRadius(wider)}>
            Within {wider.toLocaleString('en-US')} km
          </Button>
        )}
        {(area.area === 'NA' || area.country || area.region) && !near && (
          <Button type="button" variant="outline" size="sm" onClick={onAllAreas}>Show all areas</Button>
        )}
        {(state.range === 'today' || state.range === 'weekend' || state.range === 'date') && (
          <Button type="button" variant="outline" size="sm" onClick={onNext14}>Next 14 days</Button>
        )}
      </div>
    </div>
  );
}
