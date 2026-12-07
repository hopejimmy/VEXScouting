import { useQuery } from '@tanstack/react-query';
import { formatSeasonName } from '@/lib/seasons';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

/** A season of a program that has skills standings (the current season is always listed). */
export interface SkillsSeason {
  seasonId: number;
  name: string | null;
  teams: number;
  lastUpdated: string | null;
  isCurrent: boolean;
}

/** Seasons with skills data for a program, newest first. */
export function useSkillsSeasons(matchType?: string) {
  return useQuery<SkillsSeason[]>({
    queryKey: ['skills-seasons', matchType],
    queryFn: async () => {
      const response = await fetch(`${API_BASE_URL}/api/skills/seasons?matchType=${encodeURIComponent(matchType!)}`);
      if (!response.ok) throw new Error('Failed to fetch skills seasons');
      return response.json();
    },
    enabled: !!matchType,
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/** Display label of a season, e.g. "2025-26 Mix & Match". */
export function skillsSeasonLabel(seasons: SkillsSeason[] | undefined, seasonId: number | string | null | undefined): string {
  if (seasonId == null || seasonId === '') return '';
  const season = seasons?.find(s => s.seasonId === Number(seasonId));
  return formatSeasonName(season?.name, seasonId);
}
