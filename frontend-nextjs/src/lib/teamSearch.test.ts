import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCounts, type TeamsResponse } from './teamSearch.ts';
import type { Team } from '../types/skills.ts';

const team = (teamNumber: string, grade: string | null, rank: number | null) => ({ teamNumber, grade, rank }) as Team;

test('matchCounts: the server\'s counts, not the number of teams it sent', () => {
  const data: TeamsResponse = {
    teams: [team('1A', 'High School', 1), team('1B', null, null)],
    total: 4120, counts: { 'High School': 3000, other: 1120 },
  };
  const counts = matchCounts(data);
  assert.equal(counts.total, 4120);
  assert.equal(counts.partial, true);
  assert.equal(counts.grade('High School'), 3000);
  assert.equal(counts.grade('other'), 1120);
  assert.equal(counts.grade('Middle School'), 0);
});

test('matchCounts: a full answer without counts (older server) is counted here', () => {
  const counts = matchCounts({
    teams: [team('1A', 'High School', 1), team('1B', 'Middle School', 1), team('1C', 'Middle School', null)], total: 3,
  });
  assert.equal(counts.partial, false);
  assert.deepEqual(['High School', 'Middle School', 'other'].map(counts.grade), [1, 1, 1]);
  assert.equal(matchCounts(undefined).total, 0);
});
