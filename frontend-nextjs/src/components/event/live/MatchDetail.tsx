'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { MatchAnalysisCard } from '@/components/analysis/MatchAnalysisCard';
import { TierChip } from '@/components/team/TierChip';
import { useTeamPerformance } from '@/hooks/useTeamPerformance';
import { clock, isScored, matchLabel, playingTeams, type LiveMatch, type Program } from '@/lib/live';
import { TeamName, type TeamMarks } from './MatchRow';

export function MatchDetail({ match, program, marks, season, upcoming, close }: {
  match?: LiveMatch; program: Program; marks: TeamMarks; season?: string; upcoming: boolean; close: () => void;
}) {
  const vrc = program === 'VRC';
  const alliances = match?.alliances ?? [];
  const numbers = alliances.flatMap(a => a.teams.map(t => t.team.name.toUpperCase()));
  const { data, isLoading } = useTeamPerformance(vrc ? numbers : [], program, season);
  const stats = Object.fromEntries((data ?? []).map(p => [p.teamNumber.toUpperCase(), p]));
  const red = playingTeams(alliances, 'red');
  const blue = playingTeams(alliances, 'blue');
  const scored = match && isScored(match);
  const groups = vrc ? alliances : [{
    color: 'teamwork', teams: alliances.flatMap(a => a.teams), score: Math.max(0, ...alliances.map(a => a.score)),
  }];

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[94vw] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl bg-white p-4 shadow-xl sm:p-6">
          <Dialog.Close className="float-right rounded p-2 hover:bg-gray-100" aria-label="Close match details"><X size={18} /></Dialog.Close>
          <Dialog.Title className="text-lg font-bold">{match ? matchLabel(match) : 'Match unavailable'}</Dialog.Title>
          <Dialog.Description className="text-sm text-gray-600">
            {match ? [clock(match.started ?? match.scheduled), match.field, scored ? 'Final score' : match.started ? 'Started' : 'Scheduled'].filter(Boolean).join(' · ')
              : 'This match is not in the current division schedule.'}
          </Dialog.Description>
          {groups.map(a => (
            <section key={a.color} className="my-3">
              <h3 className={`flex justify-between rounded px-2 py-1 font-semibold capitalize ${a.color === 'red' ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-800'}`}>
                {a.color}{scored && <span>{a.score} pts</span>}
              </h3>
              {a.teams.map(({ team, sitting }) => {
                const p = stats[team.name.toUpperCase()];
                return (
                  <div key={team.name} className="flex flex-wrap items-center gap-2 px-1 py-2 text-sm">
                    <TeamName name={team.name} sitting={sitting} marks={marks} />
                    {sitting && <span>Sitting out</span>}
                    {vrc && <span className="ml-auto flex items-center gap-2">
                      {p ? <><TierChip tier={p.tier} />Strength {p.strength}</> : isLoading ? 'Loading…' : 'Unrated'}
                    </span>}
                  </div>
                );
              })}
            </section>
          ))}
          {vrc && upcoming && red.length > 0 && blue.length > 0 && [...red, ...blue].some(n => stats[n]) && (
            <MatchAnalysisCard redAlliance={red} blueAlliance={blue} performanceMap={stats} />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
