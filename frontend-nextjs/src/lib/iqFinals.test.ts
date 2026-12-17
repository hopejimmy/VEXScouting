import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iqFinals, finalsRowOf, ordinal, rowKey } from './iqFinals.ts';
import { ROUND, matchKey, type LiveMatch } from './live.ts';
import { F65927, F66098, F64776, type IqRow } from './iqFinals.fixtures.ts';

let id = 1;
/** A finals match as RobotEvents sends it: two one-team alliances with the shared score, scored false. */
function fm([matchnum, teams, score]: IqRow, o: { scored?: boolean; scheduled?: string } = {}): LiveMatch {
  return {
    id: id++, name: `Match #1-${matchnum}`, round: ROUND.iqFinal, instance: 1, matchnum,
    scheduled: o.scheduled ?? null, started: null, field: 'F1', scored: o.scored ?? false,
    alliances: teams.map((name, i) => ({ color: i ? 'blue' : 'red', score, teams: [{ team: { id: i, name }, sitting: false }] })),
  };
}
const board = (rows: IqRow[], done = false) => iqFinals(rows.map(r => fm(r)), { done })!;
const qual: LiveMatch = { ...fm([1, ['1A', '2A'], 30]), round: ROUND.qualification };

test('a finished event (65927): places by score, equal scores share a place, the best pair is champion', () => {
  const f = board(F65927);
  assert.equal(f.rows.length, 8);
  assert.deepEqual(f.rows.map(r => r.matches[0].matchnum), [1, 2, 3, 4, 5, 6, 7, 8], 'in order of play');
  assert.equal(f.allPlayed, true);
  assert.deepEqual(f.champion?.teams, ['6333B', '8119M']);
  assert.equal(f.champion?.score, 149);
  assert.equal(f.rows.find(r => r.score === 137)?.place, 2);
  const twelves = f.rows.filter(r => r.score === 12);
  assert.deepEqual(twelves.map(r => r.place), [6, 6], 'equal scores share 6th');
  assert.equal(f.rows.find(r => r.score === 7)?.place, 8, 'and the next is 8th');
  assert.equal(f.tiedTop, false);
});

test('21 pairs (66098) and 10 pairs (64776): one champion, every pair placed', () => {
  for (const rows of [F66098, F64776]) {
    const f = board(rows);
    assert.equal(f.rows.length, rows.length);
    assert.ok(f.rows.every(r => r.place != null));
    assert.equal(f.champion?.score, Math.max(...rows.map(r => r[2])));
  }
});

test('in progress: unplayed pairs have no place; no champion until the last pair has played', () => {
  const rows = F65927.map(([n, t, s]) => [n, t, n <= 5 ? s : 0] as IqRow);
  const f = board(rows);
  assert.deepEqual(f.rows.map(r => r.played), [true, true, true, true, true, false, false, false]);
  assert.equal(f.rows[1].place, 1, '84 leads so far');
  assert.equal(f.rows[7].place, null);
  assert.equal(f.allPlayed, false);
  assert.equal(f.champion, null);
});

test('a 0-0 pair counts as played once a later pair is scored (real 0s happen mid-finals), or when the division is done', () => {
  const rows: IqRow[] = [[1, ['1A', '2A'], 0], [2, ['3A', '4A'], 40], [3, ['5A', '6A'], 0]];
  const f = board(rows);
  assert.deepEqual(f.rows.map(r => r.played), [true, true, false]);
  assert.deepEqual(f.upcoming.map(u => u.match.matchnum), [3]);
  assert.equal(f.rows[0].place, 2);
  assert.equal(board(rows, true).champion?.teams[0], '3A', 'done: the last 0 is a real 0');
});

test('finals listed one at a time: no champion until the pair with the best qualification rank has played', () => {
  const ranks = new Map([['1A', 3], ['2A', 4], ['3A', 1], ['4A', 2]]);
  const partial = iqFinals([fm([1, ['1A', '2A'], 70])], { ranks })!;
  assert.equal(partial.allPlayed, true, 'every listed match is played');
  assert.equal(partial.champion, null, 'but the top pair (3A + 4A) is not listed yet');
  const full = iqFinals([fm([1, ['1A', '2A'], 70]), fm([2, ['3A', '4A'], 60])], { ranks })!;
  assert.deepEqual(full.champion?.teams, ['1A', '2A'], 'once the top pair has played');
  assert.deepEqual(iqFinals([fm([1, ['1A', '2A'], 70])], { ranks, done: true })!.champion?.teams, ['1A', '2A'], 'done: the list is complete');
  // 65927: the top pair is ranks 1 + 3 (rank 2 not in the finals)
  const f = iqFinals(F65927.map(r => fm(r)), { ranks: new Map([['6333B', 1], ['8119M', 3]]) })!;
  assert.deepEqual(f.champion?.teams, ['6333B', '8119M']);
});

test('a tie for first replayed: the replay decides between the tied pairs, rows stay one per pair', () => {
  const base: IqRow[] = [[1, ['5A', '6A'], 50], [2, ['3A', '4A'], 90], [3, ['1A', '2A'], 90]];
  const pending = iqFinals([...base.map(r => fm(r)), fm([4, ['3A', '4A'], 0]), fm([5, ['1A', '2A'], 0])])!;
  assert.equal(pending.rows.length, 3);
  assert.deepEqual(pending.upcoming.map(u => [u.match.matchnum, u.replay]), [[4, true], [5, true]]);
  assert.equal(pending.champion, null);
  assert.equal(pending.tiedTop, false, 'not a tie while the replay is to play');
  const done = iqFinals([...base.map(r => fm(r)), fm([4, ['3A', '4A'], 30]), fm([5, ['1A', '2A'], 40])])!;
  assert.deepEqual(done.champion?.teams, ['1A', '2A'], 'replay scores lower than the tie still decide');
  assert.deepEqual(done.rows.map(r => r.place), [3, 2, 1]);
  assert.deepEqual(finalsRowOf(done, '3A')?.replays, [30]);
  // A replay in another instance with the same match number: distinct keys
  const other = { ...fm([1, ['3A', '4A'], 30]), instance: 2 };
  const f = iqFinals([...base.map(r => fm(r)), other])!;
  assert.notEqual(rowKey(f.rows[0]), matchKey(other));
});

test('a tied top score: no single champion, shown as a tie', () => {
  const f = board([[1, ['1A', '2A'], 90], [2, ['3A', '4A'], 90], [3, ['5A', '6A'], 50]]);
  assert.equal(f.champion, null);
  assert.equal(f.tiedTop, true);
  assert.deepEqual(f.rows.map(r => r.place), [1, 1, 3]);
});

test('no finals yet: null; a team\'s row; ordinals', () => {
  assert.equal(iqFinals([qual]), null);
  const f = board(F65927);
  assert.equal(finalsRowOf(f, '8119m')?.score, 149);
  assert.equal(finalsRowOf(f, '9999Z'), null);
  assert.equal(finalsRowOf(f, null), null);
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st']);
});
