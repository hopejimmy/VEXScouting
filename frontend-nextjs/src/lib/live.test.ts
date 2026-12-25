// Unit tests for the Live tab's derived state: `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ROUND, playingTeams, isScored, matchTeams, matchLabel, roundName, byOrder, stageOf, qualProgress, nowAndNext, matchesOf,
  timeBlocks, standings, rankMap, rankMoves, quietFor, polls, pollGap, retryDelay, retryable, skipped, uniqueMatches, matchKey, dayLabel, defaultSegment, winner, localDay,
  scheduleDelay, estimatedStart, lateBy, behind,
  type LiveMatch, type LiveRanking,
} from './live.ts';

const MIN = 60_000;
const T0 = Date.parse('2026-12-19T15:00:00Z');   // 10:00 at the venue (-05:00)
const at = (min: number) => new Date(T0 + min * MIN).toISOString();

let nextId = 1;
/** A VRC match: red 1A 2A vs blue 3A 4A by default. */
function m(round: number, matchnum: number, o: {
  at?: number | null; started?: number | null; red?: number; blue?: number; scored?: boolean; instance?: number;
  redTeams?: string[]; blueTeams?: string[]; sitting?: string[];
} = {}): LiveMatch {
  const team = (name: string) => ({ team: { id: name.length, name }, sitting: (o.sitting ?? []).includes(name) });
  return {
    id: nextId++, name: `Match ${matchnum}`, round, instance: o.instance ?? 1, matchnum,
    scheduled: o.at == null ? null : at(o.at), started: o.started == null ? null : at(o.started), field: 'Field 1',
    scored: o.scored ?? false,
    alliances: [
      { color: 'red', score: o.red ?? 0, teams: (o.redTeams ?? ['1A', '2A']).map(team) },
      { color: 'blue', score: o.blue ?? 0, teams: (o.blueTeams ?? ['3A', '4A']).map(team) },
    ],
  };
}
const Q = ROUND.qualification;
const rank = (name: string, r: number, extra: Partial<LiveRanking> = {}): LiveRanking => ({
  rank: r, team: { id: r, name }, wins: 0, losses: 0, ties: 0, wp: 0, ap: 0, sp: 0, high_score: 0, average_points: 0, total_points: 0, ...extra,
});

test('uniqueMatches: one copy per round-instance-number (re-created between page requests)', () => {
  const a = m(Q, 1, { at: 0 }), b = m(Q, 2, { at: 5 });
  const list = [a, b];
  assert.equal(uniqueMatches(list), list, 'no duplicates: same array');
  const aNew = { ...a, id: a.id + 500 };
  assert.deepEqual(uniqueMatches([a, b, aNew]).map(x => x.id), [b.id, aNew.id], 'newer copy kept');
  const aScored = { ...m(Q, 1, { at: 0, red: 10, blue: 4 }), id: 1 };
  assert.deepEqual(uniqueMatches([aScored, b, aNew]).map(x => x.id), [1, b.id], 'scored copy beats a newer unscored one');
  assert.equal(uniqueMatches([a, m(Q, 1, { instance: 2 })]).length, 2, 'instance is part of the key');
});

test('uniqueMatches: every session of a league stays, each match with its own key', () => {
  const day = 24 * 60, other = { redTeams: ['1A', '3A'], blueTeams: ['2A', '5A'] };
  const s1 = m(Q, 1, { at: 0, red: 30, blue: 20 });
  const s2 = m(Q, 1, { at: 14 * day, red: 10, blue: 40, ...other });
  const s3 = m(Q, 1, { at: 40 * day });   // same teams as the first session, not played yet
  const list = uniqueMatches([s3, s2, s1, { ...s2, id: s2.id + 500 }]);
  assert.deepEqual(list.map(x => x.id), [s3.id, s1.id, s2.id + 500], 'order kept, the older copy dropped');
  assert.deepEqual(list.map(matchKey), ['2-1-1-3', '2-1-1', '2-1-1-2'], 'numbered by time; the first keeps the plain key');
  assert.deepEqual(uniqueMatches(list).map(matchKey), ['2-1-1-3', '2-1-1', '2-1-1-2'], 'same again');
  assert.deepEqual(qualProgress(list).played, 2);
  // Two sessions on one day, and matches without times, are told apart by their teams
  assert.equal(uniqueMatches([s1, m(Q, 1, { at: 5 * 60, ...other })]).length, 2);
  assert.equal(uniqueMatches([m(Q, 1), m(Q, 1, other)]).length, 2);
});

test('dayLabel: the weekday, with the date when the schedule runs a week or longer', () => {
  const t = Date.parse('2026-12-04T12:00:00'), day = 24 * 60 * 60_000;
  assert.equal(dayLabel(t, [t, t + day], 'en-US'), 'Fri');
  assert.equal(dayLabel(t, [t, t + 14 * day], 'en-US'), 'Fri, Dec 4');
});

test('isScored: scored flag, or any score above 0 (VEX IQ leaves scored false)', () => {
  assert.equal(isScored(m(Q, 1)), false);
  assert.equal(isScored(m(Q, 1, { scored: true })), true, '0-0 but scored');
  assert.equal(isScored(m(Q, 1, { red: 5 })), true);
});

test('matchTeams: every team, upper-cased, sitting ones too', () => {
  assert.deepEqual(matchTeams(m(Q, 1, { redTeams: ['1a', '2A'], blueTeams: ['3A'], sitting: ['3A'] })), ['1A', '2A', '3A']);
});

test('matchLabel / roundName: short codes, the API name for unknown rounds', () => {
  assert.equal(matchLabel(m(Q, 12)), 'Q12');
  assert.equal(matchLabel(m(ROUND.practice, 3)), 'P3');
  assert.equal(matchLabel(m(ROUND.quarterfinal, 1, { instance: 2 })), 'QF 2-1');
  assert.equal(matchLabel(m(ROUND.round16, 1, { instance: 4 })), 'R16 4-1');
  assert.equal(matchLabel(m(ROUND.final, 2)), 'F 1-2');
  assert.equal(matchLabel(m(ROUND.iqFinal, 3)), 'F3');
  assert.equal(matchLabel({ ...m(7, 1), name: 'Top 4 #1' }), 'Top 4 #1');
  assert.equal(roundName(ROUND.iqFinal, 'VEXIQ'), 'Finals');
  assert.equal(roundName(ROUND.semifinal, 'VRC'), 'Semifinals');
  assert.equal(roundName(7, 'VRC'), 'Round 7');
});

test('byOrder: time, then round (practice, quals, R16, QF, SF, F), instance, number; no time last', () => {
  const a = m(ROUND.semifinal, 1, { at: 60 });
  const b = m(ROUND.quarterfinal, 2, { at: 60 });
  const c = m(ROUND.quarterfinal, 1, { at: 60, instance: 2 });
  const d = m(Q, 5, { at: 0 });
  const e = m(ROUND.final, 1, { at: null });
  assert.deepEqual([e, a, c, b, d].sort(byOrder).map(x => x.id), [d.id, b.id, c.id, a.id, e.id]);
});

test('stageOf: none, qualifications, between, finals, done', () => {
  assert.equal(stageOf([]), 'none');
  assert.equal(stageOf([m(ROUND.practice, 1, { at: 0 })]), 'none', 'practice only');
  assert.equal(stageOf([m(Q, 1, { at: 0, red: 3 }), m(Q, 2, { at: 5 })]), 'qualifications');
  assert.equal(stageOf([m(Q, 1, { at: 0, red: 3 }), m(Q, 2, { at: 5, blue: 1 })]), 'between');
  assert.equal(stageOf([m(Q, 1, { at: 0, red: 3 }), m(ROUND.quarterfinal, 1, { at: 60 })]), 'finals');
  assert.equal(stageOf([m(Q, 1, { at: 0, red: 3 }), m(ROUND.final, 1, { at: 60, red: 9 })]), 'done');
  assert.equal(stageOf([m(ROUND.iqFinal, 1, { red: 50, blue: 50 })]), 'done', 'IQ finals with shared scores');
  assert.equal(stageOf([m(Q, 1, { at: 0, red: 3 }), m(Q, 2, { at: 5 }), m(ROUND.quarterfinal, 1, { at: 60 })]), 'qualifications',
    'a final match listed early');
  assert.equal(stageOf([m(Q, 1, { at: 0, red: 3 }), m(Q, 2, { at: 5 }), m(ROUND.quarterfinal, 1, { at: 60, started: 61 })]), 'finals',
    'a final round started (a qualification left unscored)');
});

test('qualProgress: played / total and the next unscored by schedule', () => {
  const q2 = m(Q, 2, { at: 5 });
  const p = qualProgress([m(ROUND.practice, 1, { at: -30 }), m(Q, 1, { at: 0, red: 3 }), m(Q, 3, { at: 10 }), q2]);
  assert.deepEqual([p.played, p.total, p.next?.id], [1, 3, q2.id]);
  assert.equal(qualProgress([m(Q, 1, { at: 0, red: 1 })]).next, null);
  const q5 = m(Q, 5, { at: 20 });
  assert.equal(qualProgress([m(Q, 4, { at: 15, started: 16 }), q5]).next?.id, q5.id, 'the one on the field is not next');
});

test('nowAndNext: started and unscored is on the field; next 3; last 3 scored, newest first', () => {
  const now = T0 + 30 * MIN;
  const played = [0, 5, 10, 15].map((t, i) => m(Q, i + 1, { at: t, started: t, red: 10 + i }));
  const onField = m(Q, 5, { at: 20, started: 28 });
  const stale = m(Q, 99, { at: -120, started: -120 });   // started 2.5 h ago, never scored
  const next = [25, 30, 35, 40].map((t, i) => m(Q, 6 + i, { at: t }));
  const r = nowAndNext([...played, onField, stale, ...next, m(ROUND.practice, 1, { at: 29, started: 29 })], now);
  assert.deepEqual(r.onField.map(x => x.id), [onField.id]);
  assert.deepEqual(r.upNext.map(x => x.matchnum), [6, 7, 8], 'a start long ago without a score is neither');
  assert.deepEqual(r.justPlayed.map(x => x.matchnum), [4, 3, 2]);
  const none = nowAndNext(next, now);
  assert.deepEqual([none.onField.length, none.upNext.length, none.justPlayed.length], [0, 3, 0]);
});

test('matchesOf: matches of my teams in schedule order, practice left out', () => {
  const a = m(Q, 2, { at: 10, redTeams: ['9X', '1B'] });
  const b = m(Q, 1, { at: 0, blueTeams: ['5C', '9X'] });
  const list = [a, b, m(Q, 3, { at: 20 }), m(ROUND.practice, 1, { at: -10, redTeams: ['9X'] })];
  assert.deepEqual(matchesOf(list, new Set(['9X'])).map(x => x.id), [b.id, a.id]);
  assert.deepEqual(matchesOf(list, new Set()), []);
});

test('timeBlocks: split at gaps over 30 min, untimed last, played only when all scored', () => {
  const ms = [m(Q, 1, { at: 0, red: 1 }), m(Q, 2, { at: 10, red: 1 }), m(Q, 3, { at: 40, red: 1 }),
    m(Q, 4, { at: 120 }), m(Q, 5, { at: 125 }), m(ROUND.final, 1, { at: null })];
  const blocks = timeBlocks(ms);
  assert.deepEqual(blocks.map(b => b.matches.map(x => x.matchnum)), [[1, 2, 3], [4, 5], [1]]);
  assert.deepEqual(blocks.map(b => b.played), [true, false, false]);
  assert.equal(blocks[0].start, T0);
  assert.equal(blocks[0].end, T0 + 40 * MIN);
  assert.equal(blocks[2].start, null);
  assert.deepEqual(timeBlocks([]), []);
  // Keys survive RobotEvents re-creating every match (new IDs) with a result upload
  const again = timeBlocks(ms.map(x => ({ ...x, id: x.id + 1000 })));
  assert.deepEqual(again.map(b => b.key), blocks.map(b => b.key));
  assert.deepEqual(blocks.map(b => b.key), ['2-1-1', '2-1-4', '5-1-1']);
});

test('standings: rank order, quals played / left per team (not sitting), movement', () => {
  const ms = [
    m(Q, 1, { at: 0, red: 5, redTeams: ['1A', '2A'], blueTeams: ['3A', '4A'] }),
    m(Q, 2, { at: 10, redTeams: ['1A', '3A'], blueTeams: ['2A', '4A'], sitting: ['4A'] }),
    m(ROUND.quarterfinal, 1, { at: 60, red: 9 }),
  ];
  const rows = standings([rank('2a', 2), rank('1A', 1)], ms, new Map([['2A', 3]]));
  assert.deepEqual(rows.map(r => [r.number, r.played, r.left, r.move]), [['1A', 1, 1, 0], ['2A', 1, 1, 3]]);
  const four = standings([rank('4A', 1)], ms)[0];
  assert.deepEqual([four.played, four.left], [1, 0], 'sitting out does not count');
});

test('rankMoves: places gained or lost since the previous ranks; none without previous ranks', () => {
  const prev = rankMap([rank('1A', 1), rank('2A', 2), rank('3A', 3)]);
  const moves = rankMoves(prev, [rank('3A', 1), rank('1A', 2), rank('2A', 3), rank('9Z', 4)]);
  assert.deepEqual([...moves], [['3A', 2], ['1A', -1], ['2A', -1]]);
  assert.equal(rankMoves(null, [rank('1A', 1)]).size, 0);
});

test('quietFor: minutes without results while matches are due, else null', () => {
  const now = T0 + 60 * MIN;
  // Q3 was due 30 min ago, last result 40 min ago
  const late = [m(Q, 1, { at: 0, started: 20, red: 3 }), m(Q, 3, { at: 30 })];
  assert.equal(quietFor(late, now), 30, 'since the first overdue match (later than the last result)');
  // Recent result: no warning
  assert.equal(quietFor([m(Q, 1, { at: 0, started: 50, red: 3 }), m(Q, 3, { at: 30 })], now), null);
  // Due only 10 min ago: not yet
  assert.equal(quietFor([m(Q, 1, { at: 0, started: 0, red: 3 }), m(Q, 3, { at: 50 })], now), null);
  // Due 4 h ago (left unplayed at the end of a day): not counted
  assert.equal(quietFor([m(Q, 3, { at: -240 })], now), null);
  // Lunch: next match due later, nothing overdue
  assert.equal(quietFor([m(Q, 1, { at: 0, started: 0, red: 3 }), m(Q, 2, { at: 120 })], now), null);
  assert.equal(quietFor([], now), null);
});

test('polls / pollGap: poll until finished, when the server copy expires (max-age) + 0–10 s', () => {
  assert.deepEqual(['hot', 'warm', 'cold', 'done', undefined].map(t => polls(t as never)), [true, true, true, false, false]);
  assert.equal(pollGap(60, null, 0, 0), 60_000);
  assert.equal(pollGap(60, null, 0, 0.999), 69_990);
  assert.equal(pollGap(1, null, 0, 0), 10_000, 'never sooner than 10 s');
  assert.equal(pollGap(1800, null, 0, 0), 1_500_000, 'cold: every 25 min, before the server forgets the division (30)');
  assert.equal(pollGap(1800, null, 0, 0.999), 1_509_990);
  // max-age is relative: the viewer's clock doesn't matter (X-Next-Update-At would be 3 min off here)
  assert.equal(pollGap(60, 1_000_000, 1_180_000, 0), 60_000);
  assert.equal(pollGap(null, 60_000, 0, 0), 60_000, 'without max-age: X-Next-Update-At');
  assert.equal(pollGap(null, -5_000, 0, 0.5), 15_000, 'an update already due');
  assert.equal(pollGap(null, null, 0), null);
});

test('retryable / retryDelay: retry offline, 429, 5xx with back-off; stop on 400 / 404', () => {
  assert.deepEqual([0, 400, 404, 429, 500, 502, 503].map(retryable), [true, false, false, true, true, true, true]);
  assert.equal(retryDelay(1, 5, 0), 5_000, 'Retry-After');
  assert.equal(retryDelay(4, 300, 1500), 301_500);
  assert.equal(retryDelay(1, 0, 0), 5_000, 'at least 5 s');
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(n => retryDelay(n, null, 0)), [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
  assert.equal(retryDelay(1, NaN, 0), 30_000);
  assert.equal(retryDelay(1, null, 123_456), 30_000 + 456, 'jitter from the seed, stable');
});

test('skipped: an unscored qualification with 3 later ones scored (a no-show 0-0) does not hold things up', () => {
  const now = T0 + 60 * MIN;
  const stuck = m(Q, 1, { at: 0 });
  const later = [5, 10, 15].map((t, i) => m(Q, i + 2, { at: t, started: t, red: 5 }));
  const ms = [stuck, ...later];
  assert.deepEqual([...skipped(ms)], [stuck.id]);
  assert.equal(stageOf(ms), 'between', 'qualifications done');
  assert.equal(nowAndNext(ms, now).upNext.length, 0);
  assert.equal(qualProgress(ms).next, null);
  assert.equal(qualProgress(ms).played, 3, 'still counted as not played');
  assert.equal(quietFor([...ms, m(Q, 9, { at: 70 })], T0 + 30 * MIN), null, 'not overdue');
  assert.equal(skipped([stuck, ...later.slice(0, 2)]).size, 0, 'two later scored: maybe just late');
});

test('localDay: the viewer\'s date of a time', () => {
  assert.match(localDay(T0), /^2026-12-1[89]$/);
});

test('defaultSegment: final rounds once they exist', () => {
  assert.deepEqual((['none', 'qualifications', 'between', 'finals', 'done'] as const).map(defaultSegment),
    ['quals', 'quals', 'quals', 'finals', 'finals']);
});

test('winner: VRC by score, tie, none before a score or in VEX IQ', () => {
  assert.equal(winner(m(Q, 1, { red: 5, blue: 3 }), 'VRC'), 'red');
  assert.equal(winner(m(Q, 1, { red: 5, blue: 8 }), 'VRC'), 'blue');
  assert.equal(winner(m(Q, 1, { red: 4, blue: 4 }), 'VRC'), 'tie');
  assert.equal(winner(m(Q, 1), 'VRC'), null);
  assert.equal(winner(m(Q, 1, { red: 50, blue: 50 }), 'VEXIQ'), null);
});

test('prediction rosters exclude sitting teams and tolerate a missing alliance', () => {
  const { alliances } = m(Q, 1, { redTeams: ['1a', '2A', '5A'], sitting: ['2A'] });
  assert.deepEqual(playingTeams(alliances, 'red'), ['1A', '5A']);
  assert.deepEqual(playingTeams(alliances, 'blue'), ['3A', '4A']);
  assert.deepEqual(playingTeams([], 'blue'), []);
});

test('scheduleDelay: median lateness of the last 3 started matches; none under 5 min', () => {
  // Bama: every 2 min, the last ones started 35-36 min late
  const ms = [m(Q, 1, { at: 0, started: 30, red: 5 }), m(Q, 2, { at: 2, started: 37, red: 5 }), m(Q, 3, { at: 4, started: 39, red: 5 }),
    m(Q, 4, { at: 6, started: 42 }), m(Q, 5, { at: 8 }), m(Q, 6, { at: 10 })];
  const d = scheduleDelay(ms)!;
  assert.equal(d.ms, 35 * MIN, 'median of 35, 35, 36');
  assert.equal(estimatedStart(ms[4], d), T0 + 43 * MIN, 'Q5 at 8 + 35');
  assert.equal(estimatedStart(ms[3], d), null, 'started: its start time stays');
  assert.equal(estimatedStart(ms[0], d), null, 'scored');
  assert.equal(scheduleDelay([m(Q, 1, { at: 0, started: 4, red: 5 }), m(Q, 2, { at: 2 })]), null, '4 min late: shown as scheduled');
  assert.equal(scheduleDelay([m(Q, 1, { at: 10, started: 2, red: 5 })]), null, 'early');
  assert.equal(scheduleDelay([m(Q, 1, { at: 0 }), m(Q, 2, { at: 2 })]), null, 'nothing started');
  assert.equal(scheduleDelay([m(Q, 1, { at: 0, started: 4 * 60, red: 5 })]), null, 'over 3 h: bad data');
  assert.equal(estimatedStart(ms[4], null), null);
});

test('scheduleDelay: only the session under way (next day keeps its schedule, the day before is forgotten)', () => {
  const day = 24 * 60;
  const ms = [m(Q, 1, { at: 0, started: 40, red: 5 }), m(Q, 2, { at: 2, started: 42, red: 5 }), m(Q, 3, { at: 60 }), m(Q, 4, { at: 120 + 90 }),
    m(Q, 5, { at: day })];
  const d = scheduleDelay(ms)!;
  assert.equal(d.ms, 40 * MIN);
  assert.ok(estimatedStart(ms[3], d), 'after a 1.5 h lunch gap: same session');
  assert.equal(estimatedStart(ms[4], d), null, 'next morning: scheduled time');
  // Next morning, on time: the late matches of the day before don't count
  const done = ms.slice(0, 4).map(x => ({ ...x, started: x.started ?? x.scheduled, alliances: x.alliances.map(a => ({ ...a, score: 5 })) }));
  const next = [...done, m(Q, 5, { at: day, started: day + 1, red: 5 }), m(Q, 6, { at: day + 2 })];
  assert.equal(scheduleDelay(next), null);
});

test('scheduleDelay: a passed-over match gets no estimate (it will not be played)', () => {
  // Q1 a no-show; Q2-Q4 played 40 min late; Q5 still to come
  const ms = [m(Q, 1, { at: 0 }), m(Q, 2, { at: 2, started: 42, red: 5 }), m(Q, 3, { at: 4, started: 44, red: 5 }),
    m(Q, 4, { at: 6, started: 46, red: 5 }), m(Q, 5, { at: 8 })];
  const d = scheduleDelay(ms)!;
  assert.equal(estimatedStart(ms[0], d), null, 'Q1 passed over: scheduled time');
  assert.equal(estimatedStart(ms[4], d), T0 + 48 * MIN, 'Q5 at 8 + 40');
  assert.equal(d.next, T0 + 8 * MIN, 'next due: Q5, not the passed-over Q1');
});

test('behind: a stalled field makes the event later as time goes by (estimates never in the past)', () => {
  const ms = [m(Q, 1, { at: 0, started: 40, red: 5 }), m(Q, 2, { at: 2, started: 42, red: 5 }), m(Q, 3, { at: 4 }), m(Q, 4, { at: 6 })];
  const d = scheduleDelay(ms)!;
  assert.equal(behind(d, T0 + 30 * MIN), d, 'Q3 not overdue yet (due ~44): same delay');
  const stalled = behind(d, T0 + 90 * MIN)!;
  assert.equal(stalled.ms, 86 * MIN, 'at 90, Q3 (scheduled 4) is 86 min late at least');
  assert.equal(estimatedStart(ms[2], stalled), T0 + 90 * MIN, 'Q3: now');
  assert.equal(estimatedStart(ms[3], stalled), T0 + 92 * MIN, 'Q4: 2 min after');
  assert.equal(behind(null, T0), null);
  assert.equal(behind(d, T0 + (4 + 4 * 60) * MIN), null, 'Q3 over 3 h overdue (left for the next day): schedule as is');
  const allDone = scheduleDelay([m(Q, 1, { at: 0, started: 40, red: 5 }), m(Q, 2, { at: 2, started: 42 })])!;
  assert.equal(allDone.next, null);
  assert.equal(behind(allDone, T0 + 300 * MIN), allDone, 'nothing left to wait for');
});

test('lateBy: minutes, then hours', () => {
  assert.equal(lateBy(35 * MIN), '35 min');
  assert.equal(lateBy(60 * MIN), '1 h');
  assert.equal(lateBy(65 * MIN + 20_000), '1 h 5 min');
});
