import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supportedPrograms, FALLBACK_PROGRAMS, SUPPORTED_MATCH_TYPES } from './programs.js';

// What RobotEvents returns today (prod /api/programs source, 2026-12)
const PROD = [
  { id: 1, name: 'VEX V5 Robotics Competition' },
  { id: 4, name: 'VEX U Robotics Competition' },
  { id: 41, name: 'VEX IQ Robotics Competition' },
  { id: 57, name: 'VEX AI Robotics Competition' },
  { id: 58, name: 'VEX AIR Drone Competition' },
];

test('only V5 and IQ, in RobotEvents order; VEX U, VEX AI and drones dropped', () => {
  assert.deepEqual(supportedPrograms(PROD), [
    { id: 1, name: 'VEX V5 Robotics Competition', code: 'VRC' },
    { id: 41, name: 'VEX IQ Robotics Competition', code: 'VEXIQ' },
  ]);
});

test('matched by id, so a renamed program keeps its code', () => {
  const renamed = [{ id: 1, name: 'V5 Robotics Competition' }, { id: 41, name: 'IQ Robotics Competition' }];
  assert.deepEqual(supportedPrograms(renamed).map(p => p.code), ['VRC', 'VEXIQ']);
});

test('missing or null names get the default name', () => {
  assert.deepEqual(supportedPrograms([{ id: 41, name: null }, { id: 1 }]).map(p => p.name),
    ['VEX IQ Robotics Competition', 'VEX V5 Robotics Competition']);
});

test('empty, unsupported-only or broken input falls back to V5 and IQ', () => {
  for (const input of [[], [{ id: 4, name: 'VEX U Robotics Competition' }], null, undefined, 'x', [null]]) {
    assert.deepEqual(supportedPrograms(input), FALLBACK_PROGRAMS);
  }
});

test('supported match types', () => {
  assert.deepEqual(SUPPORTED_MATCH_TYPES, ['VRC', 'VEXIQ']);
});
