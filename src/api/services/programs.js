// The programs VEX Scouting supports, by RobotEvents program id. Ids, not names:
// RobotEvents renames programs (VRC -> V5RC branding), ids stay. VEX U (4),
// VEX AI (57), VEX AIR Drone (58)... are not supported.
export const SUPPORTED_PROGRAMS = { 1: 'VRC', 41: 'VEXIQ' };

export const SUPPORTED_MATCH_TYPES = Object.values(SUPPORTED_PROGRAMS);

// Served when RobotEvents can't be reached or returns nothing.
export const FALLBACK_PROGRAMS = [
  { id: 1, name: 'VEX V5 Robotics Competition', code: 'VRC' },
  { id: 41, name: 'VEX IQ Robotics Competition', code: 'VEXIQ' },
];

/** RobotEvents programs -> the supported ones as { id, name, code }, in RobotEvents order. */
export function supportedPrograms(programs) {
  const list = (Array.isArray(programs) ? programs : [])
    .filter(p => p && SUPPORTED_PROGRAMS[p.id])
    .map(p => ({ id: p.id, name: p.name || FALLBACK_PROGRAMS.find(f => f.id === p.id).name, code: SUPPORTED_PROGRAMS[p.id] }));
  return list.length ? list : FALLBACK_PROGRAMS;
}
