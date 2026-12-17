import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBracket, allianceOf, pathOf, currentRound, type Bracket } from './bracket.ts';
import { ROUND, type LiveMatch } from './live.ts';
import { E64727, E64426, E66607, E65280, type Row } from './bracket.fixtures.ts';

let id = 1;
/** A match from a fixture row; scored stays false, as RobotEvents sends it for eliminations. */
function row([round, instance, matchnum, red, rs, bs, blue]: Row, o: { scored?: boolean } = {}): LiveMatch {
  const teams = (names: string[]) => names.map((name, i) => ({ team: { id: i, name }, sitting: false }));
  return {
    id: id++, name: `M ${round}-${instance}-${matchnum}`, round, instance, matchnum,
    scheduled: null, started: null, field: 'F1', scored: o.scored ?? false,
    alliances: [{ color: 'red', score: rs, teams: teams(red) }, { color: 'blue', score: bs, teams: teams(blue) }],
  };
}
const build = (rows: Row[], done = false) => buildBracket(rows.map(r => row(r)), { done })!;
const seedOf = (b: Bracket, team: string) => allianceOf(b, team)?.seed;
const QF = ROUND.quarterfinal, SF = ROUND.semifinal, F = ROUND.final, R16 = ROUND.round16;
const quals: LiveMatch[] = [row([ROUND.qualification, 1, 1, ['1A', '2A'], 10, 5, ['3A', '4A']], { scored: true })];

test('16 alliances (64727): seeds from the entry slot, winners carried through, champion at 2 Final wins', () => {
  const b = build(E64727);
  assert.deepEqual(b.rounds.map(r => r.short), ['R16', 'QF', 'SF', 'F']);
  assert.equal(b.alliances.length, 16);
  assert.deepEqual(b.alliances.map(a => a.alliance.seed), Array.from({ length: 16 }, (_, i) => i + 1));
  assert.equal(seedOf(b, '6741R'), 1, 'R16 1 red');
  assert.equal(seedOf(b, '3217A'), 16, 'R16 1 blue');
  assert.equal(seedOf(b, '17788F'), 8, 'R16 2 red');
  assert.equal(seedOf(b, '45133K'), 2, 'R16 5 red');
  const qf1 = b.rounds[1].pairings[0];
  assert.equal(qf1.red.alliance?.teams[0], '6741R', 'winner of R16 1 is red in QF 1');
  assert.equal(qf1.blue.alliance?.teams[0], '17788F', 'winner of R16 2 is blue');
  assert.equal(qf1.decided, true);
  assert.equal(qf1.leader, 'red');
  assert.deepEqual(b.final?.wins, { red: 0, blue: 2 });
  assert.deepEqual(b.champion?.teams, ['45133K', '2393S']);
  assert.deepEqual(b.alliances.find(a => a.alliance.seed === 2)?.state, { kind: 'champion' });
  assert.deepEqual(b.alliances.find(a => a.alliance.seed === 16)?.state, { kind: 'out', round: 'R16' });
  assert.deepEqual(b.alliances.find(a => a.alliance.seed === 1)?.state, { kind: 'out', round: 'SF' });
});

test('13 alliances (64426): byes are missing first-round pairings, and the bye alliances get seeds 1-3', () => {
  const b = build(E64426);
  assert.equal(b.alliances.length, 13);
  const r16 = b.rounds[0].pairings;
  assert.deepEqual(r16.map(p => p.bye), [true, false, false, false, true, false, true, false]);
  assert.equal(seedOf(b, '6546D'), 1, 'bye into QF 1 red');
  assert.equal(seedOf(b, '4253Z'), 2, 'bye into QF 3 red');
  assert.equal(seedOf(b, '4253V'), 3, 'bye into QF 4 red');
  assert.equal(seedOf(b, '35185A'), 8);
  assert.equal(seedOf(b, '4813E'), 9);
  assert.equal(seedOf(b, '3818B'), 11);
  assert.deepEqual(b.alliances.map(a => a.alliance.seed), Array.from({ length: 13 }, (_, i) => i + 1));
  // Final in three games: red, blue, blue
  assert.deepEqual(b.final?.wins, { red: 1, blue: 2 });
  assert.equal(b.champion?.seed, 3);
});

test('3 alliances (66607): the bracket starts at SF; seed 1 has a bye into the Final', () => {
  const b = build(E66607);
  assert.deepEqual(b.rounds.map(r => r.short), ['SF', 'F']);
  assert.equal(b.rounds[0].pairings[0].bye, true);
  assert.equal(seedOf(b, '13459A'), 1);
  assert.equal(seedOf(b, '17410B'), 2);
  assert.equal(seedOf(b, '71748A'), 3);
  assert.equal(b.champion?.seed, 1);
});

test('Final in three games (65280): 1-2 after two would not be over; 2-1 is', () => {
  const b = build(E65280);
  assert.deepEqual(b.final?.wins, { red: 2, blue: 1 });
  assert.equal(b.final?.decided, true);
  const two = build(E65280.filter(r => !(r[0] === F && r[2] === 3)));
  assert.deepEqual(two.final?.wins, { red: 1, blue: 1 });
  assert.equal(two.final?.decided, false);
  assert.equal(two.champion, null);
});

test('in progress: unplayed pairings show who will meet; the current round is the one being played', () => {
  // QF 1 and 2 played, QF 3 and 4 scheduled; no SF yet
  const rows = E64727.filter(r => r[0] === R16 || (r[0] === QF && r[1] <= 2))
    .concat(E64727.filter(r => r[0] === QF && r[1] > 2).map(r => [r[0], r[1], r[2], r[3], 0, 0, r[6]] as Row));
  const b = build(rows);
  const [sf1, sf2] = b.rounds[2].pairings;
  assert.equal(sf1.red.alliance?.teams[0], '6741R', 'QF 1 decided: its winner is known');
  assert.equal(sf1.blue.alliance?.teams[0], '26163X');
  assert.equal(sf2.red.alliance, null);
  assert.equal(sf2.red.placeholder, 'Winner QF 3');
  assert.equal(b.final?.red.placeholder, 'Winner SF 1');
  assert.equal(currentRound(b), QF);
  assert.equal(b.champion, null);
  assert.deepEqual(b.alliances.find(a => a.alliance.seed === 2)?.state, { kind: 'in', round: 'QF' });
});

test('a tie gets a rematch: undecided until it is played', () => {
  const tie: Row[] = [[SF, 1, 1, ['1A', '2A'], 50, 50, ['3A', '4A']], [SF, 1, 2, ['1A', '2A'], 0, 0, ['3A', '4A']], [SF, 2, 1, ['5A', '6A'], 80, 20, ['7A', '8A']]];
  const open = build(tie).rounds[0].pairings[0];
  assert.equal(open.decided, false);
  assert.equal(open.games[0].winner, 'tie');
  tie[1] = [SF, 1, 2, ['1A', '2A'], 40, 60, ['3A', '4A']];
  const over = build(tie).rounds[0].pairings[0];
  assert.equal(over.decided, true);
  assert.equal(over.leader, 'blue');
});

test('a Final of one game: leading until the division is done', () => {
  const rows: Row[] = [[F, 1, 1, ['1A', '2A'], 90, 60, ['3A', '4A']]];
  assert.equal(build(rows).champion, null);
  assert.equal(build(rows).final?.leader, 'red');
  assert.deepEqual(build(rows, true).champion?.teams, ['1A', '2A']);
});

test('a Final of one game on the day: over 15 min after its result (server time) with no other game listed', () => {
  const checkedAt = Date.parse('2026-12-19T17:30:00Z');
  const ago = (min: number) => checkedAt - min * 60_000;
  const final = ({ started, scheduled, changed }: { started?: number; scheduled?: number; changed?: number }) => {
    const m = row([F, 1, 1, ['1A', '2A'], 90, 60, ['3A', '4A']]);
    m.started = started == null ? null : new Date(ago(started)).toISOString();
    m.scheduled = scheduled == null ? null : new Date(ago(scheduled)).toISOString();
    return buildBracket([m], { checkedAt, changedAt: changed == null ? null : ago(changed) })!;
  };
  assert.equal(final({ started: 5 }).champion, null, 'a second game may still be listed');
  assert.equal(final({ started: 5 }).final?.leader, 'red');
  assert.deepEqual(final({ started: 20 }).champion?.teams, ['1A', '2A']);
  assert.deepEqual(final({ started: 20 }).alliances.find(a => a.alliance.teams.includes('3A'))?.state, { kind: 'out', round: 'F' });
  assert.equal(final({ started: 40, changed: 5 }).champion, null, 'the result came in 5 min ago');
  assert.deepEqual(final({ changed: 20 }).champion?.teams, ['1A', '2A'], 'no start time: from the result');
  assert.equal(final({ scheduled: 60 }).champion, null, 'never from the scheduled time (running late)');
  assert.equal(buildBracket([row([F, 1, 1, ['1A', '2A'], 90, 60, ['3A', '4A']])], { changedAt: ago(60) })!.champion, null, 'no server time: wait');
  // 1-1 after two games is never over on time alone
  const two = [row([F, 1, 1, ['1A', '2A'], 90, 60, ['3A', '4A']]), row([F, 1, 2, ['1A', '2A'], 50, 70, ['3A', '4A']])];
  two.forEach(m => { m.started = new Date(ago(60)).toISOString(); });
  assert.equal(buildBracket(two, { checkedAt })!.champion, null);
});

test('a 0-0 game counts as played once a later game of the pairing is scored', () => {
  const rows: Row[] = [[SF, 1, 1, ['1A', '2A'], 0, 0, ['3A', '4A']], [SF, 1, 2, ['1A', '2A'], 40, 60, ['3A', '4A']], [SF, 2, 1, ['5A', '6A'], 80, 20, ['7A', '8A']]];
  const p = build(rows).rounds[0].pairings[0];
  assert.equal(p.games[0].played, true);
  assert.equal(p.games[0].winner, 'tie');
  assert.equal(p.decided, true);
  assert.equal(p.leader, 'blue');
});

test('a first game listing the alliances the other way round: sides (and a bye\'s seed) follow the bracket', () => {
  // 6 alliances: QF #2, #4 only; seed 1 has a bye into SF 1 red, but its first SF game lists it blue
  const rows: Row[] = [
    [QF, 2, 1, ['4A', '4B'], 90, 30, ['5A', '5B']],
    [QF, 4, 1, ['3A', '3B'], 80, 70, ['6A', '6B']],
    [SF, 1, 1, ['4A', '4B'], 50, 100, ['1A', '1B']],
  ];
  const b = build(rows);
  const sf1 = b.rounds[1].pairings[0];
  assert.equal(sf1.red.alliance?.teams[0], '1A', 'the bye alliance is on its bracket side');
  assert.equal(sf1.red.alliance?.seed, 1);
  assert.equal(sf1.blue.alliance?.seed, 4);
  assert.deepEqual([sf1.games[0].red, sf1.games[0].blue], [100, 50]);
  assert.equal(sf1.leader, 'red');
});

test('a 0-0 forfeit counts once the winner shows up in the next round', () => {
  const rows: Row[] = [
    [SF, 1, 1, ['1A', '2A'], 0, 0, ['3A', '4A']],
    [SF, 2, 1, ['5A', '6A'], 80, 20, ['7A', '8A']],
    [F, 1, 1, ['3A', '4A'], 0, 0, ['5A', '6A']],
  ];
  const b = build(rows);
  assert.equal(b.rounds[0].pairings[0].decided, true);
  assert.equal(b.rounds[0].pairings[0].leader, 'blue');
  assert.deepEqual(b.alliances.find(a => a.alliance.teams.includes('1A'))?.state, { kind: 'out', round: 'SF' });
});

test('a game listing the alliances the other way round still counts for the right one', () => {
  const rows: Row[] = [
    [F, 1, 1, ['1A', '2A'], 90, 60, ['3A', '4A']],
    [F, 1, 2, ['3A', '4A'], 50, 70, ['1A', '2A']],
  ];
  const b = build(rows);
  assert.deepEqual(b.final?.wins, { red: 2, blue: 0 });
  assert.deepEqual(b.final?.games.map(g => [g.red, g.blue]), [[90, 60], [70, 50]]);
});

test('anything outside the known bracket: null, so the page lists the matches', () => {
  assert.equal(buildBracket(quals), null, 'no eliminations');
  assert.equal(buildBracket([...quals, row([7, 1, 1, ['1A'], 1, 0, ['2A']])]), null, 'unknown round code');
  assert.equal(buildBracket([row([QF, 5, 1, ['1A'], 1, 0, ['2A']])]), null, 'instance out of range');
  assert.equal(buildBracket([row([ROUND.iqFinal, 1, 1, ['1A'], 1, 0, ['2A']])]), null, 'VEX IQ finals');
  assert.ok(buildBracket([...quals, ...E66607.map(r => row(r))]), 'qualifications alongside are fine');
});

test('a team\'s alliance and path through the bracket', () => {
  const b = build(E64727);
  const a = allianceOf(b, '81y')!;
  assert.equal(a.seed, 4, 'R16 3 red');
  assert.deepEqual(pathOf(b, a).map(p => p.label), ['R16 3', 'QF 2', 'SF 1', 'Final']);
  assert.equal(allianceOf(b, '9999Z'), null);
  assert.equal(allianceOf(b, null), null);
});
