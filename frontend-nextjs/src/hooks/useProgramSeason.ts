import { useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { DEFAULT_PROGRAM, isSkillsProgram, type SkillsProgram } from '@/lib/seasons';
import { useSkillsSeasons, skillsSeasonLabel } from '@/hooks/useSkillsSeasons';

/**
 * Program + season selection kept in the URL (?matchType=VEXIQ&season=196),
 * shared by the home, favorites and compare pages.
 *
 * Without ?matchType the program is `defaultProgram`; without ?season the
 * season is the program's current one. `ready` turns true once the season is
 * known (or the season list failed to load, in which case the API's own
 * default, the current season, applies).
 */
export function useProgramSeason(defaultProgram: SkillsProgram = DEFAULT_PROGRAM) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const urlProgram = searchParams.get('matchType');
  const matchType: SkillsProgram = isSkillsProgram(urlProgram) ? urlProgram : defaultProgram;

  const { data: seasons, isError } = useSkillsSeasons(matchType);
  const currentSeason = seasons?.find(s => s.isCurrent) ?? seasons?.[0];
  const urlSeason = Number(searchParams.get('season'));
  const seasonId: number | undefined = Number.isInteger(urlSeason) && urlSeason > 0 ? urlSeason : currentSeason?.seasonId;

  const update = useCallback((changes: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value == null) params.delete(key);
      else params.set(key, value);
    }
    router.replace(`${pathname}?${params.toString()}`);
  }, [router, pathname, searchParams]);

  const setProgram = useCallback((program: SkillsProgram) => {
    // A season belongs to one program, so switching program resets the season.
    update({ matchType: program, season: null });
  }, [update]);

  const setSeason = useCallback((id: number) => {
    update({ matchType, season: String(id) });
  }, [update, matchType]);

  return {
    matchType,
    seasonId,
    seasons,
    ready: seasonId != null || isError,
    isCurrentSeason: seasonId != null && seasonId === currentSeason?.seasonId,
    seasonLabel: skillsSeasonLabel(seasons, seasonId),
    setProgram,
    setSeason,
  };
}
