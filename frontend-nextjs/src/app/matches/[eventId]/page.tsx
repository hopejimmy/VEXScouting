'use client';

// The event hub: one page per event with the event's header, the team followed
// at this event ("Following: 1234A ▾", with its awards here), a division picker
// and tabs: Live (the division's matches and standings, refreshing during the
// event), Skills (the event's skills ranking) and Awards (both once the event
// has them), Teams (the event's teams ranked), My team (the team's matches)
// and Scouting.
// URL: /matches/[eventId]?tab=&team=&division=&match=&returnUrl= (see lib/eventHub.ts).
//
// ---- The Matches module: where things are ----
// Pages
//   app/matches/page.tsx            the Matches menu: event search (today, weekend, dates, near me, name)
//                                   and my teams' events; rows: components/matches/EventRow, AreaPicker
//   app/matches/[eventId]/page.tsx  this page, the event hub
//   app/scout/[eventId], app/event-rankings/[eventId], app/team/[teamNumber]/event/[eventId]
//                                   old URLs: server redirects into the hub (legacyHubHref)
// Tabs (components/event/)
//   live/LiveView                   Live: progress, on the field / up next / just played, my teams'
//                                   matches, schedule (MatchRow), Standings, final rounds (Bracket for
//                                   VRC, IqFinals for VEX IQ), ResultSummary, MatchDetail (?match=,
//                                   prediction via analysis/MatchAnalysisCard + lib/prediction)
//   extras/EventSkillsView, EventAwardsView   Skills and Awards, shown once the event has them
//   EventRankingsView, TeamEventView, ScoutEventView   Teams, My team and Scouting;
//                                   hub/TeamSwitcher = Following; scouting/HubNotes = the note
//                                   editor opened from Live and Teams
// State and rules (pure, unit tested with `npm test`)
//   lib/eventHub.ts    URL params, default tab, who is followed here      lib/myTeam.ts   followed team storage
//   lib/matches.ts     event search dates and filters                     lib/live.ts     Live derivations
//   lib/bracket.ts, lib/iqFinals.ts   final rounds                        lib/eventExtras.ts   skills / awards
//   lib/prediction.ts  match prediction                                   lib/scouting.ts notes storage
// Data (react-query hooks; all from the backend, never from RobotEvents directly)
//   hooks/useEventSearch    GET /api/events                (backend services/eventSearch.js)
//   hooks/useEventDetails   GET /api/events/:id            (header, divisions)
//                           useTeamDivision: GET /api/events/:id/teams/:n/division   (a team's division)
//   hooks/useLiveDivision   GET /api/events/:id/live?division=   polls each time the server's copy
//                           expires, with the ETag (304 when unchanged); never in a hidden tab,
//                           and no more once the event is finished
//                           (backend services/live.js: one copy per watched division, VEX call budget)
//   hooks/useEventExtras    GET /api/events/:id/skills, /awards   (backend services/eventExtras.js)
//   hooks/useEventRankings  GET /api/events/:id/rankings   (Teams)
//   hooks/useTeamMatches    GET /api/teams/:n/events/:id/divisions/:div/matches   (My team)
//   hooks/useTeamPerformance  GET /api/analysis/performance   (strength, tiers, predictions)
// Kill switches: LIVE_API=off (backend), NEXT_PUBLIC_LIVE_PAGE=off (Live tab hidden).
// User guide: app/guide/{vrc,iq}/page.tsx; its screenshots: scripts/guide-screenshots.mjs.

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, CalendarDays, ChevronDown, Loader2, MapPin, UserCheck, UserPlus, Users } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { EventRankingsView } from '@/components/event/EventRankingsView';
import { ScoutEventView } from '@/components/event/ScoutEventView';
import { TeamEventView } from '@/components/event/TeamEventView';
import { TeamSwitcher } from '@/components/event/hub/TeamSwitcher';
import { HubNotes } from '@/components/scouting/HubNotes';
import { LiveView } from '@/components/event/live/LiveView';
import { EventSkillsView } from '@/components/event/extras/EventSkillsView';
import { AwardChips, EventAwardsView, TeamAwardsStrip } from '@/components/event/extras/EventAwardsView';
import { useEventAwards, useEventSkills } from '@/hooks/useEventExtras';
import { awardsOf, type EventAward } from '@/lib/eventExtras';
import { LIVE_PAGE_ON } from '@/hooks/useLiveDivision';
import { useEventDetails, useTeamDivision, type EventDetails } from '@/hooks/useEventDetails';
import { useEventRankings } from '@/hooks/useEventRankings';
import { useMyTeam } from '@/contexts/MyTeamContext';
import { useFavorites } from '@/contexts/FavoritesContext';
import {
  ALL_DIVISIONS, defaultTab, hubFollowed, hubHref, hubTabs, localDate, myTeamsHere, parseHubParams, rankingToTeam,
  type HubParams, type HubTab,
} from '@/lib/eventHub';
import { formatDates, formatPlace, localDateKey } from '@/lib/matches';
import type { FollowedTeam } from '@/lib/myTeam';
import type { EventRanking } from '@/types/skills';

export default function EventHubPage() {
  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <Suspense fallback={<HubSkeleton />}>
          <EventHub />
        </Suspense>
      </main>
    </div>
  );
}

function EventHub() {
  const eventId = String(useParams().eventId ?? '');
  const params = parseHubParams(useSearchParams());
  const valid = /^\d{1,9}$/.test(eventId);
  const { data: ev, error, refetch, isFetching } = useEventDetails(eventId);
  const back = <BackLink returnUrl={params.returnUrl} />;

  if (!valid || error?.status === 404 || error?.status === 400) {
    return (
      <>
        {back}
        <Card className="border-dashed">
          <CardContent className="p-10 text-center">
            <h1 className="text-xl font-semibold text-gray-900">Event not found</h1>
            <p className="mt-2 text-gray-600">This link doesn&apos;t lead to a VRC or VEX IQ event on RobotEvents.</p>
            <Button asChild className="mt-4"><Link href="/matches">Find events</Link></Button>
          </CardContent>
        </Card>
      </>
    );
  }
  if (error) {
    return (
      <>
        {back}
        <Card className="border-red-200 bg-red-50">
          <CardContent className="p-8 text-center">
            <h1 className="text-lg font-semibold text-red-900">Could not load this event</h1>
            <p className="mt-1 text-red-700">{error.message}</p>
            <Button variant="outline" className="mt-4 bg-white" onClick={() => refetch()} disabled={isFetching}>Try again</Button>
          </CardContent>
        </Card>
      </>
    );
  }
  if (!ev) return <>{back}<HubSkeleton /></>;
  return <Hub ev={ev} params={params} back={back} />;
}

/** Back to where the hub was opened from: the Matches list, a team page, the scouted events, ... */
function BackLink({ returnUrl }: { returnUrl: string | null }) {
  const path = (returnUrl ?? '/matches').split('?')[0];
  const team = /^\/team\/([0-9A-Za-z]{1,8})$/.exec(path)?.[1];
  const label = path === '/matches' ? 'Matches' : path === '/scout' ? 'Scouted events' : team ? `Team ${team.toUpperCase()}` : 'Back';
  return (
    <Link href={returnUrl ?? '/matches'} className="mb-4 inline-flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />{label}
    </Link>
  );
}

const PROGRAM_LABEL = { VRC: 'VRC', VEXIQ: 'VEX IQ' } as const;
const NO_AWARDS: EventAward[] = [];
const badge = 'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium';

function Hub({ ev, params, back }: { ev: EventDetails; params: HubParams; back: React.ReactNode }) {
  const router = useRouter();
  // A direct link has no known previous page. Only pop history for a row opened here.
  const openedMatch = useRef(false);
  const eventId = String(ev.id);
  const program = ev.matchType;
  const season = ev.season?.id != null ? String(ev.season.id) : undefined;
  const myTeam = useMyTeam();
  const { favorites, isFavorite, addToFavorites } = useFavorites();
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => setToday(localDateKey()), []);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [askFavorite, setAskFavorite] = useState<string | null>(null);   // the team just picked

  // Every registered team (shared with the Scouting tab: same query)
  const teamsQ = useEventRankings(eventId, program, 'All', undefined, season, true);
  const teams = teamsQ.data?.rankings;
  const attending = useMemo(() => (teams ? new Set(teams.map(t => t.teamNumber.toUpperCase())) : null), [teams]);
  const teamRow = (n: string): EventRanking | undefined => teams?.find(t => t.teamNumber.toUpperCase() === n);

  // Who is followed here, and which team the page shows (a shared link may name another)
  const entry = myTeam.store.byEvent[eventId];
  const cleared = !!entry && entry.program === program && !!entry.cleared;   // my pick here was unfollowed
  const pick = entry && entry.program === program && !cleared ? entry.team : undefined;
  const programTeam = myTeam.store.default[program] ?? null;
  const favs = useMemo(() => favorites.filter(f => f.matchType === program)
    .map(f => ({ number: f.teamNumber.toUpperCase(), name: f.teamName ?? '' })), [favorites, program]);
  const followed = hubFollowed({ pick, def: programTeam, favorites: favs, attending, guessFavorite: !cleared });
  // Names from the event's list where the stored one is empty (a team followed by number only)
  const mine = myTeamsHere(followed, favs, attending).map(t => (t.name ? t : { ...t, name: teamRow(t.number)?.teamName ?? '' }));
  const viewed = params.team ?? followed?.number ?? null;
  const favNumbers = useMemo(() => new Set(favs.map(f => f.number)), [favs]);
  // Live's "my teams": the viewed team and my teams at this event (favorites while the team list loads)
  const liveTeamsKey = [...new Set([...(viewed ? [viewed] : []), ...(attending ? mine.map(t => t.number) : favs.map(f => f.number))])].join(',');
  const liveTeams = useMemo(() => (liveTeamsKey ? liveTeamsKey.split(',') : []), [liveTeamsKey]);
  const viewing = params.team && params.team !== followed?.number ? params.team : null;

  // Division: the link's, else the viewed team's (multi-division events); ALL_DIVISIONS = every team
  const divisions = ev.divisions ?? [];
  const multi = divisions.length > 1;
  const teamDiv = useTeamDivision(ev, viewed);
  const explicitAll = params.division === ALL_DIVISIONS;
  const chosen = params.division ? divisions.find(d => d.id === params.division) ?? null : null;
  const division = explicitAll ? null : chosen ?? (multi ? teamDiv.division : null);
  // Looking up the team's division (slow before the schedule is out): Teams shows all divisions meanwhile
  const divisionPending = multi && !explicitAll && !chosen && teamDiv.pending;
  // Live shows one division: the link's, else the viewed team's, else the first ("All" means the default here)
  const liveDivision = chosen ?? (multi ? teamDiv.division ?? (teamDiv.pending ? null : divisions[0] ?? null) : divisions[0] ?? null);
  const liveDivisionPending = multi && !chosen && teamDiv.pending;

  const start = localDate(ev.start);
  const end = localDate(ev.end) || start;
  const started = !!today && !!start && today >= start;
  // Live turned off: without a tab in the link, wait for the event's teams before choosing
  // My team or Teams (my team may not be at this event), so the page doesn't jump from one to the other
  const tabUnsure = !LIVE_PAGE_ON && !params.tab && !params.team && pick === undefined && started && !attending && !teamsQ.isError;
  const linkTab = params.tab === 'live' && !LIVE_PAGE_ON ? null : params.tab;
  const tab: HubTab = linkTab ?? defaultTab(start, today ?? '', !!viewed, LIVE_PAGE_ON, !!params.team);
  const ready = myTeam.loaded && today !== null && !tabUnsure;

  const href = (p: Partial<HubParams>) => hubHref(eventId, { returnUrl: params.returnUrl, ...p });
  const tabHref = (t: HubTab) => href({ tab: t, team: params.team, division: params.division });
  // A team's matches (My team tab), from a team number anywhere in the hub; a new history
  // entry, so Back returns to the list it was picked from
  const teamHref = (n: string) => href({ tab: 'team', team: n, division: params.division });

  // The event's skills ranking and awards: their tabs show once they exist
  const skillsQ = useEventSkills(eventId, ready && tab === 'skills');
  const awardsQ = useEventAwards(eventId, ready && tab === 'awards');
  const awards = awardsQ.data?.data.awards ?? NO_AWARDS;
  const hasSkills = !!skillsQ.data?.data.teams.length;
  const viewedAwards = awardsOf(awards, viewed);
  const marks = { followed: viewed, favorites: favNumbers, href: teamHref };

  const onPick = (team: FollowedTeam | null) => {
    myTeam.setFollowed(program, team, eventId);
    setSwitcherOpen(false);
    setAskFavorite(team && !isFavorite(team.number, program) && !myTeam.hasDeclinedFavorite(team.number, program) ? team.number : null);
    // The page now shows the picked team, in its division, on the same tab
    router.replace(href({ tab }), { scroll: false });
  };
  const showPrompt = !!askFavorite && followed?.number === askFavorite && !isFavorite(askFavorite, program);

  const place = formatPlace({ city: ev.location?.city ?? null, region: ev.location?.region ?? null, country: ev.location?.country ?? null });
  const status = !today || !start ? null : today > end ? 'Past' : today >= start ? (start === end ? 'Today' : 'On now') : null;

  return (
    <>
      {back}
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-gray-900 sm:text-3xl">{ev.name}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-600">
          <span className="inline-flex items-center gap-1"><CalendarDays className="h-4 w-4" aria-hidden="true" />{formatDates(start, end, today ?? '')}</span>
          {place && <span className="inline-flex items-center gap-1"><MapPin className="h-4 w-4" aria-hidden="true" />{place}</span>}
          {ev.teamCount != null && (
            <span className="inline-flex items-center gap-1"><Users className="h-4 w-4" aria-hidden="true" />{ev.teamCount} team{ev.teamCount === 1 ? '' : 's'}</span>
          )}
          {multi && <span>{divisions.length} divisions</span>}
          <span className={`${badge} ${program === 'VEXIQ' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-blue-200 bg-blue-50 text-blue-700'}`}>
            {PROGRAM_LABEL[program] ?? program}
          </span>
          {status === 'Past' && <span className={`${badge} border-gray-200 bg-gray-50 text-gray-500`}>Past</span>}
          {status && status !== 'Past' && (
            <span className={`${badge} border-green-200 bg-green-50 text-green-700`}>
              <span className="mr-1 h-1.5 w-1.5 rounded-full bg-green-500" aria-hidden="true" />{status}
            </span>
          )}
        </p>
      </div>

      {myTeam.loaded && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setSwitcherOpen(true)} aria-haspopup="dialog"
            aria-label={followed ? `Following ${followed.number} at this event. Change team` : 'Follow a team at this event'}
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium transition ${followed
              ? 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
              : 'border-gray-300 bg-white text-gray-700 hover:border-indigo-300 hover:text-indigo-700'}`}>
            {followed ? <UserCheck className="h-4 w-4" aria-hidden="true" /> : <UserPlus className="h-4 w-4" aria-hidden="true" />}
            {followed ? <span>Following: <b>{followed.number}</b></span> : 'Follow a team'}
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </button>
          {viewing && (
            <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-sm text-amber-800">
              Viewing <b>{viewing}</b>
              {attending && !attending.has(viewing) ? (
                <span className="text-amber-700">(not at this event)</span>
              ) : (
                <button type="button" className="font-semibold text-indigo-700 hover:underline"
                  onClick={() => onPick({ number: viewing, name: teamRow(viewing)?.teamName ?? '' })}>
                  Follow
                </button>
              )}
            </span>
          )}
          {viewed && <AwardChips awards={viewedAwards} href={tabHref('awards')} />}
          {ready && (tab === 'teams' || tab === 'live') && multi && (
            <label className="ml-auto inline-flex items-center gap-2 text-sm text-gray-700">
              <span className="sr-only sm:not-sr-only">Division</span>
              {(tab === 'teams' ? divisionPending : liveDivisionPending) && (
                <span className="inline-flex items-center gap-1 text-gray-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Finding {viewed}&apos;s division…</span>
              )}
              <select aria-label="Division"
                value={tab === 'live' ? (liveDivision ? String(liveDivision.id) : '') : division ? String(division.id) : String(ALL_DIVISIONS)}
                onChange={e => router.replace(href({ tab, team: params.team, division: Number(e.target.value) }), { scroll: false })}
                className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200">
                {tab === 'live'
                  ? !liveDivision && <option value="" disabled>Division…</option>
                  : <option value={String(ALL_DIVISIONS)}>All divisions</option>}
                {divisions.map(d => <option key={d.id} value={String(d.id)}>{d.name}</option>)}
              </select>
            </label>
          )}
        </div>
      )}

      <div aria-live="polite">
        {showPrompt && askFavorite && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm">
            <p className="text-gray-800">Following {askFavorite}. Add it to your favorites too?</p>
            <div className="ml-auto flex gap-2">
              <Button size="sm" variant="outline" className="bg-white" onClick={() => {
                myTeam.declineFavorite(askFavorite, program);
                setAskFavorite(null);
              }}>Not now</Button>
              <Button size="sm" className="bg-indigo-600 text-white hover:bg-indigo-700" onClick={() => {
                const row = teamRow(askFavorite) ?? ({ teamNumber: askFavorite, teamName: followed?.name ?? '' } as EventRanking);
                addToFavorites(rankingToTeam(row, program));
                setAskFavorite(null);
              }}>Add</Button>
            </div>
          </div>
        )}
      </div>

      <nav aria-label="Event sections" className="-mx-4 mb-6 overflow-x-auto border-b border-gray-200 px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1">
          {hubTabs(LIVE_PAGE_ON, { skills: hasSkills, awards: awards.length > 0 }, linkTab, status === 'Past').map(t => (
            <li key={t.id}>
              <Link href={tabHref(t.id)} replace scroll={false} aria-current={ready && tab === t.id ? 'page' : undefined}
                className={`inline-block whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium ${ready && tab === t.id
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-gray-600 hover:border-gray-300 hover:text-gray-900'}`}>
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <HubNotes key={`${eventId}:${tab}`} meta={{ eventId, matchType: program, eventName: ev.name, season, start: ev.start }} teamRow={teamRow}>
        {!ready ? <ContentSkeleton /> : tab === 'live' ? (
          <LiveView
            key={eventId}
            eventId={eventId}
            program={program}
            division={liveDivision}
            divisionPending={liveDivisionPending}
            marks={{ ...marks, onOpenMatch: () => { openedMatch.current = true; },
              matchHref: match => href({ tab: 'live', match, division: liveDivision?.id, team: params.team }) }}
            detail={params.match}
            season={season}
            closeDetail={() => {
              if (openedMatch.current) router.back();
              else router.replace(tabHref('live'), { scroll: false });
            }}
            myTeams={liveTeams}
            awards={awards}
            awardsHref={tabHref('awards')}
          />
        ) : tab === 'skills' ? (
          <EventSkillsView q={skillsQ} marks={marks} teamHref={teamHref} />
        ) : tab === 'awards' ? (
          <EventAwardsView q={awardsQ} marks={marks} teamHref={teamHref} />
        ) : tab === 'teams' ? (
          (
            <EventRankingsView
              eventId={eventId}
              matchType={program}
              season={season}
              divisionId={multi && division ? String(division.id) : undefined}
              divisionName={multi ? division?.name ?? null : null}
              eventName={ev.name}
              highlightTeam={viewed ?? undefined}
              showTitle={false}
              scoutHref={tabHref('scouting')}
              teamHref={teamHref}
            />
          )
        ) : tab === 'team' ? (
          <MyTeamTab
            ev={ev} viewed={viewed} programTeam={programTeam} attending={attending}
            division={multi ? teamDiv.division : divisions[0] ?? null} divisionPending={multi && teamDiv.pending}
            season={season} onChoose={() => setSwitcherOpen(true)} awards={viewedAwards}
            teamsHref={href({ tab: 'teams', team: params.team, division: ALL_DIVISIONS })}
            rankingsHref={tabHref('teams')} teamHref={teamHref}
          />
        ) : (
          <ScoutEventView followed={followed?.number} eventId={eventId} matchType={program} season={season} eventName={ev.name}
            showTitle={false} rankingsHref={tabHref('teams')} teamHref={teamHref} />
        )}
      </HubNotes>

      <TeamSwitcher open={switcherOpen} onOpenChange={setSwitcherOpen} teams={teams} teamsError={teamsQ.isError}
        followed={followed} mine={mine} onPick={onPick} />
    </>
  );
}

function MyTeamTab({ ev, viewed, programTeam, attending, division, divisionPending, season, onChoose, teamsHref, rankingsHref, teamHref, awards }: {
  ev: EventDetails;
  viewed: string | null;
  programTeam: FollowedTeam | null;
  attending: ReadonlySet<string> | null;
  division: { id: number; name: string } | null;
  divisionPending: boolean;
  season?: string;
  onChoose: () => void;
  teamsHref: string;
  rankingsHref: string;
  teamHref: (team: string) => string;
  /** The viewed team's awards here */
  awards: readonly EventAward[];
}) {
  const choose = <Button className="mt-4" onClick={onChoose}>Choose a team</Button>;
  if (!viewed) {
    const away = programTeam && attending && !attending.has(programTeam.number);
    return (
      <Card className="border-dashed">
        <CardContent className="p-10 text-center">
          <p className="text-gray-700">
            {away ? `Your team ${programTeam.number} isn't registered for this event. ` : ''}
            Follow a team at this event to see its matches here.
          </p>
          {choose}
        </CardContent>
      </Card>
    );
  }
  if (attending && !attending.has(viewed)) {
    return (
      <Card className="border-dashed">
        <CardContent className="p-10 text-center">
          <p className="text-gray-700">{viewed} isn&apos;t registered for this event.</p>
          {choose}
        </CardContent>
      </Card>
    );
  }
  if (divisionPending) {
    return (
      <div className="space-y-3" aria-busy="true">
        <p className="inline-flex items-center gap-2 text-sm text-gray-600"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Finding {viewed}&apos;s division…</p>
        <ContentSkeleton />
      </div>
    );
  }
  const won = <TeamAwardsStrip team={viewed} awards={awards} />;
  if (!division) {
    return (
      <>
        {won}
        <Card className="border-dashed">
          <CardContent className="p-10 text-center">
            <p className="text-gray-700">{viewed}&apos;s division isn&apos;t known yet: division lists come out with the match schedule.</p>
            <Button asChild variant="outline" className="mt-4"><Link href={teamsHref} replace scroll={false}>See all teams</Link></Button>
          </CardContent>
        </Card>
      </>
    );
  }
  return (
    <>
      {won}
      <TeamEventView
        key={viewed}
        teamNumber={viewed}
        eventId={String(ev.id)}
        divisionId={String(division.id)}
        divisionName={division.name}
        matchType={ev.matchType}
        season={season}
        eventName={ev.name}
        eventStart={ev.start}
        eventEnd={ev.end}
        showTitle={false}
        rankingsHref={rankingsHref}
        teamHref={teamHref}
      />
    </>
  );
}

function ContentSkeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

function HubSkeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      <Skeleton className="h-9 w-3/4" />
      <Skeleton className="h-5 w-1/2" />
      <Skeleton className="h-8 w-48" />
      <ContentSkeleton />
    </div>
  );
}
