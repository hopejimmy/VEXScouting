'use client';

import { useQuery } from '@tanstack/react-query';
import { Radio } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

/** live part of GET /api/admin/re-cache/stats (services/live.js stats()). */
interface LiveStats {
  enabled: boolean;
  requests: number;
  notModified: number;
  notModifiedRatio: number | null;
  refreshes: number;
  refreshErrors: number;
  deferred: number;
  busy: number;
  slowFirst: number;
  stuck: number;
  clientLimited: number;
  watchLimited: number;
  full: number;
  unavailable: number;
  restored: number;
  saved: number;
  saveErrors: number;
  syncReused: number;
  divisions: number;
  watched: number;
  byTier: { hot: number; warm: number; cold: number; done: number };
  callsLastMinute: number;
  budgetPerMin: number;
  hotTtlMs: number;
  events: number;
  clients: number;
  finished: number;
  watchers: number;
  storeAttached: boolean;
}

interface ReCacheStats {
  client: { liveCalls: number; queued: { user: number; live: number; background: number }; pausedForMs: number; perMinute: number };
  live: LiveStats;
}

interface LiveResultsCardProps {
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
  enabled: boolean;
}

const n = (v: number | null | undefined) => (v ?? 0).toLocaleString();

function Stat({ label, value, hint, warn = false }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className="rounded border border-gray-200 px-3 py-2" title={hint}>
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${warn ? 'text-red-700' : 'text-gray-900'}`}>{value}</div>
    </div>
  );
}

/**
 * Live results (GET /api/events/:id/live): divisions being watched, VEX API
 * calls against the live budget, how often polls are answered without a body,
 * and the limits that refused requests. Counts are since the server started.
 */
export function LiveResultsCard({ authFetch, enabled }: LiveResultsCardProps) {
  const statsQuery = useQuery<ReCacheStats>({
    queryKey: ['admin-re-cache-stats'],
    queryFn: async () => {
      const res = await authFetch('/api/admin/re-cache/stats');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Failed to load live results stats');
      return body;
    },
    enabled,
    refetchInterval: 15000,
  });

  const s = statsQuery.data?.live;
  const q = statsQuery.data?.client;
  const refused = s ? s.busy + s.slowFirst + s.clientLimited + s.watchLimited + s.full + s.unavailable : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <Radio className="w-5 h-5 text-gray-500" />
          Live results
          {s && (s.enabled
            ? <Badge className="bg-green-100 text-green-700 border-green-200">On</Badge>
            : <Badge className="bg-gray-100 text-gray-600 border-gray-200">Off (LIVE_API=off)</Badge>)}
        </CardTitle>
        <p className="text-sm text-gray-500">
          Matches and rankings of the divisions people are watching, refreshed from the VEX API every minute while
          matches are played (5 min on a quiet event day, 30 min otherwise). Calls depend on the divisions watched,
          not on the number of viewers. Counts are since the server started.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {statsQuery.error && <p className="text-sm text-red-700">{(statsQuery.error as Error).message}</p>}
        {s && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Stat label="Divisions watched" value={n(s.watched)}
              hint="Asked for in the last 3 minutes; only these are refreshed" />
            <Stat label="Hot / warm / cold / done" value={`${s.byTier.hot} / ${s.byTier.warm} / ${s.byTier.cold} / ${s.byTier.done}`}
              hint="Hot: a match on or near the field, refreshed every minute (or slower when the budget can't cover them all)" />
            <Stat label="VEX calls last minute" value={`${s.callsLastMinute} / ${s.budgetPerMin}`}
              warn={s.callsLastMinute > s.budgetPerMin} hint="Live calls against the live budget (LIVE_RE_BUDGET)" />
            <Stat label="Hot refresh every" value={`${Math.round(s.hotTtlMs / 1000)} s`}
              warn={s.hotTtlMs > 60000} hint="Stretches past 60 s when there are more hot divisions than the budget allows" />
            <Stat label="Requests" value={n(s.requests)} />
            <Stat label="Answered 304" value={s.notModifiedRatio == null ? '—' : `${Math.round(s.notModifiedRatio * 100)}%`}
              hint="Polls that already had the latest copy (no body sent)" />
            <Stat label="Refreshes" value={n(s.refreshes)} />
            <Stat label="Refresh errors" value={n(s.refreshErrors)} warn={s.refreshErrors > 0}
              hint={`Including ${s.stuck} given up after a minute without an answer; the old copy stays served`} />
            <Stat label="Refused (try again)" value={n(refused)} warn={refused > 0}
              hint={`Busy ${s.busy} · slow first copy ${s.slowFirst} · first copy failed, waiting to retry ${s.unavailable} · client opened too many new divisions ${s.clientLimited} · client watching too many ${s.watchLimited} · every slot watched ${s.full}`} />
            <Stat label="Waiting for budget" value={n(s.deferred)}
              hint="Refreshes put off because the live budget was used up (they run on a later tick)" />
            <Stat label="In memory" value={`${n(s.divisions)} + ${n(s.finished)} finished`}
              hint="Live divisions (unwatched ones forgotten after 30 min) + finished events' divisions (least recently asked dropped)" />
            <Stat label="Clients" value={n(s.watchers)} hint="Clients (IP, IPv6 /64) watching a live event's division (asked in the last 3 minutes; at most 5,000 tracked)" />
            <Stat label="Saved / loaded at start" value={`${n(s.saved)} / ${n(s.restored)}`} warn={s.saveErrors > 0}
              hint={s.storeAttached
                ? `Watched divisions' changed copies saved every 5 min; a deploy loads the ones saved in the last 30 min${s.saveErrors ? ` (${s.saveErrors} saves failed)` : ''}`
                : 'Not saved (no database attached)'} />
            <Stat label="Reused by event sync" value={n(s.syncReused)}
              hint="Divisions the background sync didn't fetch because live results had a copy from the last 5 minutes" />
            {q && (
              <>
                <Stat label="Live calls queued" value={n(q.queued.live)} warn={q.queued.live > 10}
                  hint={`Waiting for the VEX API quota (${q.perMinute}/min, shared with pages ${q.queued.user} and background ${q.queued.background})`} />
                <Stat label="Quota paused" value={q.pausedForMs > 0 ? `${Math.ceil(q.pausedForMs / 1000)} s` : 'No'} warn={q.pausedForMs > 0}
                  hint="The VEX API answered 429; every call waits" />
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
