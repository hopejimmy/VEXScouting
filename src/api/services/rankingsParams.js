// src/api/services/rankingsParams.js
//
// Reads and checks the query of GET /api/rankings. World ranks are per grade,
// so a rankings list is always one grade of one program.
import { RANKING_SORT_KEYS } from './skillsQueries.js';

/** Grades with a world ranking in each program, by their short name in the URL. The first is the default. */
export const RANKING_GRADES = {
  VRC: { HS: 'High School', MS: 'Middle School' },
  VEXIQ: { MS: 'Middle School', ES: 'Elementary School' },
};

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;
const MAX_PAGE = 10000;
const MAX_TEXT = 100;

/** A request the caller has to fix (400). */
export class RankingsParamError extends Error {}

function text(query, name) {
  const value = query[name];
  if (value === undefined) return '';
  if (typeof value !== 'string') throw new RankingsParamError(`${name} must be given once`);
  if (value.length > MAX_TEXT || /\u0000/.test(value)) throw new RankingsParamError(`${name} is not valid`);
  return value.trim();
}

function oneOf(value, allowed, name) {
  if (!allowed.includes(value)) throw new RankingsParamError(`${name} must be one of ${allowed.join(', ')}`);
  return value;
}

function number(query, name, fallback, max) {
  const value = text(query, name);
  if (!value) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1 || n > max) throw new RankingsParamError(`${name} must be a whole number from 1 to ${max}`);
  return n;
}

/** Throws RankingsParamError when the query is not valid. `season` is undefined for the current one. */
export function parseRankingsQuery(query) {
  const matchType = oneOf(text(query, 'matchType') || 'VRC', Object.keys(RANKING_GRADES), 'matchType');
  const grades = RANKING_GRADES[matchType];
  const gradeKey = oneOf(text(query, 'grade') || Object.keys(grades)[0], Object.keys(grades), 'grade');
  return {
    matchType,
    grade: grades[gradeKey],
    season: number(query, 'season', undefined, 100000),
    country: text(query, 'country') || null,
    region: text(query, 'region') || null,
    q: text(query, 'q'),
    sort: oneOf(text(query, 'sort') || 'overall', RANKING_SORT_KEYS, 'sort'),
    page: number(query, 'page', 1, MAX_PAGE),
    pageSize: number(query, 'pageSize', DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
  };
}
