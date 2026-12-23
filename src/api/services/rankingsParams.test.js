// Unit tests for the GET /api/rankings query (services/rankingsParams.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRankingsQuery, RankingsParamError } from './rankingsParams.js';

test('defaults: first grade of the program, current season, overall, page 1', () => {
  assert.deepEqual(parseRankingsQuery({}), {
    matchType: 'VRC', grade: 'High School', season: undefined, country: null, region: null,
    q: '', sort: 'overall', page: 1, pageSize: 50,
  });
  assert.equal(parseRankingsQuery({ matchType: 'VEXIQ' }).grade, 'Middle School');
});

test('reads every parameter', () => {
  assert.deepEqual(parseRankingsQuery({
    matchType: 'VEXIQ', grade: 'ES', season: '196', country: ' Canada ', region: 'Ontario', q: ' 12A ', sort: 'driver', page: '3', pageSize: '100',
  }), {
    matchType: 'VEXIQ', grade: 'Elementary School', season: 196, country: 'Canada', region: 'Ontario',
    q: '12A', sort: 'driver', page: 3, pageSize: 100,
  });
});

test('rejects bad values', () => {
  for (const query of [
    { matchType: 'VEXU' }, { matchType: 'VRC', grade: 'ES' }, { grade: 'constructor' }, { sort: 'rank; DROP TABLE x' },
    { page: '0' }, { page: '-1' }, { page: '1.5' }, { page: '1e3' }, { pageSize: '101' }, { season: 'abc' },
    { q: ['a', 'b'] }, { country: { a: '1' } }, { q: 'x'.repeat(101) }, { q: 'a\u0000' },
  ]) {
    assert.throws(() => parseRankingsQuery(query), RankingsParamError, JSON.stringify(query));
  }
});
