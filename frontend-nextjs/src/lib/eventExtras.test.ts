import test from 'node:test';
import assert from 'node:assert/strict';
import {
  awardName, awardShort, qualifiesFor, awardsOf, excellence, gradeLabel, skillsGrades, skillsRows, extrasPoll, extrasGap,
  type EventAward, type EventSkillsRow,
} from './eventExtras.ts';

const row = (rank: number, number: string, grade: string | null, driver = 100, programming = 50): EventSkillsRow => ({
  rank, team: { id: rank, number, grade }, total: driver + programming,
  driver: { score: driver, attempts: driver ? 3 : 0 }, programming: { score: programming, attempts: programming ? 2 : 0 },
});
const award = (id: number, title: string, teams: string[], qualifications: string[] = []): EventAward => ({ id, title, order: id, qualifications, teams });

test('awardName / awardShort: without the program suffix', () => {
  assert.equal(awardName('Excellence Award (V5)'), 'Excellence Award');
  assert.equal(awardName('Teamwork Champion Award (VIQRC/VEXU)'), 'Teamwork Champion Award');
  assert.equal(awardName('Excellence Award - Middle School (IQ)'), 'Excellence Award - Middle School');
  assert.equal(awardName('Judges Award'), 'Judges Award', 'no suffix');
  assert.equal(awardName('(V5)'), '(V5)', 'never empty');
  assert.equal(awardShort('Excellence Award (V5)'), 'Excellence');
  assert.equal(awardShort('Robot Skills Champion (IQ)'), 'Robot Skills Champion');
  assert.equal(awardShort('Tournament Champions (V5)'), 'Tournament Champions');
  assert.equal(awardShort('Award (V5)'), 'Award', 'never empty');
  assert.equal(awardShort('Excellence Award - Middle School (IQ)'), 'Excellence - Middle School', 'grade kept');
  assert.equal(awardName('Excellence Award (Middle School)'), 'Excellence Award (Middle School)', 'only program codes are dropped');
  assert.equal(awardName('Design Award (Division 2) (V5)'), 'Design Award (Division 2)');
  assert.equal(awardName('Excellence Award (vexu)'), 'Excellence Award');
});

test('qualifiesFor: one, two or more qualifications; none is null', () => {
  assert.equal(qualifiesFor(['World Championship']), 'Qualifies for World Championship');
  assert.equal(qualifiesFor(['State Championship', 'World Championship']), 'Qualifies for State Championship and World Championship');
  assert.equal(qualifiesFor(['A', 'B', 'C']), 'Qualifies for A, B and C');
  assert.equal(qualifiesFor([]), null);
  assert.equal(qualifiesFor([' ']), null);
});

test('awardsOf / excellence: a team\'s awards in award order', () => {
  const list = [award(1, 'Excellence Award (V5)', ['8682A']), award(2, 'Tournament Champions (V5)', ['2393S', '45133K']),
    award(3, 'Robot Skills Champion (V5)', ['8682A'])];
  assert.deepEqual(awardsOf(list, '8682a').map(a => a.id), [1, 3]);
  assert.deepEqual(awardsOf(list, '45133K').map(a => a.id), [2]);
  assert.deepEqual(awardsOf(list, null), []);
  assert.deepEqual(awardsOf(list, '1A'), []);
  assert.deepEqual(excellence(list).map(a => a.id), [1]);
});

test('skillsGrades: elementary first, unknown grades after, none without grades', () => {
  assert.deepEqual(skillsGrades([row(1, 'A', 'MS'), row(2, 'B', 'ES'), row(3, 'C', 'MS')]), ['ES', 'MS']);
  assert.deepEqual(skillsGrades([row(1, 'A', 'College'), row(2, 'B', 'HS')]), ['HS', 'College']);
  assert.deepEqual(skillsGrades([row(1, 'A', null)]), []);
  assert.equal(gradeLabel('ES'), 'Elementary');
  assert.equal(gradeLabel('Other'), 'Other');
});

test('skillsRows: a grade\'s rows with their place in it; teams tied on rank share it', () => {
  const rows = [row(1, 'A', 'MS'), row(2, 'B', 'ES'), row(3, 'C', 'MS'), row(3, 'D', 'MS'), row(5, 'E', 'MS')];
  assert.deepEqual(skillsRows(rows, null).map(r => [r.team.number, r.rank, r.place]),
    [['A', 1, 1], ['B', 2, 2], ['C', 3, 3], ['D', 3, 3], ['E', 5, 5]]);
  assert.deepEqual(skillsRows(rows, 'MS').map(r => [r.team.number, r.rank, r.place]),
    [['A', 1, 1], ['C', 3, 2], ['D', 3, 2], ['E', 5, 4]]);
  assert.deepEqual(skillsRows(rows, 'ES').map(r => r.place), [1]);
});

test('extrasPoll / extrasGap: until finished, at the server\'s max-age, never below minGap', () => {
  assert.equal(extrasPoll('live'), true);
  assert.equal(extrasPoll('upcoming'), true);
  assert.equal(extrasPoll('finished'), false);
  assert.equal(extrasPoll(undefined), false);
  assert.equal(extrasGap('finished', 3600, 0), null);
  assert.equal(extrasGap('live', 60, 0, 0, 0), 60_000);
  assert.equal(extrasGap('live', 60, 0, 300_000, 0), 300_000, 'a hidden tab asks every 5 min at most');
  assert.equal(extrasGap('live', 300, 0, 0, 0), 300_000);
  assert.equal(extrasGap('live', null, 0, 0, 0), 300_000, 'no max-age: 5 min');
  const g = extrasGap('live', 60, 0, 0, 0.5)!;
  assert.ok(g > 60_000 && g <= 70_000, 'plus up to 10 s so viewers spread out');
});
