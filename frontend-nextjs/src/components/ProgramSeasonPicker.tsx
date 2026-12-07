'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SKILLS_PROGRAMS, formatSeasonName, type SkillsProgram } from '@/lib/seasons';
import type { SkillsSeason } from '@/hooks/useSkillsSeasons';

interface ProgramSeasonPickerProps {
  matchType: SkillsProgram;
  seasonId: number | undefined;
  seasons: SkillsSeason[] | undefined;
  onProgramChange: (program: SkillsProgram) => void;
  onSeasonChange: (seasonId: number) => void;
  className?: string;
}

/** Program toggle (VEX IQ | VRC) and season select for the skills pages. */
export function ProgramSeasonPicker({
  matchType,
  seasonId,
  seasons,
  onProgramChange,
  onSeasonChange,
  className = '',
}: ProgramSeasonPickerProps) {
  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`}>
      <div className="inline-flex rounded-lg border border-gray-300 bg-white p-0.5" role="group" aria-label="Program">
        {SKILLS_PROGRAMS.map(program => (
          <button
            key={program.value}
            type="button"
            onClick={() => program.value !== matchType && onProgramChange(program.value)}
            aria-pressed={program.value === matchType}
            className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
              program.value === matchType
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
          >
            {program.label}
          </button>
        ))}
      </div>

      <Select
        value={seasonId != null ? String(seasonId) : undefined}
        onValueChange={value => {
          // Radix Select can report '' while its options are still loading
          if (value) onSeasonChange(Number(value));
        }}
        disabled={!seasons}
      >
        <SelectTrigger className="w-[240px] bg-white" aria-label="Season">
          <SelectValue placeholder={seasons ? 'Select a season' : 'Loading seasons…'} />
        </SelectTrigger>
        <SelectContent>
          {seasons?.map(season => (
            <SelectItem key={season.seasonId} value={String(season.seasonId)}>
              {formatSeasonName(season.name, season.seasonId)}
              {season.isCurrent ? ' (current)' : ''}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
