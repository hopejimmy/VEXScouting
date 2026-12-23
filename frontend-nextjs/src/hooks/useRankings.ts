import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { Team } from '@/types/skills';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

/** A ranked team; `position` is its place in the filtered, sorted list (ties share one). */
export type RankedTeam = Team & { position: number };

export interface RankingPlace { name: string; teams: number }

export interface RankingsResponse {
  matchType: string;
  seasonId: number;
  grade: string;
  page: number;
  pageSize: number;
  total: number;          // teams matching the filters and search
  totalInGrade: number;   // teams in the whole world ranking
  teams: RankedTeam[];
  countries: (RankingPlace & { regions: RankingPlace[] })[];
  lastUpdated: string | null;
}

/** One page of the world rankings (see rankingsApiQuery). Keeps the last page on screen while the next loads. */
export function useRankings(query: string, enabled: boolean) {
  return useQuery<RankingsResponse>({
    queryKey: ['rankings', query],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${API_BASE_URL}/api/rankings?${query}`, { signal });
      if (!response.ok) throw new Error('Failed to fetch rankings');
      return response.json();
    },
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}
