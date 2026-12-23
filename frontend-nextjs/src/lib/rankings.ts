// World rankings (/rankings): the URL state, the GET /api/rankings query and
// paging. Pure, so it is unit-tested. World ranks are per grade, so a list is
// always one grade of one program.
import { GRADE_INFO, gradesFor, type Grade } from './grades.ts';

export type RankingSort = 'overall' | 'driver' | 'autonomous';

export const RANKING_SORTS: { id: RankingSort; label: string }[] = [
  { id: 'overall', label: 'Overall' },
  { id: 'driver', label: 'Driver' },
  { id: 'autonomous', label: 'Autonomous' },
];

export const PAGE_SIZE = 50;

/** What the list shows, kept in the URL next to the program and season. */
export interface RankingsState {
  grade: Grade;
  country: string | null;
  region: string | null;   // only with a country
  q: string;
  sort: RankingSort;
  page: number;
}

type Params = { get(name: string): string | null };

/** State from the URL. Anything unknown falls back to its default. */
export function parseRankingsState(params: Params, matchType: string): RankingsState {
  const grades = gradesFor(matchType);
  const country = params.get('country')?.trim() || null;
  const page = Number(params.get('page'));
  return {
    grade: grades.find(g => GRADE_INFO[g].short === params.get('grade')) ?? grades[0],
    country,
    region: country ? params.get('region')?.trim() || null : null,
    q: params.get('q')?.trim() ?? '',
    sort: RANKING_SORTS.find(s => s.id === params.get('sort'))?.id ?? 'overall',
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/**
 * The URL query after some parameters change (null or '' removes one). Any
 * change other than the page itself goes back to page 1.
 */
export function changeQuery(current: string, changes: Record<string, string | null>): string {
  const params = new URLSearchParams(current);
  if (!('page' in changes)) params.delete('page');
  for (const [key, value] of Object.entries(changes)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params.toString();
}

/** Query string for GET /api/rankings. Without a season the API uses the current one. */
export function rankingsApiQuery(state: RankingsState, matchType: string, seasonId?: number): string {
  const params = new URLSearchParams({ matchType, grade: GRADE_INFO[state.grade].short });
  if (seasonId != null) params.set('season', String(seasonId));
  if (state.country) params.set('country', state.country);
  if (state.region) params.set('region', state.region);
  if (state.q) params.set('q', state.q);
  if (state.sort !== 'overall') params.set('sort', state.sort);
  params.set('page', String(state.page));
  params.set('pageSize', String(PAGE_SIZE));
  return params.toString();
}

export function pageCount(total: number, pageSize = PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/** Whether a team's place in the list can differ from its world rank. */
export function hasOwnPositions(state: Pick<RankingsState, 'country' | 'sort'>): boolean {
  return state.country != null || state.sort !== 'overall';
}
