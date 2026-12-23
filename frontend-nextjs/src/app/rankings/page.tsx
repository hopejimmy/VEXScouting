'use client';

// World skills rankings: every ranked team of a program, season and grade, with
// country / region filters, team search and driver / autonomous order. All of it
// is kept in the URL, so a list can be shared.

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight, Globe, Heart, Search } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { Footer } from '@/components/navigation/Footer';
import { ProgramSeasonPicker } from '@/components/ProgramSeasonPicker';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useFavorites } from '@/contexts/FavoritesContext';
import { useMyTeam } from '@/contexts/MyTeamContext';
import { useDebounce } from '@/hooks/useDebounce';
import { useProgramSeason } from '@/hooks/useProgramSeason';
import { useRankings, type RankedTeam, type RankingPlace } from '@/hooks/useRankings';
import { GRADE_INFO, gradesFor } from '@/lib/grades';
import { RANKING_SORTS, changeQuery, hasOwnPositions, pageCount, parseRankingsState, rankingsApiQuery } from '@/lib/rankings';
import { cn } from '@/lib/utils';

const ALL = 'all';   // Radix Select has no empty value
const MEDALS: Record<number, string> = {
  1: 'bg-yellow-100 text-yellow-800',
  2: 'bg-gray-200 text-gray-800',
  3: 'bg-orange-100 text-orange-800',
};

export default function RankingsPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50">
      <Header />
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="mb-6">
          <h1 className="flex items-center gap-2 text-3xl font-bold text-gray-900"><Globe className="h-7 w-7" /> World Rankings</h1>
          <p className="mt-1 text-gray-600">Official world skills rankings. Each grade level has its own list.</p>
        </div>
        <Suspense fallback={<RowsSkeleton />}>
          <RankingsView />
        </Suspense>
      </main>
      <Footer />
    </div>
  );
}

function RankingsView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { matchType, seasonId, seasons, ready } = useProgramSeason();
  const { followed } = useMyTeam();
  const state = parseRankingsState(searchParams, matchType);
  const { data, isPending, isError, isPlaceholderData, refetch } = useRankings(rankingsApiQuery(state, matchType, seasonId), ready);

  // Reads the address bar, not this render's params, so quick changes build on each other
  const update = (changes: Record<string, string | null>) => {
    const query = changeQuery(window.location.search, changes);
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  // Search box: typed text reaches the URL (and the API) 300 ms after the last key
  const [text, setText] = useState(state.q);
  const debounced = useDebounce(text, 300);
  const pushedQ = useRef(state.q);
  // Only a change from elsewhere (back button, Clear filters) replaces what is in the box
  useEffect(() => {
    if (state.q !== pushedQ.current) { pushedQ.current = state.q; setText(state.q); }
  }, [state.q]);
  useEffect(() => {
    const q = debounced.trim();
    if (q === pushedQ.current) return;
    pushedQ.current = q;
    update({ q });
  }, [debounced]);   // eslint-disable-line react-hooks/exhaustive-deps

  const clearFilters = () => {
    pushedQ.current = '';
    setText('');
    update({ q: null, country: null, region: null });
  };
  const filtered = !!(state.q || state.country);

  const listRef = useRef<HTMLDivElement>(null);
  const goToPage = (page: number) => {
    update({ page: page > 1 ? String(page) : null });
    listRef.current?.scrollIntoView({ block: 'start' });
  };

  const countries = data?.countries ?? [];
  const regions = countries.find(c => c.name === state.country)?.regions ?? [];
  const pages = pageCount(data?.total ?? 0, data?.pageSize);
  const myTeam = followed(matchType)?.number;
  const returnUrl = `${pathname}${searchParams.size ? `?${searchParams}` : ''}`;

  return (
    <>
      <Card className="mb-6 gap-4 p-4">
        <ProgramSeasonPicker
          matchType={matchType}
          seasonId={seasonId}
          seasons={seasons}
          // Seasons, grades and places differ between programs
          onProgramChange={program => update({ matchType: program, season: null, grade: null, country: null, region: null })}
          onSeasonChange={id => update({ matchType, season: String(id) })}
        />

        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <Choice label="Grade" value={state.grade} onChange={g => update({ grade: GRADE_INFO[g].short })}
            options={gradesFor(matchType).map(g => ({ id: g, label: GRADE_INFO[g].label }))} />
          <Choice label="Rank by" value={state.sort} onChange={s => update({ sort: s === 'overall' ? null : s })} options={RANKING_SORTS} />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-1 basis-60">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              value={text}
              onChange={e => setText(e.target.value)}
              maxLength={100}
              placeholder="Find a team by number or name"
              aria-label="Find a team by number or name"
              className="h-9 w-full rounded-md border border-gray-300 bg-white pl-9 pr-3 text-sm focus:border-transparent focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <PlaceSelect label="Country" all="All countries" value={state.country} places={countries}
            onChange={country => update({ country, region: null })} />
          {state.country && (regions.length > 1 || state.region) && (
            <PlaceSelect label="Region" all="All regions" value={state.region} places={regions}
              onChange={region => update({ region })} />
          )}
          {filtered && <Button variant="ghost" size="sm" onClick={clearFilters}>Clear filters</Button>}
        </div>
      </Card>

      <div ref={listRef} className="scroll-mt-20">
        {isError ? (
          <Card className="items-center gap-3 border-red-200 bg-red-50 p-8 text-center">
            <p className="text-red-700">Failed to load the rankings.</p>
            <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
          </Card>
        ) : isPending ? <RowsSkeleton /> : (
          <div className={cn('transition-opacity', isPlaceholderData && 'opacity-50')} aria-busy={isPlaceholderData}>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm text-gray-600">
              <p role="status">
                {filtered
                  ? `${data.total.toLocaleString()} of ${data.totalInGrade.toLocaleString()} ranked teams`
                  : `${data.total.toLocaleString()} ranked teams`}
              </p>
              {data.lastUpdated && <p>Updated {new Date(data.lastUpdated).toLocaleDateString(undefined, { dateStyle: 'medium' })}</p>}
            </div>

            {data.teams.length === 0 ? (
              <Card className="items-center gap-3 p-8 text-center">
                <p className="text-gray-600">
                  {data.total > 0 ? 'There are no more teams on this page.'
                    : filtered ? 'No ranked teams match your filters.'
                      : 'No teams are ranked in this season yet.'}
                </p>
                {data.total > 0 ? <Button variant="outline" size="sm" onClick={() => goToPage(1)}>Go to page 1</Button>
                  : filtered && <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>}
              </Card>
            ) : (
              <RankingsTable teams={data.teams} ownPositions={hasOwnPositions(state)} sort={state.sort}
                myTeam={myTeam} returnUrl={returnUrl} />
            )}

            {pages > 1 && data.teams.length > 0 && (
              <nav className="mt-4 flex items-center justify-center gap-3" aria-label="Pages">
                <Button variant="outline" size="sm" disabled={state.page <= 1} onClick={() => goToPage(state.page - 1)}>
                  <ChevronLeft className="h-4 w-4" /> Previous
                </Button>
                <span className="text-sm text-gray-600">Page {state.page} of {pages}</span>
                <Button variant="outline" size="sm" disabled={state.page >= pages} onClick={() => goToPage(state.page + 1)}>
                  Next <ChevronRight className="h-4 w-4" />
                </Button>
              </nav>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function RankingsTable({ teams, ownPositions, sort, myTeam, returnUrl }: {
  teams: RankedTeam[];
  ownPositions: boolean;
  sort: string;
  myTeam?: string;
  returnUrl: string;
}) {
  const { isFavorite, addToFavorites, removeFromFavorites } = useFavorites();
  const number = 'px-1.5 py-3 text-right tabular-nums sm:px-4';
  const strong = (column: string) => (sort === column ? 'font-semibold text-gray-900' : 'text-gray-600');

  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
      <table className="w-full text-sm">
        <thead className="border-b border-gray-200 bg-gray-50 text-xs font-medium text-gray-600">
          <tr>
            <th scope="col" className="px-1.5 py-3 text-center sm:px-4">Rank</th>
            <th scope="col" className="px-1.5 py-3 text-left sm:px-4">Team</th>
            <th scope="col" className="hidden px-4 py-3 text-left lg:table-cell">Location</th>
            {ownPositions && <th scope="col" className="px-1.5 py-3 text-right sm:px-4">World</th>}
            <th scope="col" className="px-1.5 py-3 text-right sm:px-4">Score</th>
            <th scope="col" className="px-1.5 py-3 text-right sm:px-4">Driver</th>
            <th scope="col" className="px-1.5 py-3 text-right sm:px-4"><abbr title="Autonomous" className="no-underline">Auto</abbr></th>
            <th scope="col" className="hidden w-12 sm:table-cell"><span className="sr-only">Favorite</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {teams.map(team => {
            const mine = team.teamNumber.toUpperCase() === myTeam;
            const favorite = isFavorite(team.teamNumber, team.matchType);
            const link = new URLSearchParams({ matchType: team.matchType, returnUrl });
            if (team.seasonId != null) link.set('season', String(team.seasonId));
            // Region repeats the country for countries with one region
            const place = [...new Set([team.eventRegion, team.countryRegion].filter(Boolean))].join(', ');
            const { position, ...saved } = team;
            return (
              <tr key={team.teamNumber} className={mine ? 'bg-indigo-50' : 'hover:bg-gray-50'}>
                <td className="px-1.5 py-3 text-center sm:px-4">
                  <span className={cn('inline-flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 font-semibold tabular-nums', MEDALS[position])}>
                    {position}
                  </span>
                </td>
                <td className="max-w-[7rem] px-1.5 py-3 sm:max-w-xs sm:px-4">
                  <Link href={`/team/${encodeURIComponent(team.teamNumber)}?${link}`} className="font-semibold text-blue-700 hover:underline">
                    {team.teamNumber}
                  </Link>
                  {mine && <span className="ml-2 inline-block whitespace-nowrap rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-700">My team</span>}
                  <div className="truncate text-gray-600" title={team.teamName}>{team.teamName}</div>
                  <div className="truncate text-xs text-gray-500 lg:hidden">{place}</div>
                </td>
                <td className="hidden max-w-xs px-4 py-3 text-gray-600 lg:table-cell">
                  <div className="truncate">{place}</div>
                  <div className="truncate text-xs text-gray-500" title={team.organization}>{team.organization}</div>
                </td>
                {ownPositions && <td className={cn(number, 'text-gray-600')}>#{team.rank}</td>}
                <td className={cn(number, strong('overall'))}>{team.score ?? '–'}</td>
                <td className={cn(number, strong('driver'))}>{team.driverSkills ?? '–'}</td>
                <td className={cn(number, strong('autonomous'))}>{team.autonomousSkills ?? '–'}</td>
                <td className="hidden pr-2 text-center sm:table-cell">
                  <Button variant="ghost" size="sm" className="h-8 w-8 p-0" aria-pressed={favorite}
                    aria-label={`Favorite ${team.teamNumber}`}
                    onClick={() => (favorite ? removeFromFavorites(team.teamNumber, team.matchType) : addToFavorites(saved))}>
                    <Heart className={cn('h-4 w-4', favorite ? 'fill-current text-red-500' : 'text-gray-400')} />
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (id: T) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      <span className="text-sm text-gray-600">{label}:</span>
      {options.map(o => (
        <Button key={o.id} size="sm" variant={o.id === value ? 'default' : 'outline'} className="rounded-full"
          aria-pressed={o.id === value} onClick={() => o.id !== value && onChange(o.id)}>
          {o.label}
        </Button>
      ))}
    </div>
  );
}

function PlaceSelect({ label, all, value, places, onChange }: {
  label: string;
  all: string;
  value: string | null;
  places: RankingPlace[];
  onChange: (name: string | null) => void;
}) {
  // A place from the URL that has no teams in this list still shows as chosen
  const options = value && !places.some(p => p.name === value) ? [{ name: value, teams: 0 }, ...places] : places;
  return (
    // Radix Select can report '' while its options are still loading
    <Select value={value ?? ALL} onValueChange={v => { if (v) onChange(v === ALL ? null : v); }}>
      <SelectTrigger className="w-full bg-white sm:w-[210px]" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{all}</SelectItem>
        {options.map(p => <SelectItem key={p.name} value={p.name}>{p.name} ({p.teams.toLocaleString()})</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function RowsSkeleton() {
  return (
    <div className="space-y-2" aria-hidden>
      {Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}
    </div>
  );
}
