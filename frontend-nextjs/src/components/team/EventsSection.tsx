import { motion } from 'framer-motion';
import Link from 'next/link';
import { Calendar, MapPin } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import type { TeamEvent } from '@/types/skills';
import { EventsSkeleton } from './EventsSkeleton';
import { EventsError } from './EventsError';
import { AwardsBadge } from './AwardsBadge';
import { useMultipleTeamAwards } from '@/hooks/useAwards';
import { hubHref } from '@/lib/eventHub';

interface EventsSectionProps {
  teamNumber: string;
  events: TeamEvent[];
  isLoading: boolean;
  error: Error | null;
  // Season selected on the team page (its dropdown drives this list)
  currentSeasonId: string | null;
  matchType?: string;
  seasonLabel?: string;
}

export function EventsSection({
  teamNumber,
  events,
  isLoading,
  error,
  currentSeasonId,
  matchType = 'VRC',
  seasonLabel,
}: EventsSectionProps) {
  // Fetch awards for all events
  // CRITICAL: Pass matchType to prevent race condition and ensure correct program filtering
  const eventIds = events.map(event => event.id);
  const { data: awardsMap, isLoading: isAwardsLoading } = useMultipleTeamAwards(
    teamNumber,
    eventIds,
    matchType,
    events[0]?.season?.id ?? currentSeasonId
  );

  // An event opens the event hub on this team (its matches once the event has
  // started; the event's teams before), with a way back to this page
  const back = `/team/${encodeURIComponent(teamNumber)}?${new URLSearchParams({ matchType, ...(currentSeasonId ? { season: currentSeasonId } : {}) })}`;
  const eventHref = (event: TeamEvent) => hubHref(event.id, { team: teamNumber, returnUrl: back });

  if (isLoading) {
    return <EventsSkeleton />;
  }

  if (error) {
    return <EventsError />;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: 0.4 }}
    >
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-2xl font-bold text-gray-900 flex items-center space-x-2">
          <Calendar className="w-6 h-6" />
          <span>Season Events</span>
          {seasonLabel && <span className="text-lg font-medium text-gray-500">· {seasonLabel}</span>}
        </h2>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {events.length === 0 ? (
          <Card>
            <CardContent className="pt-6">
              <p className="text-gray-500 text-center">No events found for this season</p>
            </CardContent>
          </Card>
        ) : (
          events.map((event) => {
            const eventAwards = awardsMap?.[event.id] || [];

            return (
              <Card
                key={event.id}
                className="relative hover:shadow-lg transition-shadow cursor-pointer hover:border-blue-300"
              >
                <CardHeader>
                  <CardTitle className="flex justify-between items-start">
                    {/* Stretched link: the whole card opens the event */}
                    <Link href={eventHref(event)}
                      className="after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-blue-500">
                      {event.name}
                    </Link>
                    <div className="flex items-center gap-2">
                      <Badge variant={event.upcoming ? "default" : "secondary"}>
                        {event.upcoming ? "Upcoming" : "Past"}
                      </Badge>
                    </div>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    <div className="flex items-center text-gray-600">
                      <Calendar className="w-4 h-4 mr-2" />
                      <span>
                        {new Date(event.start).toLocaleDateString()} - {new Date(event.end).toLocaleDateString()}
                      </span>
                    </div>
                    <div className="flex items-center text-gray-600">
                      <MapPin className="w-4 h-4 mr-2" />
                      <span>
                        {[event.location.venue, event.location.city, event.location.region]
                          .filter(Boolean)
                          .join(', ')}
                      </span>
                    </div>

                    {/* Awards Section */}
                    {!event.upcoming && (
                      <div className="space-y-2">
                        {isAwardsLoading ? (
                          <div className="flex gap-2">
                            <Skeleton className="h-6 w-16" />
                            <Skeleton className="h-6 w-20" />
                          </div>
                        ) : eventAwards.length > 0 ? (
                          <div>
                            <p className="text-sm font-medium text-gray-700 mb-1">Awards:</p>
                            <AwardsBadge awards={eventAwards} maxDisplay={3} />
                          </div>
                        ) : null}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2 mt-2">
                      {event.divisions.map((division) => (
                        <Badge key={division.id} variant="outline">{division.name}</Badge>
                      ))}
                      <Badge variant="outline">{event.level}</Badge>
                      {event.type && <Badge variant="outline">{event.type}</Badge>}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </motion.div>
  );
} 