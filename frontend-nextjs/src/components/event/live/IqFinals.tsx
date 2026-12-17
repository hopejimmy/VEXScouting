'use client';

// VEX IQ finals on the Live tab: each pair plays one match, the best score wins.
// Played pairs by place, then the pairs still to play in order of play.

import { Card, CardContent } from '@/components/ui/card';
import { clock, matchKey, rankMap, type LiveRanking } from '@/lib/live';
import { ordinal, rowKey, type FinalsRow, type IqFinals } from '@/lib/iqFinals';
import { TeamName, type TeamMarks } from './MatchRow';

export function IqFinalsBoard({ finals, rankings, marks }: { finals: IqFinals; rankings: readonly LiveRanking[]; marks: TeamMarks }) {
  const ranks = rankMap(rankings);
  const played = finals.rows.filter(r => r.played).sort((a, b) => (a.place ?? 0) - (b.place ?? 0) || a.matches[0].matchnum - b.matches[0].matchnum);
  const mine = (r: FinalsRow) => !!marks.followed && r.teams.some(t => t.toUpperCase() === marks.followed);
  const pair = (r: FinalsRow) => (
    <span className="flex flex-wrap items-center gap-x-2">
      {r.teams.map(t => (
        <span key={t} className="inline-flex items-center gap-1">
          <TeamName name={t} marks={marks} />
          {ranks.get(t.toUpperCase()) != null && <span className="text-xs text-gray-500">(#{ranks.get(t.toUpperCase())})</span>}
        </span>
      ))}
    </span>
  );
  return (
    <Card className="py-0" data-testid="live-iq-finals">
      <CardContent className="p-4">
        <h3 className="text-sm font-semibold text-gray-900">Finals</h3>
        <p className="mb-2 text-xs text-gray-500">
          Each pair plays one match and the best score wins. Pairs play from the lowest qualification ranks up; qualification rank in brackets.
        </p>
        <table className="w-full text-sm" aria-label="Finals">
          <thead>
            <tr className="border-b border-gray-200 text-left text-xs text-gray-500">
              <th scope="col" className="w-12 py-1.5 font-medium">Place</th>
              <th scope="col" className="py-1.5 font-medium">Pair</th>
              <th scope="col" className="w-20 py-1.5 text-right font-medium">Score</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {played.map(r => (
              <tr key={rowKey(r)} className={mine(r) ? 'bg-indigo-50' : undefined} data-testid="live-iq-row" data-place={r.place ?? ''}>
                <td className={`py-1.5 tabular-nums ${r.place === 1 ? 'font-semibold text-amber-700' : 'text-gray-700'}`}>{r.place ? ordinal(r.place) : ''}</td>
                <td className="py-1.5">{pair(r)}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums text-gray-900">
                  {r.score}
                  {r.replays.length > 0 && <span className="block text-xs font-normal text-gray-500">replay {r.replays.join(', ')}</span>}
                </td>
              </tr>
            ))}
            {finals.upcoming.map(({ row: r, match, replay }, i) => {
              const t = clock(match.scheduled);
              return (
                <tr key={matchKey(match)} className={mine(r) ? 'bg-indigo-50' : undefined} data-testid="live-iq-row" data-place="">
                  <td className="py-1.5 text-xs text-gray-500">{i === 0 ? 'Next' : ''}</td>
                  <td className="py-1.5">{pair(r)}{replay && <span className="text-xs text-gray-500"> · replay for the tie</span>}</td>
                  <td className="py-1.5 text-right text-xs text-gray-500">{t || `Match ${match.matchnum}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
