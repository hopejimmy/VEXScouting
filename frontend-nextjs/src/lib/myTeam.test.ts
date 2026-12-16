// Unit tests for the "my team" store: `npm test` (node --test, Node 23.6+ runs TypeScript directly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyStore, parseStore, followedTeam, follow, declineFavorite, hasDeclinedFavorite, favKey, MAX_EVENTS,
  type MyTeamStore,
} from './myTeam.ts';

const A = { number: '1234A', name: 'Alpha' };
const B = { number: '1234B', name: 'Beta' };
const G = { number: '4010G', name: 'Gears' };

test('one followed team per program', () => {
  let s = follow(emptyStore(), 'VRC', A);
  s = follow(s, 'VEXIQ', G);
  assert.deepEqual(followedTeam(s, 'VRC'), A);
  assert.deepEqual(followedTeam(s, 'VEXIQ'), G);
  s = follow(s, 'VRC', B);
  assert.deepEqual(followedTeam(s, 'VRC'), B);
  assert.deepEqual(followedTeam(s, 'VEXIQ'), G, 'the other program is untouched');
  s = follow(s, 'VRC', null);
  assert.equal(followedTeam(s, 'VRC'), null);
  assert.deepEqual(s.default, { VEXIQ: G });
});

test('team numbers are upper-cased and checked', () => {
  const s = follow(emptyStore(), 'VRC', { number: ' 1234a ', name: 'Alpha' });
  assert.deepEqual(followedTeam(s, 'VRC'), A);
  const bad = emptyStore();
  assert.equal(follow(bad, 'VRC', { number: '12-34', name: 'x' }), bad);
  assert.equal(follow(bad, 'VRC', { number: '', name: 'x' }), bad);
});

test('no change returns the same store (nothing to save)', () => {
  const s = follow(emptyStore(), 'VRC', A);
  assert.equal(follow(s, 'VRC', { ...A }), s);
  const e = follow(s, 'VRC', B, 100);
  assert.equal(follow(e, 'VRC', B, 100), e);
  const d = declineFavorite(s, '1234A', 'VRC');
  assert.equal(declineFavorite(d, '1234a', 'VRC'), d);
  const z = emptyStore();
  assert.equal(follow(z, 'VRC', null), z);
});

test('a pick at an event applies there and becomes the default for the next event', () => {
  let s = follow(emptyStore(), 'VRC', A);
  s = follow(s, 'VRC', B, 100);
  assert.deepEqual(followedTeam(s, 'VRC', 100), B);
  assert.deepEqual(followedTeam(s, 'VRC'), B, 'the last pick is the new default');
  assert.deepEqual(followedTeam(s, 'VRC', 200), B, 'an event without a pick uses the default');
  s = follow(s, 'VRC', A, 200);
  assert.deepEqual(followedTeam(s, 'VRC', 100), B, 'following A at another event leaves event 100 alone');
  assert.deepEqual(followedTeam(s, 'VRC', 200), A);
});

test('stop following at one event: no one there, the default stays', () => {
  let s = follow(emptyStore(), 'VRC', A);
  s = follow(s, 'VRC', null, 100);
  assert.equal(followedTeam(s, 'VRC', 100), null);
  assert.deepEqual(followedTeam(s, 'VRC'), A);
  assert.deepEqual(followedTeam(s, 'VRC', 101), A);
});

test('stop following on the team page: no one is followed where that team was picked (its program only)', () => {
  let s = follow(emptyStore(), 'VRC', B, 100);        // B picked at 100 (and the default)
  s = follow(s, 'VRC', A, 200);                       // A picked at 200 (the new default)
  s = follow(s, 'VRC', A, 300);
  s = follow(s, 'VRC', null, 400);                    // no one at 400
  s = follow(s, 'VEXIQ', { number: '1234A', name: 'IQ A' }, 500);   // same number, other program
  s = follow(s, 'VRC', A);
  const before = s;
  s = follow(s, 'VRC', null);
  assert.equal(followedTeam(s, 'VRC'), null);
  assert.equal(followedTeam(s, 'VRC', 200), null, 'A is not followed at 200 any more (no default left either)');
  assert.deepEqual(s.byEvent['200'], { program: 'VRC', team: null, at: before.byEvent['200'].at, cleared: true }, 'marked, not a choice of "no one"');
  assert.equal(s.byEvent['300'].cleared, true);
  assert.deepEqual(followedTeam(s, 'VRC', 100), B, 'a pick of another team stays');
  assert.equal(followedTeam(s, 'VRC', 400), null);
  assert.ok(s.byEvent['400'], '"no one" at an event stays a choice');
  assert.equal(followedTeam(s, 'VEXIQ', 500)?.number, '1234A', 'the other program keeps its pick');
  assert.equal(before.byEvent['200']?.team?.number, '1234A', 'the old store is not changed');
  assert.equal(follow(s, 'VRC', null), s, 'nothing followed: no change');
});

test('after unfollowing, my team applies again at those events; a pick there is a normal pick again', () => {
  let s = follow(emptyStore(), 'VRC', A, 100);
  s = follow(s, 'VRC', null);                         // unfollow on the team page
  s = follow(s, 'VRC', A);                            // and follow it again
  assert.deepEqual(followedTeam(s, 'VRC', 100), A, 'the cleared pick doesn\'t block my team');
  s = follow(s, 'VRC', B);
  assert.deepEqual(followedTeam(s, 'VRC', 100), B, 'nor another team');
  s = follow(s, 'VRC', null, 100);                    // "no one" chosen at the event
  assert.equal(followedTeam(s, 'VRC', 100), null);
  assert.equal(s.byEvent['100'].cleared, undefined, 'a real choice now');
  const t = follow(follow(emptyStore(), 'VRC', A, 100), 'VRC', null);
  assert.equal(follow(t, 'VRC', A, 100).byEvent['100'].team?.number, '1234A', 'picking A there again works');
  assert.equal(follow(t, 'VRC', A, 100).byEvent['100'].cleared, undefined);
});

test('parseStore keeps the cleared mark only on an empty pick', () => {
  const s = parseStore(JSON.stringify({ byEvent: {
    1: { program: 'VRC', team: null, at: 1, cleared: true },
    2: { program: 'VRC', team: A, at: 2, cleared: true },
    3: { program: 'VRC', team: null, at: 3, cleared: 'yes' },
  } }));
  assert.equal(s.byEvent['1'].cleared, true);
  assert.equal(s.byEvent['2'].cleared, undefined);
  assert.equal(s.byEvent['3'].cleared, undefined);
  const round = follow(follow(emptyStore(), 'VRC', A, 5), 'VRC', null);
  assert.deepEqual(parseStore(JSON.stringify(round)), round);
});

test('following another team on the team page leaves event picks alone', () => {
  let s = follow(emptyStore(), 'VRC', A, 100);
  s = follow(s, 'VRC', B);
  assert.deepEqual(followedTeam(s, 'VRC', 100), A);
  assert.deepEqual(followedTeam(s, 'VRC', 200), B);
});

test('an event pick only counts for its own program', () => {
  let s = follow(emptyStore(), 'VEXIQ', G);
  s = follow(s, 'VRC', A, 100);
  assert.deepEqual(followedTeam(s, 'VEXIQ', 100), G);
  assert.equal(follow(s, 'VRC', A, 'abc'), s, 'event IDs are numbers');
});

test('only the most recent events are kept', () => {
  let s = emptyStore();
  for (let i = 1; i <= MAX_EVENTS + 5; i++) s = follow(s, 'VRC', A, i);
  assert.equal(Object.keys(s.byEvent).length, MAX_EVENTS);
  assert.equal(s.byEvent['5'], undefined);
  assert.ok(s.byEvent['6']);
  // touching an old event makes it the most recent, so it isn't the next one dropped
  s = follow(s, 'VRC', A, 6);
  s = follow(s, 'VRC', A, 999);
  assert.ok(s.byEvent['6']);
  assert.equal(s.byEvent['7'], undefined);
});

test('"Not now" for the favorite prompt is remembered per team and program', () => {
  let s = declineFavorite(emptyStore(), '1234a', 'VRC');
  assert.equal(hasDeclinedFavorite(s, '1234A', 'VRC'), true);
  assert.equal(hasDeclinedFavorite(s, '1234A', 'VEXIQ'), false);
  s = declineFavorite(s, '4010G', 'VEXIQ');
  assert.deepEqual(s.declinedFavorite, [favKey('1234A', 'VRC'), favKey('4010G', 'VEXIQ')]);
});

test('parseStore: round trip, and junk is dropped instead of breaking the page', () => {
  let s: MyTeamStore = follow(follow(emptyStore(), 'VRC', A), 'VEXIQ', G);
  s = follow(s, 'VRC', B, 100);
  s = follow(s, 'VRC', null, 101);
  s = declineFavorite(s, '1234B', 'VRC');
  assert.deepEqual(parseStore(JSON.stringify(s)), s);

  assert.deepEqual(parseStore(null), emptyStore());
  assert.deepEqual(parseStore('not json'), emptyStore());
  assert.deepEqual(parseStore('[1,2]'), emptyStore());
  const messy = parseStore(JSON.stringify({
    default: { VRC: { number: '1234a', name: 7 }, VEXIQ: { number: 'bad number!' }, VEXU: A },
    byEvent: { 100: { program: 'VRC', team: B }, abc: { program: 'VRC', team: B }, 101: { program: 'VEXU', team: B },
      102: { program: 'VEXIQ', team: { number: '??' } } },
    declinedFavorite: ['1234A::VRC', 5, '1234A::VRC', 'x'.repeat(41)],
  }));
  assert.deepEqual(messy.default, { VRC: { number: '1234A', name: '' } });
  assert.deepEqual(messy.byEvent, { 100: { program: 'VRC', team: B, at: 0 }, 102: { program: 'VEXIQ', team: null, at: 0 } });
  assert.deepEqual(messy.declinedFavorite, ['1234A::VRC']);

  // a stored list longer than the limit keeps the most recent picks
  const many = Object.fromEntries(Array.from({ length: MAX_EVENTS + 10 }, (_, i) => [i + 1, { program: 'VRC', team: A, at: i + 1 }]));
  const trimmed = parseStore(JSON.stringify({ byEvent: many }));
  assert.equal(Object.keys(trimmed.byEvent).length, MAX_EVENTS);
  assert.equal(trimmed.byEvent['10'], undefined);
  assert.ok(trimmed.byEvent['11']);
});
