// Tests for the event rankings order (services/eventRankings.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEventRankings } from './eventRankings.js';

const team = (number, grade = 'High School') => ({ number, team_name: `Team ${number}`, organization: `Org ${number}`, grade });
const skills = (teamnumber, score, rank) => ({
  teamnumber, teamname: `Skills ${teamnumber}`, score, rank, autonomousskills: 1, driverskills: 2,
  highestautonomousskills: 3, highestdriverskills: 4, organization: `SOrg ${teamnumber}`, eventregion: 'Ontario',
  countryregion: 'Canada', matchtype: 'VRC',
});
const perf = (teamNumber, strength, n = 4) => ({ teamNumber, strength, tier: 'Mid', n, ccwm: '1.00', winRate: '50.0%' });

// 1A: strong, weak skills. 2B: weaker, best skills. 3C: skills only.
// 4D: strength only. 5E: neither. 6F: neither. 7G: same strength as 1A, worse skills.
const TEAMS = ['6F', '5E', '4D', '3C', '2B', '1A', '7G'].map(n => team(n));
const SKILLS = [skills('2B', 300, 5), skills('3C', 250, 40), skills('1A', 100, 900), skills('7G', 50, 2000)];
const PERF = [perf('1A', 50), perf('2B', 40, 2), perf('4D', 30), perf('7G', 50)];

test('VRC: every registered team, by strength; ties by skills; no strength after, by skills, then number', () => {
  const r = buildEventRankings({ teams: TEAMS, skillsRows: SKILLS, perfRows: PERF });
  assert.deepEqual(r.map(x => x.teamNumber), ['1A', '7G', '2B', '4D', '3C', '5E', '6F']);
  assert.deepEqual(r.map(x => x.eventRank), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(r.map(x => x.skillsRank), [3, 4, 1, null, 2, null, null]);
});

test('VRC: fields of teams with and without each score', () => {
  const r = Object.fromEntries(buildEventRankings({ teams: TEAMS, skillsRows: SKILLS, perfRows: PERF }).map(x => [x.teamNumber, x]));
  // Strength only: identity from the event's team list, skills fields null
  assert.equal(r['4D'].teamName, 'Team 4D');
  assert.equal(r['4D'].organization, 'Org 4D');
  assert.equal(r['4D'].combinedScore, null);
  assert.equal(r['4D'].worldRank, null);
  assert.equal(r['4D'].strength, 30);
  assert.equal(r['4D'].strengthEvents, 4);
  // Skills only
  assert.equal(r['3C'].strength, null);
  assert.equal(r['3C'].tier, null);
  assert.equal(r['3C'].strengthEvents, 0);
  assert.equal(r['3C'].combinedScore, 250);
  assert.equal(r['3C'].teamName, 'Skills 3C');
  // Thin data passes its event count through
  assert.equal(r['2B'].strengthEvents, 2);
  assert.equal(r['2B'].grade, 'High School');
});

test('team numbers match whatever their case', () => {
  const r = buildEventRankings({ teams: [team('12a')], skillsRows: [skills('12A', 10, 1)], perfRows: [perf('12A', 20)] });
  assert.equal(r[0].strength, 20);
  assert.equal(r[0].combinedScore, 10);
});

test('VRC with no strength at all: ordered by skills, then number', () => {
  const r = buildEventRankings({ teams: TEAMS, skillsRows: SKILLS, perfRows: [] });
  assert.deepEqual(r.map(x => x.teamNumber), ['2B', '3C', '1A', '7G', '4D', '5E', '6F']);
});

test('skills-only programs (VEX IQ): teams with skills scores, in skills order, as before', () => {
  const r = buildEventRankings({ teams: TEAMS, skillsRows: SKILLS, perfRows: null });
  assert.deepEqual(r.map(x => [x.eventRank, x.teamNumber, x.skillsRank]), [[1, '2B', 1], [2, '3C', 2], [3, '1A', 3], [4, '7G', 4]]);
  assert.equal(r[0].strength, undefined);
  assert.equal(r[0].grade, 'High School');
});

test('team numbers sort numerically among teams with no score', () => {
  const r = buildEventRankings({ teams: [team('10A'), team('9A'), team('100B')], skillsRows: [], perfRows: [] });
  assert.deepEqual(r.map(x => x.teamNumber), ['9A', '10A', '100B']);
});

test('skills-only with allTeams: teams without skills follow, by team number', () => {
  const teams = [{ number: '10B' }, { number: '2A' }, { number: '9C' }, { number: '1A' }];
  const skillsRows = [{ teamnumber: '9C', score: 50 }, { teamnumber: '1A', score: 40 }];
  const all = buildEventRankings({ teams, skillsRows, allTeams: true });
  assert.deepEqual(all.map(r => [r.eventRank, r.teamNumber, r.skillsRank]),
    [[1, '9C', 1], [2, '1A', 2], [3, '2A', null], [4, '10B', null]]);
  // without allTeams: unchanged, skills teams only
  assert.deepEqual(buildEventRankings({ teams, skillsRows }).map(r => r.teamNumber), ['9C', '1A']);
});
