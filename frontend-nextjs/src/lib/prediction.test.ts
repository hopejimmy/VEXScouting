// Unit tests for the VRC match prediction: `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allianceStats, predictMatch, type PredictionStats } from './prediction.ts';

const s = (strength: number, ccwm: string, skills: number): PredictionStats => ({ strength, ccwm, skills });

// The Q43 case reported from production: red has one unrated team.
const q43: Record<string, PredictionStats> = {
  '88518Z': s(16, '22.0', 80),
  '1430X': s(32, '17.6', 96),
  '7262T': s(26, '17.0', 236),
};

test('an unrated team counts as zero in every alliance average', () => {
  const red = allianceStats(['52521Z', '7262T'], q43);
  assert.deepEqual(red, { strength: 13, ccwm: '8.5', skills: 118, missing: 1 });
});

test('Q43: one strong partner no longer carries an unrated team', () => {
  const p = predictMatch(['52521Z', '7262T'], ['88518Z', '1430X'], q43);
  assert.equal(p.red.strength, 13);
  assert.equal(p.blue.strength, 24);
  assert.equal(Math.round(p.blueWinProb), 65);
  assert.equal(p.label, 'Blue Favored');
  assert.equal(p.blue.missing, 0);
});

test('all teams rated: plain averages', () => {
  const p = predictMatch(['88518Z', '1430X'], ['7262T'], q43);
  assert.equal(p.red.strength, 24);
  assert.equal(p.blue.strength, 26);
  assert.equal(p.label, 'Toss Up');
});

test('nobody rated: 50/50 toss up, both missing counted', () => {
  const p = predictMatch(['A'], ['B', 'C'], {});
  assert.equal(p.redWinProb, 50);
  assert.equal(p.label, 'Toss Up');
  assert.equal(p.red.missing, 1);
  assert.equal(p.blue.missing, 2);
  assert.equal(p.red.ccwm, '0.0');
});

test('empty alliance and a bad CCWM value do not produce NaN', () => {
  assert.deepEqual(allianceStats([], q43), { strength: 0, ccwm: '0.0', skills: 0, missing: 0 });
  const odd = allianceStats(['X'], { X: { strength: 10, ccwm: null, skills: 5 } });
  assert.equal(odd.ccwm, '0.0');
  const bad = allianceStats(['X'], { X: { strength: 10, ccwm: 'n/a', skills: 5 } });
  assert.equal(bad.ccwm, '0.0');
});

test('label thresholds', () => {
  const st = (r: number, b: number) => predictMatch(['R'], ['B'], { R: s(r, '0', 0), B: s(b, '0', 0) }).label;
  assert.equal(st(70, 30), 'Red Favored');
  assert.equal(st(80, 20), 'Red Dominant');
  assert.equal(st(30, 70), 'Blue Favored');
  assert.equal(st(20, 80), 'Blue Dominant');
  assert.equal(st(55, 45), 'Toss Up');
});
