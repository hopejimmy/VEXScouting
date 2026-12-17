import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iqFinals, finalsRowOf, ordinal } from './iqFinals.ts';
import { ROUND, type LiveMatch } from './live.ts';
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
  assert.deepEqual(f.rows.map(r => r.match.matchnum), [1, 2, 3, 4, 5, 6, 7, 8], 'in order of play');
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

test('a 0-0 pair counts as played once a later pair is scored, or when the division is done', () => {
  const rows: IqRow[] = [[1, ['1A', '2A'], 0], [2, ['3A', '4A'], 40], [3, ['5A', '6A'], 0]];
  const f = board(rows);
  assert.deepEqual(f.rows.map(r => r.played), [true, true, false]);
  assert.equal(f.rows[0].place, 2);
  assert.equal(board(rows, true).champion?.teams[0], '3A', 'done: the last 0 is a real 0');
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
