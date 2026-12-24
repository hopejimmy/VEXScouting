// Results of the home page's team search (GET /api/search). The server sends
// at most the 100 closest matches of each grade, and how many matched in all.

import type { Team } from '@/types/skills';

export interface TeamsResponse {
  teams: Team[];
  total: number;
  /** Matching teams by grade, sent or not; without a world rank: 'other'. */
  counts?: Record<string, number>;
}

/** How many teams matched: in all, and of one grade (or 'other'). */
export function matchCounts(data: TeamsResponse | undefined) {
  const total = data?.total ?? 0;
  const sent = data?.teams ?? [];
  return {
    total,
    partial: sent.length < total,
    grade: (key: string): number => data?.counts
      ? data.counts[key] ?? 0
      // A server from before the cap sends every team and no counts
      : sent.filter(t => (t.rank != null && t.grade ? t.grade : 'other') === key).length,
  };
}
