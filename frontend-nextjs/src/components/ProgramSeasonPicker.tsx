'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SKILLS_PROGRAMS, formatSeasonName, type SkillsProgram } from '@/lib/seasons';
import { newSeasonFallback, type SkillsSeason } from '@/hooks/useSkillsSeasons';

interface ProgramSeasonPickerProps {
  matchType: SkillsProgram;
  seasonId: number | undefined;
  seasons: SkillsSeason[] | undefined;
  onProgramChange: (program: SkillsProgram) => void;
  onSeasonChange: (seasonId: number) => void;
  className?: string;
}

/**
 * Program toggle (VEX IQ | VRC) and season select for the skills pages. While
 * the current season has just started, a notice offers the previous season.
 */
export function ProgramSeasonPicker({
  matchType,
  seasonId,
  seasons,
  onProgramChange,
  onSeasonChange,
  className = '',
}: ProgramSeasonPickerProps) {
  const fallback = newSeasonFallback(seasons, seasonId);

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

      {fallback && (
        <div
          role="status"
          className="basis-full flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-left text-sm text-amber-900"
        >
          <span>
            {formatSeasonName(fallback.current.name, fallback.current.seasonId)} has just started:
            only {fallback.current.teams.toLocaleString()} teams have skills scores so far.
          </span>
          <button
            type="button"
            onClick={() => onSeasonChange(fallback.previous.seasonId)}
            className="font-medium underline underline-offset-2 hover:text-amber-700"
          >
            View {formatSeasonName(fallback.previous.name, fallback.previous.seasonId)}
          </button>
        </div>
      )}
    </div>
  );
}
