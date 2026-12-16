'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarSync, Download, Loader2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatSeasonName, type SkillsProgram } from '@/lib/seasons';

interface EventSyncSeason {
  program: SkillsProgram;
  seasonId: number;
  listSyncedAt: string | null;
  listError: string | null;
  events: number;
  teamsSynced: number;
  final: number;
  failing: number;
  lastSyncedAt: string | null;
  /** Whether pages already read this season's team events / awards from our database. */
  readsLocal?: { teams: boolean; awards: boolean };
}

interface EventSyncStatus {
  enabled: boolean;
  running: boolean;
  budgetPerTick: number;
  tickSeconds: number;
  ticks: number;
  lastTick: {
    startedAt: string;
    finishedAt: string | null;
    calls: number;
    lists: number;
    events: number;
    errors: number;
    /** Live divisions taken from the live results instead of fetched. */
    liveReused?: number;
    stoppedBy: 'done' | 'budget' | 'error';
    error: string | null;
  } | null;
  seasons: EventSyncSeason[];
  teamRows: number;
  awardRows: number;
  readsEnabled?: boolean;
}

function readsLabel(s: EventSyncSeason, readsEnabled: boolean | undefined): string {
  if (readsEnabled === false) return 'Off';
  if (s.readsLocal?.teams && s.readsLocal?.awards) return 'Yes';
  if (s.readsLocal?.teams) return 'Events only';
  return 'Not yet';
}

interface EventSyncCardProps {
  program: SkillsProgram;
  /** Seasons of the program (id and name), newest first. */
  seasons: { seasonId: number; name: string | null }[];
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
  enabled: boolean;
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const STOPPED_BY = {
  done: 'nothing left to do',
  budget: 'call budget used up',
  error: 'stopped by an error',
};

/**
 * Background event sync (performance phase 2): progress per season, the last
 * round, and a button to also mirror an earlier season.
 */
export function EventSyncCard({ program, seasons, authFetch, enabled }: EventSyncCardProps) {
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [adding, setAdding] = useState<number | null>(null);

  const statusQuery = useQuery<EventSyncStatus>({
    queryKey: ['admin-event-sync-status'],
    queryFn: async () => {
      const res = await authFetch('/api/admin/event-sync/status');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Failed to load event sync status');
      return body;
    },
    enabled,
    refetchInterval: 15000,
  });

  const status = statusQuery.data;
  const tracked = (status?.seasons ?? []).filter(s => s.program === program);
  const trackedIds = new Set(tracked.map(s => s.seasonId));
  // The three latest seasons not synced yet (older ones are rarely looked at)
  const untracked = seasons.filter(s => !trackedIds.has(s.seasonId)).slice(0, 3);
  const nameOf = (seasonId: number) => formatSeasonName(seasons.find(s => s.seasonId === seasonId)?.name, seasonId);

  const addSeason = async (seasonId: number) => {
    setAdding(seasonId);
    setMessage(null);
    try {
      const res = await authFetch('/api/admin/event-sync/seasons', {
        method: 'POST',
        body: JSON.stringify({ matchType: program, seasonId }),
      });
      const body = await res.json();
      setMessage(res.ok ? { kind: 'info', text: body.message } : { kind: 'error', text: body.error || `Request failed (${res.status})` });
      await statusQuery.refetch();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      setAdding(null);
    }
  };

  const tick = status?.lastTick;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <CalendarSync className="w-5 h-5 text-gray-500" />
          Event sync
          {status && (
            status.running
              ? <Badge className="bg-blue-100 text-blue-700 border-blue-200"><Loader2 className="w-3 h-3 mr-1 animate-spin" />Running</Badge>
              : status.enabled
                ? <Badge className="bg-green-100 text-green-700 border-green-200">On</Badge>
                : <Badge className="bg-gray-100 text-gray-600 border-gray-200">Off</Badge>
          )}
        </CardTitle>
        <p className="text-sm text-gray-500">
          Copies every event of the current seasons into our database in the background: teams, rankings,
          matches and awards. Each round runs once a minute and makes at most {status?.budgetPerTick ?? 60} VEX API
          calls, after page requests. Finished events are synced once; live events every 15 minutes.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {message && (
          <div className={`p-3 rounded text-sm ${message.kind === 'error' ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-800'}`}>
            {message.text}
          </div>
        )}
        {statusQuery.error && <p className="text-sm text-red-700">{(statusQuery.error as Error).message}</p>}

        {status && (
          <p className="text-sm text-gray-600">
            {tick
              ? <>Last round {formatDateTime(tick.finishedAt)}: {tick.calls} API calls, {tick.events} events
                  {tick.lists > 0 && `, ${tick.lists} season lists`}
                  {(tick.liveReused ?? 0) > 0 && `, ${tick.liveReused} divisions from live results`}
                  {tick.errors > 0 && <span className="text-red-700">, {tick.errors} failed</span>} ({STOPPED_BY[tick.stoppedBy]}
                  {tick.error && `: ${tick.error}`}).</>
              : 'No round has run yet since the server started.'}
            {' '}Stored: {status.teamRows.toLocaleString()} event teams, {status.awardRows.toLocaleString()} award winners.
          </p>
        )}

        {tracked.length > 0 && (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-500">
                <th className="py-2 pr-4 font-medium">Season</th>
                <th className="py-2 pr-4 font-medium text-right">Events</th>
                <th className="py-2 pr-4 font-medium text-right">Teams synced</th>
                <th className="py-2 pr-4 font-medium text-right">Final</th>
                <th className="py-2 pr-4 font-medium text-right">Failing</th>
                <th className="py-2 pr-4 font-medium">Last synced</th>
                <th className="py-2 font-medium" title="Team pages read this season's events and awards from our database once every event is synced">
                  Pages read locally
                </th>
              </tr>
            </thead>
            <tbody>
              {tracked.map(s => (
                <tr key={s.seasonId} className="border-b border-gray-100">
                  <td className="py-2 pr-4">
                    <span className="font-medium text-gray-900">{nameOf(s.seasonId)}</span>
                    <span className="ml-2 text-gray-400">#{s.seasonId}</span>
                    {s.listError && <p className="text-xs text-red-700">Event list failed: {s.listError}</p>}
                    {!s.listSyncedAt && !s.listError && <p className="text-xs text-gray-500">Waiting for the first round…</p>}
                  </td>
                  <td className="py-2 pr-4 text-right tabular-nums">{s.events.toLocaleString()}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">
                    {s.teamsSynced.toLocaleString()}
                    {s.events > 0 && <span className="text-gray-400"> ({Math.floor((s.teamsSynced / s.events) * 100)}%)</span>}
                  </td>
                  <td className="py-2 pr-4 text-right tabular-nums">{s.final.toLocaleString()}</td>
                  <td className={`py-2 pr-4 text-right tabular-nums ${s.failing ? 'text-red-700' : ''}`}>{s.failing}</td>
                  <td className="py-2 pr-4 text-gray-600">{formatDateTime(s.lastSyncedAt)}</td>
                  <td className={`py-2 ${readsLabel(s, status?.readsEnabled) === 'Yes' ? 'text-green-700 font-medium' : 'text-gray-500'}`}>
                    {readsLabel(s, status?.readsEnabled)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {untracked.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">Earlier seasons</h3>
            <p className="text-sm text-gray-500 mb-2">
              Not synced in the background; their pages fetch from the VEX API when first opened. Syncing a season
              copies all of its events once (about 4 API calls per event).
            </p>
            <ul className="flex flex-wrap gap-2">
              {untracked.map(s => (
                <li key={s.seasonId}>
                  <Button size="sm" variant="outline" disabled={!enabled || adding != null} onClick={() => addSeason(s.seasonId)}>
                    {adding === s.seasonId ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Download className="w-4 h-4 mr-1" />}
                    Sync events: {formatSeasonName(s.name, s.seasonId)}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
