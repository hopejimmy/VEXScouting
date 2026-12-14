'use client';

import { useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Trophy, TrendingUp, Users, Download, Tag, ClipboardList } from 'lucide-react';
import Link from 'next/link';
import { useScouting } from '@/contexts/ScoutingContext';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useEventRankings } from '@/hooks/useEventRankings';
import { useSkillsSeasons, skillsSeasonLabel } from '@/hooks/useSkillsSeasons';
import { RankingsTable, sortRankings, rankOf, type RankBy } from '@/components/event-rankings/RankingsTable';
import { Header } from '@/components/navigation/Header';
import { timeAgo } from '@/lib/timeAgo';

export default function EventRankingsPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const eventId = params.eventId as string;
  const urlMatchType = searchParams.get('matchType') || 'VRC';
  const returnUrl = searchParams.get('returnUrl') || '/';
  const highlightTeam = searchParams.get('highlightTeam') || undefined;
  const eventNameFromUrl = searchParams.get('eventName') || null;
  const divisionId = searchParams.get('divisionId') || undefined;
  const divisionName = searchParams.get('divisionName') || null;
  // Event's season: world skills rankings come from it (looked up by the API when absent)
  const season = searchParams.get('season') || undefined;
  
  const [selectedGrade, setSelectedGrade] = useState<string>('All');
  // The order chosen on the page; by default what the API ranked by
  // (strength for VRC, skills otherwise)
  const [rankByChoice, setRankByChoice] = useState<RankBy | null>(null);

  const { data, isLoading, error } = useEventRankings(eventId, urlMatchType, selectedGrade, divisionId, season);
  // My scouting notes for this event (ratings show next to the team)
  const scoutNotes = useScouting().store.events[eventId]?.teams;
  const scoutedTeams = scoutNotes ? Object.keys(scoutNotes).length : 0;
  // The API answers in the event's own program, whatever the link said
  const matchType = data?.matchType || urlMatchType;
  const { data: skillsSeasons } = useSkillsSeasons(matchType);
  const skillsSeasonName = skillsSeasonLabel(skillsSeasons, data?.seasonId);
  // VRC: ranked by strength, switchable to skills
  const hasStrength = data?.rankedBy === 'strength';
  const rankBy: RankBy = hasStrength ? (rankByChoice ?? 'strength') : 'skills';
  const withScore = !data ? 0
    : rankBy === 'strength' ? (data.teamsWithStrength ?? data.teamsWithRankings)
    : (data.teamsWithSkills ?? data.teamsWithRankings);
  const withoutScore = data ? Math.max(0, data.teamsInEvent - withScore) : 0;
  
  // Use event name from URL if available, otherwise use data from API
  const displayEventName = eventNameFromUrl || data?.eventName || 'Event Rankings';

  const handleBack = () => {
    router.push(returnUrl);
  };

  const handleExport = () => {
    if (!data || !data.rankings) return;
    
    // Create CSV content, in the mode's ranking order (header sorting is not applied)
    const ordered = sortRankings(data.rankings, rankBy);
    const headers = [rankBy === 'strength' ? 'Rank (Strength)' : 'Rank (Skills)', 'Team Number', 'Team Name', 'Grade',
      ...(hasStrength ? ['Strength', 'Tier', 'Events This Season', 'CCWM', 'Win Rate'] : []),
      'World Rank', 'Combined Score', 'Auto Skills', 'Driver Skills', 'Organization', 'Region'];
    const rows = ordered.map(team => [
      rankOf(team, rankBy),
      team.teamNumber,
      team.teamName,
      team.grade,
      ...(hasStrength ? [team.strength, team.tier, team.strengthEvents, team.ccwm, team.winRate] : []),
      team.worldRank,
      team.combinedScore,
      team.highestAutonomousSkills,
      team.highestDriverSkills,
      team.organization,
      team.region
    ]);

    const csvContent = [
      headers.join(','),
      ...rows.map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
    ].join('\n');
    
    // Download file
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `event-${eventId}-rankings-${matchType}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50">
      <Header />
      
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
            onClick={handleBack}
            className="flex items-center space-x-2 text-gray-600 hover:text-gray-900"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Team Details</span>
          </Button>
        </motion.div>

        {isLoading && (
          <div className="space-y-6">
            <Skeleton className="h-12 w-3/4" />
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-96 w-full" />
          </div>
        )}

        {error && (
          <Card className="p-8 text-center border-red-200 bg-red-50">
            <div className="text-red-600 mb-2">⚠️ Error</div>
            <p className="text-red-700">Failed to load event rankings. Please try again.</p>
          </Card>
        )}

        {data && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
            className="space-y-6"
          >
            {/* Event Header */}
            <div>
              <div className="flex items-start justify-between mb-4">
                <div>
                  <h1 className="text-4xl font-bold text-gray-900 mb-2">
                    {displayEventName}
                  </h1>
                  <div className="flex items-center flex-wrap gap-2 text-gray-600">
                    <Badge className="bg-blue-100 text-blue-700 border-blue-200">
                      {data.matchType}
                    </Badge>
                    {skillsSeasonName && (
                      <Badge variant="outline" title="World skills rankings are from the event's season">
                        Skills: {skillsSeasonName}
                      </Badge>
                    )}
                    <span className="text-sm">Event ID: {data.eventId}</span>
                  </div>
                </div>
                
                {/* Grade Filter */}
                {data.gradeBreakdown && (
                  data.gradeBreakdown['High School'] > 0 ||
                  data.gradeBreakdown['Middle School'] > 0 ||
                  data.gradeBreakdown['Elementary School'] > 0
                ) && (
                  <div className="flex flex-col items-end space-y-2">
                    <label className="text-sm font-medium text-gray-700">Filter by Grade:</label>
                    <Select value={selectedGrade} onValueChange={setSelectedGrade}>
                      <SelectTrigger className="w-[200px]">
                        <SelectValue placeholder="Select grade" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="All">
                          All ({data.totalTeamsInEvent})
                        </SelectItem>
                        {data.gradeBreakdown['High School'] > 0 && (
                          <SelectItem value="High School">
                            High School ({data.gradeBreakdown['High School']})
                          </SelectItem>
                        )}
                        {data.gradeBreakdown['Middle School'] > 0 && (
                          <SelectItem value="Middle School">
                            Middle School ({data.gradeBreakdown['Middle School']})
                          </SelectItem>
                        )}
                        {data.gradeBreakdown['Elementary School'] > 0 && (
                          <SelectItem value="Elementary School">
                            Elementary School ({data.gradeBreakdown['Elementary School']})
                          </SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            </div>

            {data.divisionPending && (
              <Card className="border-amber-200 bg-amber-50">
                <CardContent className="py-3 text-sm text-amber-800">
                  The {divisionName ? `${divisionName} ` : ''}division list is not out yet (it comes with the match schedule).
                  Showing all {data.teamsInEvent} teams registered for the event.
                </CardContent>
              </Card>
            )}

            {/* Statistics Cards */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              {(() => {
                // Only when the rankings are of one division (not a one-division
                // event, nor a division whose list is not out yet)
                const resolvedDivisionName = data.divisionId && !data.divisionPending ? (data.divisionName || divisionName) : null;
                if (resolvedDivisionName) {
                  return (
                    <Card>
                      <CardHeader className="pb-3">
                        <CardTitle className="text-sm font-medium text-gray-600 flex items-center space-x-2">
                          <Tag className="w-4 h-4" />
                          <span>Division</span>
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <p className="text-2xl font-bold text-gray-900 truncate" title={resolvedDivisionName}>
                          {resolvedDivisionName}
                        </p>
                        <p className="text-sm text-gray-500 mt-1">{data.teamsInEvent} teams</p>
                        {data.teamsUpdatedAt && (
                          <p className="text-xs text-gray-400 mt-1">Team list updated {timeAgo(data.teamsUpdatedAt)}</p>
                        )}
                      </CardContent>
                    </Card>
                  );
                }
                return (
                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-medium text-gray-600 flex items-center space-x-2">
                        <Users className="w-4 h-4" />
                        <span>Total Teams</span>
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-3xl font-bold text-gray-900">{data.teamsInEvent}</p>
                      {data.teamsUpdatedAt && (
                        <p className="text-xs text-gray-400 mt-1">Team list updated {timeAgo(data.teamsUpdatedAt)}</p>
                      )}
                    </CardContent>
                  </Card>
                );
              })()}

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-medium text-gray-600 flex items-center space-x-2">
                    <Trophy className="w-4 h-4" />
                    <span>{rankBy === 'strength' ? 'With Strength' : 'With Skills'}</span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-bold text-green-600">{withScore}</p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-medium text-gray-600 flex items-center space-x-2">
                    <TrendingUp className="w-4 h-4" />
                    <span>Coverage</span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-bold text-blue-600">
                    {data.teamsInEvent > 0
                      ? Math.round((withScore / data.teamsInEvent) * 100)
                      : 0}%
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-medium text-gray-600">
                    Actions
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  <Button asChild size="sm" className="w-full">
                    <Link href={`/scout/${eventId}?${new URLSearchParams({ matchType: data.matchType || urlMatchType, ...(season ? { season } : {}), eventName: data.eventName })}`}>
                      <ClipboardList className="w-4 h-4 mr-2" />
                      {scoutedTeams > 0 ? `Scouting (${scoutedTeams} noted)` : 'Scout this event'}
                    </Link>
                  </Button>
                  <Button 
                    variant="outline" 
                    size="sm"
                    onClick={handleExport}
                    className="w-full"
                    disabled={!data.rankings || data.rankings.length === 0}
                  >
                    <Download className="w-4 h-4 mr-2" />
                    Export CSV
                  </Button>
                </CardContent>
              </Card>
            </div>

            {/* Info Message */}
            {withoutScore > 0 && (
              <Card className="bg-yellow-50 border-yellow-200">
                <CardContent className="pt-4">
                  <p className="text-yellow-800 text-sm">
                    {rankBy === 'strength'
                      ? <>ℹ️ {withoutScore} team(s) at this event have no processed match results this season yet, so no strength score.
                        They are listed last, by world skills.</>
                      : <>ℹ️ {withoutScore} team(s) at this event don&apos;t have world skills rankings yet.
                        They may not have participated in skills challenges or data hasn&apos;t been uploaded.</>}
                  </p>
                </CardContent>
              </Card>
            )}

            {/* Rankings Table */}
            <div>
              <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-2xl font-bold text-gray-900">
                    {rankBy === 'strength' ? 'Event Rankings (by Strength)' : 'Event Rankings (by World Skills)'}
                  </h2>
                  <p className="text-gray-600 mt-1">
                    {rankBy === 'strength'
                      ? 'Strength: 50% CCWM, 25% win rate and 25% skills, from this season\'s matches. Hover a score for CCWM, win rate and events.'
                      : 'Teams ranked by: Combined Score → Auto Skills → Driver Skills → World Rank'}
                  </p>
                </div>
                {hasStrength && (
                  <div className="inline-flex rounded-lg border border-gray-200 bg-white p-1 self-start sm:self-auto" role="group" aria-label="Rank by">
                    <span className="px-2 py-1 text-sm text-gray-500">Rank by</span>
                    {(['strength', 'skills'] as const).map(mode => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setRankByChoice(mode)}
                        aria-pressed={rankBy === mode}
                        className={`px-3 py-1 text-sm font-medium rounded-md ${rankBy === mode ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100'}`}
                      >
                        {mode === 'strength' ? 'Strength' : 'Skills'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <RankingsTable
                key={rankBy}
                rankings={data.rankings}
                highlightTeam={highlightTeam}
                rankBy={rankBy}
                showStrength={hasStrength}
                notes={scoutNotes}
              />
            </div>
          </motion.div>
        )}
      </main>
    </div>
  );
}

