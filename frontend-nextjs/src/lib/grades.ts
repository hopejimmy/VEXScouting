// World skills ranks are per grade: VEX IQ ranks Middle School and Elementary
// School teams separately, VRC ranks High School and Middle School teams
// separately, so every list has its own #1. A rank is only meaningful with its
// grade next to it.

export type Grade = 'High School' | 'Middle School' | 'Elementary School';

interface GradeInfo {
  short: string;
  label: string;
  badgeClass: string;
}

export const GRADE_INFO: Record<Grade, GradeInfo> = {
  'High School': { short: 'HS', label: 'High School', badgeClass: 'bg-green-100 text-green-700 border-green-300' },
  'Middle School': { short: 'MS', label: 'Middle School', badgeClass: 'bg-purple-100 text-purple-700 border-purple-300' },
  'Elementary School': { short: 'ES', label: 'Elementary School', badgeClass: 'bg-blue-100 text-blue-700 border-blue-300' },
};

/** Grades with their own world ranking in a program, in the order the VEX site lists them. */
export function gradesFor(matchType: string): Grade[] {
  if (matchType === 'VEXIQ') return ['Middle School', 'Elementary School'];
  if (matchType === 'VRC') return ['High School', 'Middle School'];
  return [];
}

export function gradeInfo(grade: string | null | undefined): GradeInfo | null {
  return grade && grade in GRADE_INFO ? GRADE_INFO[grade as Grade] : null;
}

/** "MS #12", "#12" when the grade is unknown, or "Unranked". */
export function rankLabel(rank: number | null | undefined, grade: string | null | undefined): string {
  if (rank == null) return 'Unranked';
  const info = gradeInfo(grade);
  return info ? `${info.short} #${rank}` : `#${rank}`;
}
