'use client';

// The division's qualification standings on the Live tab, with rank movement
// since the previous rankings seen on this page (▲2 / ▼1).
// VRC: rank, team, W-L-T, WP / AP / SP, high score, matches left.
// VEX IQ: rank, team, average, matches played, high score, matches left.

import { HubNoteButton } from '@/components/scouting/HubNotes';
import { Star } from 'lucide-react';
import type { Program, StandingRow } from '@/lib/live';
import { TeamLink, type TeamMarks } from './MatchRow';

function Move({ move }: { move: number }) {
  if (!move) return null;
  return move > 0
    ? <span className="text-xs font-semibold text-green-600" role="img" aria-label={`up ${move}`}>▲{move}</span>
    : <span className="text-xs font-semibold text-red-600" role="img" aria-label={`down ${-move}`}>▼{-move}</span>;
}

const th = 'px-2 py-2 text-left text-xs font-medium uppercase tracking-wide text-gray-500';
const td = 'px-2 py-1.5 tabular-nums';

export function Standings({ rows, program, marks }: { rows: StandingRow[]; program: Program; marks: TeamMarks }) {
  const iq = program === 'VEXIQ';
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" aria-label="Standings">
        <thead className="border-b border-gray-200">
          <tr>
            <th className={th} scope="col">#</th>
            <th className={th} scope="col">Team</th>
            {iq ? (
              <>
                <th className={th} scope="col" title="Average score">Avg</th>
                <th className={th} scope="col" title="Matches played">Played</th>
              </>
            ) : (
              <>
                <th className={th} scope="col" title="Wins - losses - ties">W-L-T</th>
                <th className={th} scope="col" title="Win points">WP</th>
                <th className={th} scope="col" title="Autonomous points">AP</th>
                <th className={th} scope="col" title="Strength of schedule points">SP</th>
              </>
            )}
            <th className={th} scope="col" title="High score">High</th>
            <th className={th} scope="col" title="Qualification matches left">Left</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map(r => {
            const me = r.number === marks.followed;
            return (
              <tr key={r.number || r.rank} className={me ? 'bg-indigo-50' : undefined} data-team={r.number}>
                <td className={`${td} whitespace-nowrap`}>
                  <span className="font-semibold text-gray-900">{r.rank}</span> <Move move={r.move} />
                </td>
                <td className={`${td} whitespace-nowrap ${me ? 'font-bold text-indigo-800' : 'text-gray-900'}`}>
                  <span className="inline-flex items-center gap-0.5">
                    {marks.favorites.has(r.number) && <Star className="h-3 w-3 fill-amber-400 text-amber-400" role="img" aria-label="favorite" />}
                    <TeamLink team={r.number} marks={marks}>{r.team.name}</TeamLink>
                  </span>
                  <HubNoteButton number={r.number} />
                </td>
                {iq ? (
                  <>
                    <td className={td}>{Number(r.average_points ?? 0).toFixed(1)}</td>
                    <td className={td}>{r.played}</td>
                  </>
                ) : (
                  <>
                    <td className={`${td} whitespace-nowrap`}>{r.wins}-{r.losses}-{r.ties}</td>
                    <td className={td}>{r.wp}</td>
                    <td className={td}>{r.ap}</td>
                    <td className={td}>{r.sp}</td>
                  </>
                )}
                <td className={td}>{r.high_score}</td>
                <td className={`${td} text-gray-500`}>{r.left}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
