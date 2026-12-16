'use client';

import { useState, useEffect } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Trophy, Users, MapPin, Building, Heart, GitCompare } from 'lucide-react';
import { motion } from 'framer-motion';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { RankBadge } from '@/components/RankBadge';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { useFavorites } from '@/contexts/FavoritesContext';
import { useCompare } from '@/contexts/CompareContext';
import { FollowButton } from '@/components/team/FollowButton';
import type { Team } from '@/types/skills';
import { useTeam } from '@/hooks/useTeam';
import { useTeamEvents } from '@/hooks/useTeamEvents';
import { SkillsSection } from '@/components/team/SkillsSection';
import { EventsSection } from '@/components/team/EventsSection';
import { Separator } from '@/components/ui/separator';
import { useSeasons } from '@/hooks/useSeasons';
import { Footer } from '@/components/navigation/Footer';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatSeasonName } from '@/lib/seasons';

export default function TeamDetailPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const teamNumber = params.teamNumber as string;
  const matchTypeParam = searchParams.get('matchType') || undefined;
  // ?season=<id> (from search results, favorites, compare) fixes the season.
  const seasonParam = searchParams.get('season');
  const [mounted, setMounted] = useState(false);
  const [selectedSeasonId, setSelectedSeasonId] = useState<string | null>(seasonParam);
  // Auto-selection keeps refining the default season until it lands on one that
  // has events for this team. A season in the URL or a manual pick from the
  // dropdown turns it off.
  const [autoSelectSeason, setAutoSelectSeason] = useState(!seasonParam);

  useEffect(() => {
    setMounted(true);
  }, []);

  // The selected season drives everything on the page: rank, skills and events.
  // Until a season is chosen the API returns the current season.
  const { data: team, isLoading: isTeamLoading, isFetching: isTeamFetching, error: teamError } =
    useTeam(teamNumber, matchTypeParam, selectedSeasonId ?? undefined);
  
  // Fetch seasons for the team's specific program (VRC, VEXIQ, or VEXU)
  // This ensures we get the correct seasons for the team's program
  const { data: seasons, isLoading: isSeasonsLoading } = useSeasons(team?.matchType);
  
  // Stage 1 — initial pick: the most recently started season.
  // Seasons are sorted by start date descending. The newest one can be a just-
  // published season that has already "started" (e.g. 2026-2027 opens in April
  // 2026) but has no events yet, so Stage 2 below corrects for that.
  useEffect(() => {
    if (seasons && seasons.length > 0 && selectedSeasonId === null) {
      const now = Date.now();
      const current = seasons.find(s => new Date(s.start).getTime() <= now) ?? seasons[0];
      setSelectedSeasonId(current.id.toString());
    }
  }, [seasons, selectedSeasonId]);

  // CRITICAL: Pass matchType to useTeamEvents to prevent race condition
  // Only fetch events when we have the team data with matchType AND a selected season
  const { data: events, isLoading: isEventsLoading, error: eventsError } = useTeamEvents(
    teamNumber,
    selectedSeasonId || '',
    team?.matchType
  );

  // Stage 2 — fall back to the most recent season that actually has events.
  // Nominal season end dates sit in December, so a finished season (e.g. 2025-2026
  // ended 2025-12-25) no longer "brackets" today while the empty new season does.
  // Bracket-by-date can't distinguish them; only the event count can. So if the
  // auto-selected season returns zero events, advance to the next older started
  // season until one has events. Stops once the user picks a season manually.
  useEffect(() => {
    if (!autoSelectSeason) return;
    if (!seasons || !selectedSeasonId || isEventsLoading) return;
    if (!events || events.length > 0) return; // not loaded yet, or has events → done
    const now = Date.now();
    const started = seasons.filter(s => new Date(s.start).getTime() <= now);
    const idx = started.findIndex(s => s.id.toString() === selectedSeasonId);
    if (idx >= 0 && idx < started.length - 1) {
      setSelectedSeasonId(started[idx + 1].id.toString());
    }
  }, [autoSelectSeason, seasons, selectedSeasonId, events, isEventsLoading]);

  const handleBackClick = () => {
    // returnUrl keeps the search, program and season of the page we came from
    const returnUrl = searchParams.get('returnUrl');
    router.push(returnUrl && returnUrl.startsWith('/') && !returnUrl.startsWith('//') ? returnUrl : '/');
  };

  const handleSeasonChange = (seasonId: string) => {
    if (!seasonId) return; // Radix Select can report '' while its options load
    setAutoSelectSeason(false);
    setSelectedSeasonId(seasonId);
    // Keep the choice in the URL so reload and back navigation keep it
    const params = new URLSearchParams(searchParams.toString());
    params.set('season', seasonId);
    if (team?.matchType) params.set('matchType', team.matchType);
    router.replace(`/team/${encodeURIComponent(teamNumber)}?${params.toString()}`);
  };

  const selectedSeason = seasons?.find(s => s.id.toString() === selectedSeasonId);
  const seasonLabel = selectedSeasonId ? formatSeasonName(selectedSeason?.name, selectedSeasonId) : '';

  if (!mounted) {
    return (
      <div className="min-h-screen">
        <header className="bg-white/80 backdrop-blur-md border-b border-gray-200 sticky top-0 z-50">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex items-center justify-between h-16">
              <div className="flex items-center space-x-3">
                <div className="w-8 h-8 bg-gradient-to-br from-blue-600 to-purple-600 rounded-lg flex items-center justify-center">
                  <Trophy className="w-5 h-5 text-white" />
                </div>
                <h1 className="text-xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
                  VEX Scouting
                </h1>
              </div>
            </div>
          </div>
        </header>
        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="animate-pulse">
            <div className="h-8 bg-gray-200 rounded w-1/4 mb-8"></div>
            <div className="h-12 bg-gray-200 rounded w-1/2 mb-4"></div>
            <div className="h-6 bg-gray-200 rounded w-1/3 mb-8"></div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50">
      {/* Header */}
      <header className="bg-white/80 backdrop-blur-md border-b border-gray-200 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center space-x-3">
              <div className="w-8 h-8 bg-gradient-to-br from-blue-600 to-purple-600 rounded-lg flex items-center justify-center">
                <Trophy className="w-5 h-5 text-white" />
              </div>
              <h1 className="text-xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
                VEX Scouting
              </h1>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Back Button */}
        <motion.div
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.4 }}
          className="mb-6"
        >
          <Button
            variant="ghost"
            onClick={handleBackClick}
            className="flex items-center space-x-2 text-gray-600 hover:text-gray-900"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Search</span>
          </Button>
        </motion.div>

        {isTeamLoading && (
          <div className="space-y-6">
            <div className="flex items-center space-x-4">
              <Skeleton className="h-20 w-20 rounded-full" />
              <div className="space-y-2">
                <Skeleton className="h-8 w-[300px]" />
                <Skeleton className="h-4 w-[200px]" />
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {[...Array(6)].map((_, i) => (
                <Card key={i} className="p-6">
                  <Skeleton className="h-4 w-full mb-4" />
                  <Skeleton className="h-8 w-3/4" />
                </Card>
              ))}
            </div>
          </div>
        )}

        {teamError && (
          <Card className="p-8 text-center border-red-200 bg-red-50">
            <div className="text-red-600 mb-2">⚠️ Error</div>
            <p className="text-red-700">Failed to fetch team details. Please try again.</p>
          </Card>
        )}

        {team && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
            className="space-y-8"
          >
            {/* Team Header */}
            <div className="flex items-center space-x-6">
              <div className="relative h-20 w-20 rounded-full overflow-hidden bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center shadow-lg">
                <span className="text-white font-bold text-2xl">
                  {team.teamNumber.slice(-2)}
                </span>
              </div>
              <div className="flex-1">
                <h1 className="text-4xl font-bold text-gray-900 mb-2">
                  Team {team.teamNumber}
                </h1>
                <p className="text-xl text-gray-600 mb-2">{team.teamName}</p>
                <div className="flex items-center space-x-4 text-sm text-gray-500">
                  <div className="flex items-center space-x-1">
                    <Building className="w-4 h-4" />
                    <span>{team.organization}</span>
                  </div>
                  <div className="flex items-center space-x-1">
                    <MapPin className="w-4 h-4" />
                    <span>{team.eventRegion}, {team.country}</span>
                  </div>
                </div>
              </div>
              <div className="flex flex-col items-end space-y-2">
                <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
                  <RankBadge
                    rank={team.rank}
                    grade={team.grade}
                    prefix="Rank "
                    className={`text-lg px-4 py-2 transition-opacity ${isTeamFetching ? 'opacity-50' : ''}`}
                    title={seasonLabel ? `World skills rank in ${seasonLabel}` : undefined}
                  />
                  <Badge className={getMatchTypeBadgeColor(team.matchType)} variant="outline">
                    {team.matchType}
                  </Badge>
                  <TeamActions team={team} />
                </div>
                {/* Last Updated Timestamp */}
                {team.lastUpdated && (
                  <p className="text-xs text-gray-500">
                    Data updated: {new Date(team.lastUpdated).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric'
                    })}
                  </p>
                )}
              </div>
            </div>

            {/* Season: drives the rank above, skills and events below */}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <span className="text-sm font-medium text-gray-700">Season</span>
              <Select
                value={selectedSeasonId || undefined}
                onValueChange={handleSeasonChange}
                disabled={isSeasonsLoading}
              >
                <SelectTrigger className="w-[260px] bg-white" aria-label="Season">
                  <SelectValue placeholder="Select a season" />
                </SelectTrigger>
                <SelectContent>
                  {seasons?.map((season) => (
                    <SelectItem key={season.id} value={season.id.toString()}>
                      {formatSeasonName(season.name, season.id)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Skills Section */}
            <Separator />

            <SkillsSection
              teamNumber={teamNumber}
              team={team}
              isLoading={isTeamLoading}
              error={teamError}
              seasonLabel={seasonLabel}
              isUpdating={isTeamFetching}
            />

            {/* Events Section */}
            <Separator />

            <EventsSection
              teamNumber={teamNumber}
              events={events || []}
              isLoading={isEventsLoading}
              error={eventsError}
              currentSeasonId={selectedSeasonId}
              matchType={team.matchType}
              seasonLabel={seasonLabel}
              returnUrl={searchParams.get('returnUrl')}
            />

            {/* Team Information */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.4 }}
            >
              <h2 className="text-2xl font-bold text-gray-900 mb-6 flex items-center space-x-2">
                <Users className="w-6 h-6" />
                <span>Team Information</span>
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center space-x-2">
                      <Building className="w-5 h-5" />
                      <span>Organization</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-lg font-medium">{team.organization}</p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center space-x-2">
                      <MapPin className="w-5 h-5" />
                      <span>Location</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-lg font-medium">{team.eventRegion}, {team.country}</p>
                  </CardContent>
                </Card>
              </div>
            </motion.div>
          </motion.div>
        )}
      </main>
      
      {/* Footer */}
      <Footer />
    </div>
  );
}

function TeamActions({ team }: { team: Team }) {
  const { addToFavorites, removeFromFavorites, isFavorite } = useFavorites();
  const { addToCompare, removeFromCompare, isInCompare, canAddToCompare } = useCompare();

  const handleFavoriteClick = () => {
    if (isFavorite(team.teamNumber, team.matchType)) {
      removeFromFavorites(team.teamNumber, team.matchType);
    } else {
      addToFavorites(team);
    }
  };

  const handleCompareClick = () => {
    if (isInCompare(team.teamNumber)) {
      removeFromCompare(team.teamNumber);
    } else if (canAddToCompare) {
      addToCompare(team);
    }
  };

  return (
    <div className="flex items-center space-x-2">
      <Button
        size="icon"
        variant="outline"
        onClick={handleFavoriteClick}
        title={isFavorite(team.teamNumber, team.matchType) ? 'Remove from Favorites' : 'Add to Favorites'}
        className={`h-10 w-10 ${
          isFavorite(team.teamNumber, team.matchType)
            ? 'bg-red-50 text-red-600 border-red-200 hover:bg-red-100'
            : 'text-gray-600 hover:text-red-600'
        }`}
      >
        <Heart className={`h-5 w-5 ${isFavorite(team.teamNumber, team.matchType) ? 'fill-current' : ''}`} />
      </Button>
      <Button
        size="icon"
        variant="outline"
        onClick={handleCompareClick}
        disabled={!canAddToCompare && !isInCompare(team.teamNumber)}
        title={isInCompare(team.teamNumber) ? 'Remove from Compare' : 'Add to Compare'}
        className={`h-10 w-10 ${
          isInCompare(team.teamNumber)
            ? 'bg-blue-50 text-blue-600 border-blue-200 hover:bg-blue-100'
            : 'text-gray-600 hover:text-blue-600'
        }`}
      >
        <GitCompare className="h-5 w-5" />
      </Button>
      <FollowButton key={`${team.teamNumber}::${team.matchType}`} team={team} />
    </div>
  );
}

// Helper function to get match type badge color
function getMatchTypeBadgeColor(matchType: string): string {
  switch (matchType) {
    case 'VEXIQ': return 'bg-green-100 text-green-700 border-green-200';
    case 'VEXU': return 'bg-purple-100 text-purple-700 border-purple-200';
    case 'VRC': return 'bg-blue-100 text-blue-700 border-blue-200';
    default: return 'bg-gray-100 text-gray-700 border-gray-200';
  }
} 