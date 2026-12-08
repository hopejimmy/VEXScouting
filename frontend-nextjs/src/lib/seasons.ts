// Programs and seasons for the skills pickers.
import type { Team } from '@/types/skills';

export type SkillsProgram = 'VEXIQ' | 'VRC';

export const SKILLS_PROGRAMS: { value: SkillsProgram; label: string }[] = [
  { value: 'VEXIQ', label: 'VEX IQ' },
  { value: 'VRC', label: 'VRC' },
];

export const DEFAULT_PROGRAM: SkillsProgram = 'VEXIQ';

export function isSkillsProgram(value: unknown): value is SkillsProgram {
  return value === 'VEXIQ' || value === 'VRC';
}

export function programLabel(matchType: string): string {
  return SKILLS_PROGRAMS.find(p => p.value === matchType)?.label ?? matchType;
}

/**
 * Short season label: "VEX IQ Robotics Competition 2025-2026: Mix & Match"
 * becomes "2025-26 Mix & Match". Falls back to the full name, then "Season <id>".
 */
export function formatSeasonName(name?: string | null, id?: number | string | null): string {
  if (name) {
    const m = name.match(/(\d{4})-(\d{4}):\s*(.+)$/);
    return m ? `${m[1]}-${m[2].slice(2)} ${m[3]}` : name;
  }
  return id != null && id !== '' ? `Season ${id}` : '';
}

/**
 * A saved team (favorites / compare snapshot in localStorage) with its skills
 * stats removed. Snapshots are only good for identity: their stats are from
 * whenever the team was saved, so they are never shown as a season's stats.
 */
export function identityOnly(team: Team): Team {
  return {
    ...team,
    grade: null,
    rank: null,
    score: null,
    autonomousSkills: null,
    driverSkills: null,
    highestAutonomousSkills: null,
    highestDriverSkills: null,
    highestAutonomousTimestamp: null,
    highestDriverTimestamp: null,
    highestAutonomousStopTime: null,
    highestDriverStopTime: null,
    lastUpdated: undefined,
  };
}

/** The program to show by default for a saved list: VEX IQ unless the list only has VRC teams. */
export function defaultProgramFor(teams: { matchType: string }[]): SkillsProgram {
  return teams.some(t => t.matchType === 'VRC') && !teams.some(t => t.matchType === 'VEXIQ') ? 'VRC' : DEFAULT_PROGRAM;
}
