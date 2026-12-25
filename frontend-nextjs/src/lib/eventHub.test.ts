// Unit tests for the event hub's URL state and follow rules: `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_DIVISIONS, legacyHubHref, safeReturnUrl, parseHubParams, hubHref, defaultTab, hubTabs, localDate, hubFollowed, myTeamsHere, searchTeams, rankingToTeam,
} from './eventHub.ts';
import type { EventRanking } from '@/types/skills';

const A = { number: '1234A', name: 'Alpha' };
const B = { number: '1234B', name: 'Beta' };
const C = { number: '99C', name: 'Gamma' };

test('safeReturnUrl: a path of this site only', () => {
  assert.equal(safeReturnUrl('/matches?q=cup&program=all'), '/matches?q=cup&program=all');
  assert.equal(safeReturnUrl('/'), '/');
  for (const bad of [null, '', 'matches', '//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:alert(1)',
    '/ok\nSet-Cookie', '/a\\b', '/' + 'x'.repeat(600)]) {
    assert.equal(safeReturnUrl(bad), null, String(bad));
  }
});

test('parseHubParams: known tabs, valid team numbers and division IDs, a safe way back', () => {
  assert.deepEqual(parseHubParams(new URLSearchParams('tab=scouting&team=1234a&division=2&returnUrl=/matches?q=x')),
    { tab: 'scouting', team: '1234A', division: 2, returnUrl: '/matches?q=x' });
  assert.deepEqual(parseHubParams(new URLSearchParams('tab=bracket&team=12-34&division=abc&returnUrl=//x.com')),
    { tab: null, team: null, division: null, returnUrl: null });
  assert.equal(parseHubParams(new URLSearchParams('tab=live')).tab, 'live');
  assert.deepEqual(parseHubParams(new URLSearchParams('')), { tab: null, team: null, division: null, returnUrl: null });
  assert.equal(parseHubParams(new URLSearchParams('division=0')).division, ALL_DIVISIONS, 'all divisions');
  assert.equal(hubHref(5, { division: ALL_DIVISIONS }), '/matches/5?division=0');
});

test('hubHref: only what is given, round trip through parseHubParams', () => {
  assert.equal(hubHref(64533), '/matches/64533');
  const href = hubHref('64533', { tab: 'team', team: '1831p', division: 1, returnUrl: '/matches?q=nsw' });
  assert.equal(href, '/matches/64533?tab=team&team=1831P&division=1&returnUrl=%2Fmatches%3Fq%3Dnsw');
  assert.deepEqual(parseHubParams(new URL(href, 'http://x').searchParams),
    { tab: 'team', team: '1831P', division: 1, returnUrl: '/matches?q=nsw' });
  assert.equal(hubHref(1, { returnUrl: 'https://evil.com', tab: null }), '/matches/1', 'an unsafe way back is left out');
});

test('defaultTab: Teams before the first day, Live from then on (and after the event)', () => {
  assert.equal(defaultTab('2026-12-18', '2026-12-17', true), 'teams');
  assert.equal(defaultTab('2026-12-18', '2026-12-18', true), 'live');
  assert.equal(defaultTab('2026-12-18', '2026-12-18', false), 'live', 'with or without a team');
  assert.equal(defaultTab('2026-12-18', '2027-01-05', true), 'live', 'after the event too');
  assert.equal(defaultTab('', '2026-12-18', true), 'teams', 'unknown date: Teams');
});

test('defaultTab with Live turned off: My team from the first day when there is a team, else Teams', () => {
  assert.equal(defaultTab('2026-12-18', '2026-12-17', true, false), 'teams');
  assert.equal(defaultTab('2026-12-18', '2026-12-18', true, false), 'team');
  assert.equal(defaultTab('2026-12-18', '2027-01-05', true, false), 'team', 'after the event too');
  assert.equal(defaultTab('2026-12-18', '2026-12-18', false, false), 'teams', 'no team: Teams');
});

test('defaultTab with a team in the link: My team from the first day', () => {
  assert.equal(defaultTab('2026-12-18', '2026-12-17', true, true, true), 'teams', 'before the event: who is coming');
  assert.equal(defaultTab('2026-12-18', '2026-12-18', true, true, true), 'team');
  assert.equal(defaultTab('2026-12-18', '2027-01-05', true, false, true), 'team', 'Live off too');
});

test('hubTabs: Live first, left out when turned off', () => {
  assert.deepEqual(hubTabs(true).map(t => t.id), ['live', 'teams', 'team', 'scouting']);
  assert.deepEqual(hubTabs(false).map(t => t.id), ['teams', 'team', 'scouting']);
});

test('hubTabs: Skills and Awards once the event has them, or when a link opens them', () => {
  assert.deepEqual(hubTabs(true, { skills: true, awards: true }).map(t => t.id), ['live', 'skills', 'awards', 'teams', 'team', 'scouting']);
  assert.deepEqual(hubTabs(true, { awards: true }).map(t => t.id), ['live', 'awards', 'teams', 'team', 'scouting']);
  assert.deepEqual(hubTabs(false, { skills: true }).map(t => t.id), ['skills', 'teams', 'team', 'scouting']);
  assert.deepEqual(hubTabs(true, {}, 'skills').map(t => t.id), ['live', 'skills', 'teams', 'team', 'scouting']);
  assert.equal(parseHubParams(new URLSearchParams('tab=skills')).tab, 'skills');
  assert.equal(parseHubParams(new URLSearchParams('tab=awards')).tab, 'awards');
});

test('localDate: the date part of the event\'s own time', () => {
  assert.equal(localDate('2026-12-18T00:00:00-05:00'), '2026-12-18');
  assert.equal(localDate(null), '');
  assert.equal(localDate('soon'), '');
});

test('hubFollowed: the pick here, else my team if it attends, else my only favorite there', () => {
  const here = new Set(['1234A', '1234B', '99C']);
  assert.deepEqual(hubFollowed({ pick: B, def: A, favorites: [], attending: here }), B, 'a pick wins');
  assert.equal(hubFollowed({ pick: null, def: A, favorites: [C], attending: here }), null, '"no one" picked here stays no one');
  assert.deepEqual(hubFollowed({ pick: undefined, def: A, favorites: [C], attending: here }), A);
  assert.deepEqual(hubFollowed({ pick: undefined, def: A, favorites: [], attending: null }), A, 'teams unknown: my team');
  const notA = new Set(['1234B', '99C']);
  assert.deepEqual(hubFollowed({ pick: undefined, def: A, favorites: [{ number: '99c', name: 'Gamma' }], attending: notA }), C,
    'my team is not here: the one favorite that is');
  assert.equal(hubFollowed({ pick: undefined, def: A, favorites: [B, C], attending: notA }), null, 'two favorites here: no guess');
  assert.equal(hubFollowed({ pick: undefined, def: null, favorites: [], attending: notA }), null);
  assert.equal(hubFollowed({ pick: undefined, def: null, favorites: [C], attending: notA, guessFavorite: false }), null,
    'my pick here was unfollowed: no favorite guessed');
  assert.deepEqual(hubFollowed({ pick: undefined, def: B, favorites: [C], attending: notA, guessFavorite: false }), B, 'my team still applies');
});

test('myTeamsHere: followed first, then favorites attending by number, no duplicates', () => {
  const here = new Set(['1234A', '1234B', '99C']);
  assert.deepEqual(myTeamsHere(B, [C, { number: '1234a', name: 'Alpha' }, B, { number: '5X', name: 'Away' }], here).map(t => t.number),
    ['1234B', '99C', '1234A']);
  assert.deepEqual(myTeamsHere(A, [B], null), [], 'unknown teams: none listed');
  assert.deepEqual(myTeamsHere({ number: '7Z', name: '' }, [], here), [], 'a followed team that is not here is not listed');
});

const row = (teamNumber: string, teamName: string) => ({ teamNumber, teamName }) as EventRanking;

test('searchTeams: number prefix first, then number or name containing the text', () => {
  const teams = [row('1831P', 'Pioneers'), row('62345A', 'Penguins'), row('1940X', 'Xenon'), row('11831A', 'Other')];
  assert.deepEqual(searchTeams(teams, '').map(t => t.teamNumber), ['1831P', '1940X', '11831A', '62345A']);
  assert.deepEqual(searchTeams(teams, '1831').map(t => t.teamNumber), ['1831P', '11831A']);
  assert.deepEqual(searchTeams(teams, 'pen').map(t => t.teamNumber), ['62345A']);
  assert.deepEqual(searchTeams(teams, 'P ').map(t => t.teamNumber), ['1831P', '62345A'], 'trimmed; names count too');
  assert.equal(searchTeams(teams, '', 2).length, 2);
});

test('rankingToTeam: a favorite with the team\'s number, name and program', () => {
  const t = rankingToTeam({ ...row('1831P', 'Pioneers'), organization: 'Club', region: 'NSW', country: 'Australia', worldRank: 12,
    combinedScore: 150, grade: 'High School' } as EventRanking, 'VRC');
  assert.equal(t.teamNumber, '1831P');
  assert.equal(t.teamName, 'Pioneers');
  assert.equal(t.matchType, 'VRC');
  assert.equal(t.rank, 12);
  assert.equal(t.country, 'Australia');
});

test('legacyHubHref: old event links land on the same view in the hub', () => {
  assert.equal(legacyHubHref('rankings', '64533', {
    matchType: 'VRC', eventName: 'X', season: '204', divisionId: '2', divisionName: 'OpenAI',
    highlightTeam: '93601v', returnUrl: '/team/93601V?matchType=VRC',
  }), '/matches/64533?tab=teams&team=93601V&division=2&returnUrl=%2Fteam%2F93601V%3FmatchType%3DVRC');
  assert.equal(legacyHubHref('rankings', '64960', { matchType: 'VRC' }), '/matches/64960?tab=teams');
  assert.equal(legacyHubHref('scout', '64960', { matchType: 'VRC', season: '204', eventName: 'Y' }), '/matches/64960?tab=scouting&returnUrl=%2Fscout',
    'no way back in the old link: the scouted events list');
  assert.equal(legacyHubHref('team', '64533', { divisionId: '1', divisionName: 'Anthropic', start: 'x', matchType: 'VRC', season: '204' }, '1831p'),
    '/matches/64533?tab=team&team=1831P&division=1&returnUrl=%2Fteam%2F1831P%3FmatchType%3DVRC%26season%3D204', 'back to the team page');
  assert.equal(legacyHubHref('team', '64533', { matchType: 'X', season: 'y' }, '1831%50'), '/matches/64533?tab=team&team=1831P&returnUrl=%2Fteam%2F1831P',
    'an encoded segment is decoded; bad program and season left out of the way back');
  assert.equal(legacyHubHref('team', '64533', { returnUrl: '/compare' }, '1831P'), '/matches/64533?tab=team&team=1831P&returnUrl=%2Fcompare');
  assert.equal(legacyHubHref('team', '64533', {}, '1831 P!'), '/matches/64533?tab=team', 'a bad team number is dropped');
  assert.equal(legacyHubHref('rankings', '64533', { returnUrl: 'https://evil.com', divisionId: 'abc', highlightTeam: ['1831P', 'x'] }),
    '/matches/64533?tab=teams&team=1831P', 'unsafe way back and bad division dropped; first of repeated params');
  assert.equal(legacyHubHref('scout', '64533abc', {}), '/matches', 'a malformed event ID: the Matches list');
});

test('Live detail links pin the division and preserve the viewed team', () => {
  const link = hubHref(42, { tab: 'live', division: 3, team: '10B', match: '2-1-18' });
  const params = parseHubParams(new URL(link, 'https://example.org').searchParams);
  assert.deepEqual(params, { tab: 'live', division: 3, team: '10B', match: '2-1-18', returnUrl: null });
  assert.equal(parseHubParams(new URLSearchParams('tab=live&match=2-1-18-2')).match, '2-1-18-2', 'the same number in a league\'s second session');
  for (const query of ['tab=team&match=2-1-18', 'tab=live&match=Q18', 'tab=live&match=2-1-18x']) {
    assert.equal(parseHubParams(new URLSearchParams(query)).match, undefined);
  }
});

test('hubTabs: Live is named Results once the event is over (same id, so tab=live links still work)', () => {
  assert.deepEqual(hubTabs(true, {}, null, true).map(t => [t.id, t.label]).slice(0, 2), [['live', 'Results'], ['teams', 'Teams']]);
  assert.equal(hubTabs(true).find(t => t.id === 'live')!.label, 'Live');
  assert.deepEqual(hubTabs(false, {}, null, true).map(t => t.id), ['teams', 'team', 'scouting']);
});
