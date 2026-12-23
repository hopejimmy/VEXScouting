// Unit tests for the world rankings helpers: `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeQuery, hasOwnPositions, pageCount, parseRankingsState, rankingsApiQuery } from './rankings.ts';

const parse = (query: string, matchType = 'VRC') => parseRankingsState(new URLSearchParams(query), matchType);

test('URL state: defaults, and unknown values fall back to them', () => {
  const defaults = { grade: 'High School', country: null, region: null, q: '', sort: 'overall', page: 1 };
  assert.deepEqual(parse(''), defaults);
  assert.deepEqual(parse('grade=ES&sort=nope&page=-2&country='), defaults);   // VRC has no Elementary list
  assert.equal(parse('page=1.5').page, 1);
  assert.equal(parse('', 'VEXIQ').grade, 'Middle School');
  assert.equal(parse('grade=ES', 'VEXIQ').grade, 'Elementary School');
});

test('URL state: a region needs its country', () => {
  assert.equal(parse('region=Ontario').region, null);
  assert.equal(parse('country=Canada&region=Ontario').region, 'Ontario');
});

test('changing a filter goes back to page 1; changing the page keeps the filters', () => {
  assert.equal(changeQuery('matchType=VRC&page=4', { country: 'Canada' }), 'matchType=VRC&country=Canada');
  assert.equal(changeQuery('country=Canada&region=Ontario&page=4', { country: null, region: null }), '');
  assert.equal(changeQuery('country=Canada', { page: '2' }), 'country=Canada&page=2');
});

test('API query', () => {
  assert.equal(rankingsApiQuery(parse(''), 'VRC'), 'matchType=VRC&grade=HS&page=1&pageSize=50');
  assert.equal(
    rankingsApiQuery(parse('country=Canada&region=British Columbia (BC)&q=12&sort=driver&page=2'), 'VRC', 204),
    'matchType=VRC&grade=HS&season=204&country=Canada&region=British+Columbia+%28BC%29&q=12&sort=driver&page=2&pageSize=50');
});

test('pages and positions', () => {
  assert.deepEqual([0, 50, 51].map(n => pageCount(n)), [1, 1, 2]);
  assert.equal(hasOwnPositions(parse('q=12')), false);
  assert.equal(hasOwnPositions(parse('country=Canada')), true);
  assert.equal(hasOwnPositions(parse('sort=driver')), true);
});
