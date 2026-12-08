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

// A current season with fewer teams than this share of the previous season's
// has just started: most teams have no skills score in it yet.
const NEW_SEASON_SHARE = 0.2;

/**
 * When `seasonId` is the current season and it has just started (few teams
 * with skills scores compared with the season before), the current and
 * previous seasons, so the page can offer the previous one. Otherwise null.
 */
export function newSeasonFallback(
  seasons: SkillsSeason[] | undefined,
  seasonId: number | undefined
): { current: SkillsSeason; previous: SkillsSeason } | null {
  const current = seasons?.find(s => s.isCurrent);
  if (!seasons || !current || current.seasonId !== seasonId) return null;
  const previous = seasons
    .filter(s => s.seasonId < current.seasonId && s.teams > 0)
    .sort((a, b) => b.seasonId - a.seasonId)[0];
  if (!previous || current.teams >= previous.teams * NEW_SEASON_SHARE) return null;
  return { current, previous };
}
