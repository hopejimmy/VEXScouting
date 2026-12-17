'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowUpDown, ArrowUp, ArrowDown, Trophy, Target, Gamepad2, Zap } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { TierChip } from '@/components/team/TierChip';
import type { EventRanking } from '@/types/skills';
import { RatingDisplay } from '@/components/scouting/RatingStars';
import type { TeamNote } from '@/lib/scouting';

export type RankBy = 'strength' | 'skills';

interface RankingsTableProps {
  rankings: EventRanking[];
  highlightTeam?: string;
  // Order and rank shown: by strength (VRC) or by world skills
  rankBy: RankBy;
  // Show the Strength column (VRC)
  showStrength: boolean;
  // My scouting notes at this event, by team number (upper case)
  notes?: Record<string, TeamNote>;
  // Where a team's number links (its matches in the event hub); plain text without it
  teamHref?: (team: string) => string;
}

type SortField = 'rank' | 'strength' | 'worldRank' | 'combinedScore' | 'autonomousSkills' | 'driverSkills';
type SortDirection = 'asc' | 'desc';

// Ranks read best-first ascending; scores descending
const FIRST_DIRECTION: Record<SortField, SortDirection> = {
  rank: 'asc', worldRank: 'asc', strength: 'desc', combinedScore: 'desc', autonomousSkills: 'desc', driverSkills: 'desc',
};

/** The team's rank in the chosen order (null: no score for it). */
export function rankOf(team: EventRanking, rankBy: RankBy): number | null {
  return rankBy === 'strength' ? (team.strength == null ? null : team.eventRank) : team.skillsRank;
}

function valueOf(team: EventRanking, field: SortField, rankBy: RankBy): number | null {
  switch (field) {
    case 'rank': return rankOf(team, rankBy);
    case 'strength': return team.strength ?? null;
    case 'worldRank': return team.worldRank;
    case 'combinedScore': return team.combinedScore;
    case 'autonomousSkills': return team.highestAutonomousSkills;
    case 'driverSkills': return team.highestDriverSkills;
  }
}

/**
 * Teams in the chosen order: `field` in `direction`, teams without a value
 * last (whatever the direction), then the default order of `rankBy`.
 */
export function sortRankings(rankings: EventRanking[], rankBy: RankBy, field: SortField = 'rank', direction: SortDirection = 'asc') {
  const base = (a: EventRanking, b: EventRanking) =>
    rankBy === 'skills'
      ? (a.skillsRank ?? Infinity) - (b.skillsRank ?? Infinity) || a.eventRank - b.eventRank
      : a.eventRank - b.eventRank;
  return [...rankings].sort((a, b) => {
    const av = valueOf(a, field, rankBy);
    const bv = valueOf(b, field, rankBy);
    if (av == null || bv == null) return (av == null ? 1 : 0) - (bv == null ? 1 : 0) || base(a, b);
    return (direction === 'asc' ? av - bv : bv - av) || base(a, b);
  });
}

const dash = <span className="text-gray-400">—</span>;

export function RankingsTable({ rankings, highlightTeam, rankBy, showStrength, notes, teamHref }: RankingsTableProps) {
  const [sortField, setSortField] = useState<SortField>('rank');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection(FIRST_DIRECTION[field]);
    }
  };

  const sortedRankings = sortRankings(rankings, rankBy, sortField, sortDirection);

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown className="w-4 h-4 text-gray-400" />;
    return sortDirection === 'asc'
      ? <ArrowUp className="w-4 h-4 text-blue-600" />
      : <ArrowDown className="w-4 h-4 text-blue-600" />;
  };

  const SortableHeader = ({ field, children }: { field: SortField; children: React.ReactNode }) => (
    <th
      className="px-3 py-3 sm:px-6 sm:py-4 text-left text-sm font-semibold text-gray-900 cursor-pointer hover:bg-gray-100"
      onClick={() => handleSort(field)}
    >
      <div className="flex items-center space-x-2 whitespace-nowrap">
        {children}
        <SortIcon field={field} />
      </div>
    </th>
  );

  return (
    <div className="overflow-x-auto">
      <Card>
        <table className="w-full">
          <thead className="bg-gray-50 border-b">
            <tr>
              <SortableHeader field="rank">
                <Trophy className="w-4 h-4" />
                <span>{rankBy === 'strength' ? 'Rank' : 'Event Rank'}</span>
              </SortableHeader>
              <th className="px-3 py-3 sm:px-6 sm:py-4 text-left text-sm font-semibold text-gray-900">
                Team
              </th>
              {showStrength && (
                <SortableHeader field="strength">
                  <Zap className="w-4 h-4" />
                  <span>Strength</span>
                </SortableHeader>
              )}
              <th className="px-3 py-3 sm:px-6 sm:py-4 text-left text-sm font-semibold text-gray-900">
                Grade
              </th>
              <SortableHeader field="worldRank">
                <span>World Rank</span>
              </SortableHeader>
              <SortableHeader field="combinedScore">
                <span>{showStrength ? 'Skills' : 'Score'}</span>
              </SortableHeader>
              <SortableHeader field="autonomousSkills">
                <Target className="w-4 h-4" />
                <span>Auto</span>
              </SortableHeader>
              <SortableHeader field="driverSkills">
                <Gamepad2 className="w-4 h-4" />
                <span>Driver</span>
              </SortableHeader>
              <th className="px-3 py-3 sm:px-6 sm:py-4 text-left text-sm font-semibold text-gray-900">
                Organization
              </th>
              <th className="px-3 py-3 sm:px-6 sm:py-4 text-left text-sm font-semibold text-gray-900">
                Region
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {sortedRankings.map((team) => {
              const isHighlighted = team.teamNumber === highlightTeam;
              const rank = rankOf(team, rankBy);
              const events = team.strengthEvents ?? 0;

              return (
                <tr
                  key={team.teamNumber}
                  data-team={team.teamNumber}
                  className={`hover:bg-gray-50 ${isHighlighted ? 'bg-blue-50 border-l-4 border-blue-500' : ''}`}
                >
                  <td className="px-3 py-3 sm:px-6 sm:py-4 whitespace-nowrap">
                    {rank == null ? dash : (
                      <div className="flex items-center space-x-2">
                        {rank <= 3 && (
                          <span className="text-xl sm:text-2xl">
                            {rank === 1 ? '🥇' : rank === 2 ? '🥈' : '🥉'}
                          </span>
                        )}
                        <span className="text-lg font-bold text-gray-900">
                          #{rank}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3 sm:px-6 sm:py-4 max-w-[8.5rem] sm:max-w-none break-words">
                    <div className="flex flex-col">
                      {teamHref
                        ? <Link href={teamHref(team.teamNumber)} className="font-semibold text-gray-900 hover:underline">{team.teamNumber}</Link>
                        : <span className="font-semibold text-gray-900">{team.teamNumber}</span>}
                      <span className="text-sm text-gray-600">{team.teamName}</span>
                      {notes?.[team.teamNumber.toUpperCase()] && (
                        <span className="mt-0.5" title={notes[team.teamNumber.toUpperCase()].note || 'My scouting note'}>
                          <RatingDisplay rating={notes[team.teamNumber.toUpperCase()].rating} size="xs" />
                          {notes[team.teamNumber.toUpperCase()].rating == null && <span className="text-xs text-amber-700">Noted</span>}
                        </span>
                      )}
                    </div>
                  </td>
                  {showStrength && (
                    <td className="px-3 py-3 sm:px-6 sm:py-4 whitespace-nowrap">
                      {team.strength == null ? (
                        <span className="text-gray-400" title="No processed match results this season yet">—</span>
                      ) : (
                        <div
                          className="flex items-center space-x-2"
                          title={`CCWM ${team.ccwm ?? '—'} · Win rate ${team.winRate ?? '—'} · ${events} event${events === 1 ? '' : 's'} this season`}
                        >
                          <span className="text-lg font-bold text-indigo-600">{team.strength}</span>
                          {/* Tier badge from sm up: on a phone the score must fit next to the team */}
                          {team.tier && <TierChip tier={team.tier} className="hidden sm:inline-flex" />}
                          {events > 0 && events <= 2 && (
                            <span className="text-xs font-semibold text-amber-600" title={`Based on only ${events} event(s), score may be unreliable.`}>
                              ?
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                  )}
                  <td className="px-3 py-3 sm:px-6 sm:py-4 whitespace-nowrap">
                    {(() => {
                      let gradeClass = 'bg-gray-100 text-gray-600';
                      let gradeLabel = 'N/A';
                      if (team.grade === 'High School') {
                        gradeClass = 'bg-green-100 text-green-700 border-green-300';
                        gradeLabel = 'HS';
                      } else if (team.grade === 'Middle School') {
                        gradeClass = 'bg-purple-100 text-purple-700 border-purple-300';
                        gradeLabel = 'MS';
                      } else if (team.grade === 'Elementary School') {
                        gradeClass = 'bg-blue-100 text-blue-700 border-blue-300';
                        gradeLabel = 'ES';
                      }
                      return (
                        <Badge variant="secondary" className={gradeClass}>
                          {gradeLabel}
                        </Badge>
                      );
                    })()}
                  </td>
                  <td className="px-3 py-3 sm:px-6 sm:py-4 whitespace-nowrap">
                    {team.worldRank == null ? dash : (
                      <Badge
                        variant="outline"
                        className={team.worldRank <= 10 ? 'bg-yellow-50 text-yellow-700 border-yellow-300' : ''}
                      >
                        #{team.worldRank}
                      </Badge>
                    )}
                  </td>
                  <td className="px-3 py-3 sm:px-6 sm:py-4 whitespace-nowrap">
                    {team.combinedScore == null ? dash : (
                      <span className={`text-lg font-bold ${showStrength ? 'text-gray-700' : 'text-blue-600'}`}>{team.combinedScore}</span>
                    )}
                  </td>
                  <td className="px-3 py-3 sm:px-6 sm:py-4 whitespace-nowrap">
                    {team.highestAutonomousSkills == null ? dash : (
                      <div className="flex flex-col items-start">
                        <span className="font-medium">{team.highestAutonomousSkills}</span>
                        <span className="text-xs text-gray-500">avg: {team.autonomousSkills}</span>
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3 sm:px-6 sm:py-4 whitespace-nowrap">
                    {team.highestDriverSkills == null ? dash : (
                      <div className="flex flex-col items-start">
                        <span className="font-medium">{team.highestDriverSkills}</span>
                        <span className="text-xs text-gray-500">avg: {team.driverSkills}</span>
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3 sm:px-6 sm:py-4">
                    <span className="text-sm text-gray-700">{team.organization}</span>
                  </td>
                  <td className="px-3 py-3 sm:px-6 sm:py-4">
                    <span className="text-sm text-gray-600">{team.region}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {rankings.length === 0 && (
          <div className="p-12 text-center text-gray-500">
            <Trophy className="w-16 h-16 mx-auto mb-4 text-gray-300" />
            {showStrength ? (
              <p className="text-lg">No teams registered for this event yet</p>
            ) : (
              <>
                <p className="text-lg">No ranking data available for teams in this event</p>
                <p className="text-sm mt-2">Teams may not have participated in skills challenges yet</p>
              </>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
