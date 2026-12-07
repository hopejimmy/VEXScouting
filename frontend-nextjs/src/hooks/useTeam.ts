import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { Team } from '@/types/skills';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

/**
 * A team with its skills stats from one season (default: the program's current
 * season). Switching season keeps showing the previous data until the new
 * season's data arrives.
 */
export function useTeam(teamNumber: string, matchType?: string, seasonId?: string) {
  return useQuery<Team>({
    queryKey: ['team', teamNumber, matchType, seasonId],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (matchType) params.set('matchType', matchType);
      if (seasonId) params.set('season', seasonId);
      const query = params.toString();
      const response = await fetch(`${API_BASE_URL}/api/teams/${encodeURIComponent(teamNumber)}${query ? `?${query}` : ''}`);
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to fetch team details');
      }
      return response.json();
    },
    enabled: !!teamNumber,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60 * 1000,      // Data considered fresh for 5 minutes
    gcTime: 30 * 60 * 1000,        // Keep in cache for 30 minutes
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  });
}
