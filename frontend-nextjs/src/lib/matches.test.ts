// Unit tests for the Matches list helpers: `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  localDateKey, isDateKey, addDays, weekend, rangeDates, parseMatchesParams, matchesUrl, parseArea,
  myTeamNumbers, myTeamsAt, searchQuery, myTeamsQuery, eventStatus, nextSession, formatDates,
  formatDistance, formatPlace, isLeague, roundPosition, searchable, normalizeState, rangeFor, parseRadius, widerRadius,
  type MatchesState,
} from './matches.ts';

const base: MatchesState = { range: 'today', date: null, q: '', program: 'all', mine: false };
const opts = { today: '2026-12-15', area: null, near: null, teams: [] as string[] };

test('local dates and date keys', () => {
  assert.equal(localDateKey(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
  assert.ok(isDateKey('2026-02-28'));
  assert.ok(!isDateKey('2026-02-30'));
  assert.ok(!isDateKey('2026-2-3'));
  assert.ok(!isDateKey(null));
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('this weekend: the coming one on weekdays, the current one on Saturday and Sunday', () => {
  assert.deepEqual(weekend('2026-12-15'), { from: '2026-12-19', to: '2026-12-20' });   // Tuesday
  assert.deepEqual(weekend('2026-12-19'), { from: '2026-12-19', to: '2026-12-20' });   // Saturday
  assert.deepEqual(weekend('2026-12-20'), { from: '2026-12-19', to: '2026-12-20' });   // Sunday
  assert.deepEqual(weekend('2026-12-21'), { from: '2026-12-26', to: '2026-12-27' });   // Monday
});

test('ranges', () => {
  const t = '2026-12-15';
  assert.deepEqual(rangeDates('today', t, null), { from: t, to: t });
  assert.deepEqual(rangeDates('next14', t, null), { from: t, to: '2026-12-28' });
  assert.deepEqual(rangeDates('last14', t, null), { from: '2026-12-02', to: t });
  assert.deepEqual(rangeDates('date', t, '2027-01-23'), { from: '2027-01-23', to: '2027-01-23' });
  assert.deepEqual(rangeDates('date', t, 'nope'), { from: t, to: t });
  assert.equal(rangeDates('any', t, null), null);
});

test('URL state: defaults left out, and read back the same', () => {
  const sp = (s: string) => new URLSearchParams(s);
  assert.deepEqual(parseMatchesParams(sp('')), base);
  assert.equal(matchesUrl(base), '/matches');
  // text search: any date unless a range is picked
  const q = parseMatchesParams(sp('q=worlds'));
  assert.equal(q.range, 'any');
  assert.equal(matchesUrl(q), '/matches?q=worlds');
  assert.equal(parseMatchesParams(sp('q=worlds&range=today')).range, 'today');
  assert.equal(matchesUrl({ ...q, range: 'today' }), '/matches?range=today&q=worlds');
  // a picked date
  const d = { ...base, range: 'date' as const, date: '2027-01-23' };
  assert.equal(matchesUrl(d), '/matches?range=date&date=2027-01-23');
  assert.deepEqual(parseMatchesParams(sp('range=date&date=2027-01-23')), d);
  assert.equal(parseMatchesParams(sp('range=date&date=bad')).range, 'today');
  // 'any' needs text or my teams
  assert.equal(parseMatchesParams(sp('range=any')).range, 'today');
  assert.equal(parseMatchesParams(sp('mine=1')).range, 'any');
  // program default (from the followed team) is left out of the URL
  assert.equal(parseMatchesParams(sp(''), 'VEXIQ').program, 'VEXIQ');
  assert.equal(parseMatchesParams(sp('program=all'), 'VEXIQ').program, 'all');
  assert.equal(matchesUrl({ ...base, program: 'all' }, 'VEXIQ'), '/matches?program=all');
  assert.equal(matchesUrl({ ...base, program: 'VEXIQ' }, 'VEXIQ'), '/matches');
  assert.equal(parseMatchesParams(sp('program=junk')).program, 'all');
});

test('search text: the API\'s rules, and a link\'s bad q is ignored', () => {
  assert.ok(searchable('worlds'));
  assert.ok(searchable('  RE-V5RC-26 '));
  assert.ok(!searchable('a'));
  assert.ok(!searchable('-- --'));
  assert.ok(!searchable('a b'));
  assert.ok(!searchable('one two three four five six seven'));
  assert.ok(searchable('one two three four five six'));
  assert.ok(!searchable('x'.repeat(61)));
  assert.ok(searchable('x'.repeat(60)));
  const sp = (s: string) => new URLSearchParams(s);
  assert.deepEqual(parseMatchesParams(sp('q=a')), base);
  assert.deepEqual(parseMatchesParams(sp('q=one+two+three+four+five+six+seven')), base);
  assert.equal(parseMatchesParams(sp('q=%20toronto%20%20cup%20')).q, 'toronto cup');
});

test('only my teams without teams on this device falls back; the range follows text and my teams', () => {
  const s = parseMatchesParams(new URLSearchParams('mine=1'));
  assert.deepEqual(normalizeState(s, false), base);
  assert.deepEqual(normalizeState(s, true), s);
  assert.deepEqual(normalizeState({ ...s, range: 'weekend' }, false), { ...base, range: 'weekend' });
  // starting a search or my teams from Today: any date; ending both from Any date: Today
  assert.equal(rangeFor(base, { q: 'cup', mine: false }), 'any');
  assert.equal(rangeFor(base, { q: '', mine: true }), 'any');
  assert.equal(rangeFor({ ...base, range: 'weekend' }, { q: 'cup', mine: false }), 'weekend');
  assert.equal(rangeFor({ ...base, range: 'any', q: 'cup' }, { q: 'cups', mine: false }), 'any');
  assert.equal(rangeFor({ ...base, range: 'any', q: 'cup' }, { q: '', mine: false }), 'today');
  assert.equal(rangeFor({ ...base, range: 'any', q: 'cup', mine: true }, { q: '', mine: true }), 'any', 'still narrowed by my teams');
  assert.equal(rangeFor({ ...base, range: 'today', q: 'cup' }, { q: '', mine: false }), 'today');
});

test('remembered area survives junk', () => {
  assert.equal(parseArea(null), null);
  assert.equal(parseArea('{'), null);
  assert.equal(parseArea('{"area":"EU"}'), null);
  assert.deepEqual(parseArea('{"area":"all"}'), { area: 'all', country: null, region: null });
  assert.deepEqual(parseArea('{"area":"all","country":"Canada","region":"Ontario"}'), { area: 'all', country: 'Canada', region: 'Ontario' });
  assert.deepEqual(parseArea('{"area":"NA","region":"Texas"}'), { area: 'NA', country: null, region: 'Texas' });
  assert.deepEqual(parseArea('{"area":"all","region":"Texas"}'), { area: 'all', country: null, region: null }, 'a state needs a country or North America');
});

test('my teams: unique, upper-cased, capped; chips only for the event\'s program', () => {
  assert.deepEqual(myTeamNumbers([{ number: '1234a', program: 'VRC' }, { number: '1234A', program: 'VEXIQ' }, { number: ' 4010G ', program: 'VEXIQ' }]), ['1234A', '4010G']);
  assert.equal(myTeamNumbers(Array.from({ length: 150 }, (_, i) => ({ number: `${i}A`, program: 'VRC' }))).length, 100);
  const mine = [{ number: '1234A', program: 'VRC' }, { number: '4010G', program: 'VEXIQ' }];
  assert.deepEqual(myTeamsAt({ matchType: 'VRC', myTeams: ['1234A', '4010G'] }, mine), ['1234A']);
  assert.deepEqual(myTeamsAt({ matchType: 'VEXIQ', myTeams: null }, mine), []);
});

test('search query: dates, text, teams, program, area, position', () => {
  const q = (s: Partial<MatchesState>, o = {}) => Object.fromEntries(searchQuery({ ...base, ...s }, { ...opts, ...o }));
  assert.deepEqual(q({}), { date: '2026-12-15', area: 'NA', today: '2026-12-15' });
  assert.deepEqual(q({ range: 'weekend', program: 'VRC' }),
    { from: '2026-12-19', to: '2026-12-20', program: 'VRC', area: 'NA', today: '2026-12-15' });
  assert.deepEqual(q({ range: 'any', q: '  world   champ ' }), { q: 'world champ', area: 'NA', today: '2026-12-15' });
  // teams always sent (for chips); mine only with teams
  assert.deepEqual(q({ mine: true, range: 'any' }, { teams: ['1234A'] }),
    { teams: '1234A', mine: '1', area: 'NA', today: '2026-12-15' });
  // near me: everywhere unless an area was chosen; position as 2 decimals
  assert.deepEqual(q({}, { near: roundPosition(43.65321, -79.38318) }),
    { date: '2026-12-15', area: 'all', near: '43.65,-79.38', today: '2026-12-15' });
  assert.deepEqual(q({}, { near: { lat: 43.65, lon: -79.38 }, area: { area: 'NA', country: null, region: 'Ontario' } }),
    { date: '2026-12-15', area: 'NA', region: 'Ontario', near: '43.65,-79.38', today: '2026-12-15' });
  // the radius narrows dated lists only; a name or my-teams search still finds the event anywhere
  const near = { near: { lat: 43.65, lon: -79.38 }, radius: 250 };
  assert.deepEqual(q({}, near), { date: '2026-12-15', area: 'all', near: '43.65,-79.38', within: '250', today: '2026-12-15' });
  assert.equal(q({ range: 'next14' }, near).within, '250');
  assert.equal(q({ range: 'any', q: 'world champ' }, near).within, undefined);
  assert.equal(q({ range: 'any', mine: true }, { ...near, teams: ['1234A'] }).within, undefined);
  // ... also with a date range: text or my teams look everywhere (still nearest first)
  assert.equal(q({ range: 'next14', q: 'signature' }, near).within, undefined);
  assert.equal(q({ range: 'weekend', mine: true }, { ...near, teams: ['1234A'] }).within, undefined);
  assert.equal(q({}, { radius: 250 }).within, undefined);   // no position, no radius
  assert.deepEqual(q({}, { area: { area: 'all', country: 'Canada', region: null }, offset: 25, facets: true }),
    { date: '2026-12-15', country: 'Canada', today: '2026-12-15', offset: '25', facets: '1' });
  // never a search the API rejects: mine without teams, or bad text, falls back to today
  assert.deepEqual(q({ mine: true, range: 'any' }), { date: '2026-12-15', area: 'NA', today: '2026-12-15' });
  assert.deepEqual(q({ range: 'any', q: 'a' }), { date: '2026-12-15', area: 'NA', today: '2026-12-15' });
  assert.deepEqual(Object.fromEntries(myTeamsQuery('2026-12-15', ['1234A', '4010G'])),
    { from: '2026-12-15', to: '2026-12-28', teams: '1234A,4010G', mine: '1', area: 'all', limit: '50', today: '2026-12-15' });
});

test('radius: a remembered choice or 250 km; wider steps up to 1000 km', () => {
  assert.equal(parseRadius('500'), 500);
  assert.equal(parseRadius(null), 250);
  assert.equal(parseRadius('42'), 250);
  assert.equal(parseRadius('junk'), 250);
  assert.equal(widerRadius(100), 250);
  assert.equal(widerRadius(250), 500);
  assert.equal(widerRadius(1000), null);
});

test('status: leagues run only on their session days', () => {
  const t = '2026-12-15';
  assert.equal(eventStatus({ startDate: t, endDate: t }, t), 'today');
  assert.equal(eventStatus({ startDate: '2026-12-14', endDate: '2026-12-16' }, t), 'today');
  assert.equal(eventStatus({ startDate: '2026-12-16', endDate: '2026-12-16' }, t), 'upcoming');
  assert.equal(eventStatus({ startDate: '2026-12-01', endDate: '2026-12-14' }, t), 'past');
  const league = { startDate: '2026-11-05', endDate: '2027-02-26', sessions: ['2026-11-05', '2026-12-15', '2027-01-10'] };
  assert.equal(eventStatus(league, t), 'today');
  assert.equal(eventStatus(league, '2026-12-20'), 'between');
  assert.equal(nextSession(league.sessions, '2026-12-20'), '2027-01-10');
  assert.equal(nextSession(league.sessions, '2027-03-01'), null);
});

test('formatting dates, distance, place; the league badge', () => {
  const t = '2026-12-15';
  assert.equal(formatDates('2026-12-13', '2026-12-13', t), 'Sun, Dec 13');
  assert.equal(formatDates('2026-12-12', '2026-12-13', t), 'Dec 12–13');
  assert.equal(formatDates('2026-11-29', '2026-12-01', t), 'Nov 29 – Dec 1');
  assert.equal(formatDates('2026-11-05', '2027-02-26', t), 'Nov 5, 2026 – Feb 26, 2027');
  assert.equal(formatDates('2027-01-23', '2027-01-23', t), 'Sat, Jan 23, 2027');
  assert.equal(formatDistance(0.4), 'under 1 km');
  assert.equal(formatDistance(8.44), '8.4 km');
  assert.equal(formatDistance(1250.2), '1,250 km');
  assert.equal(formatPlace({ city: 'Toronto', region: 'Ontario', country: 'Canada' }), 'Toronto, Ontario');
  assert.equal(formatPlace({ city: 'Shanghai', region: 'Shanghai', country: 'China' }), 'Shanghai, China');
  assert.equal(formatPlace({ city: null, region: 'Texas', country: 'United States' }), 'Texas');
  assert.ok(isLeague({ name: 'Winter Cup', sessions: ['2026-12-01', '2026-12-08'] }));
  assert.ok(isLeague({ name: 'Dallas League', long: true }));
  assert.ok(!isLeague({ name: 'Dallas League Finals', long: false }));
  assert.ok(!isLeague({ name: 'Week of Robots', long: true }));
});
