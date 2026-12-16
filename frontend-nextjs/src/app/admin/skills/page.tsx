'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle, Circle, Clock, Download, Loader2, MinusCircle, RefreshCw, XCircle } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import ProtectedRoute from '@/components/auth/ProtectedRoute';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { SKILLS_PROGRAMS, formatSeasonName, programLabel, type SkillsProgram } from '@/lib/seasons';
import { EventSyncCard } from '@/components/admin/EventSyncCard';
import { LiveResultsCard } from '@/components/admin/LiveResultsCard';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

interface AdminSeason {
  seasonId: number;
  name: string | null;
  start: string | null;
  teams: number;
  lastUpdated: string | null;
  isCurrent: boolean;
}

interface AdminSeasonsResponse {
  matchType: SkillsProgram;
  currentSeasonId: number | null;
  seasons: AdminSeason[];
  vexSeasonsError: string | null;
}

interface JobStep {
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  records: number;
  error?: string;
}

interface Job {
  id: number;
  type: 'daily' | 'season' | 'grade-backfill';
  matchType?: SkillsProgram;
  seasonId?: number;
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  durationSec?: number;
  steps: JobStep[];
  error: string | null;
}

interface JobState {
  current: Job | null;
  history: Job[];
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function jobTitle(job: Job): string {
  if (job.type === 'daily') return 'Daily refresh (current VRC and VEX IQ seasons)';
  if (job.type === 'grade-backfill') return 'Grade backfill (seasons stored before grades were kept)';
  return `${programLabel(job.matchType ?? '')} season ${job.seasonId}`;
}

function StepIcon({ status }: { status: JobStep['status'] }) {
  switch (status) {
    case 'running': return <Loader2 className="w-4 h-4 animate-spin text-blue-600" />;
    case 'done': return <CheckCircle className="w-4 h-4 text-green-600" />;
    case 'failed': return <XCircle className="w-4 h-4 text-red-600" />;
    case 'skipped': return <MinusCircle className="w-4 h-4 text-amber-500" />;
    default: return <Circle className="w-4 h-4 text-gray-300" />;
  }
}

function JobSteps({ steps }: { steps: JobStep[] }) {
  return (
    <ul className="space-y-1.5">
      {steps.map((step, i) => (
        <li key={i} className="flex items-center gap-2 text-sm">
          <StepIcon status={step.status} />
          <span className="text-gray-800">{step.label}</span>
          {step.status === 'done' && <span className="text-gray-500">— {step.records.toLocaleString()}</span>}
          {step.error && <span className="text-gray-500">({step.error})</span>}
        </li>
      ))}
    </ul>
  );
}

function SkillsDataContent() {
  const router = useRouter();
  const { token } = useAuth();
  const [program, setProgram] = useState<SkillsProgram>('VEXIQ');
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [starting, setStarting] = useState(false);

  const authFetch = (path: string, init?: RequestInit) =>
    fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: { ...(init?.headers || {}), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });

  const seasonsQuery = useQuery<AdminSeasonsResponse>({
    queryKey: ['admin-skills-seasons', program],
    queryFn: async () => {
      const res = await authFetch(`/api/admin/skills/seasons?matchType=${program}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Failed to load seasons');
      return body;
    },
    enabled: !!token,
  });

  // Poll every 3 s while a job runs
  const statusQuery = useQuery<JobState>({
    queryKey: ['admin-skills-status'],
    queryFn: async () => {
      const res = await authFetch('/api/admin/skills-refresh/status');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Failed to load status');
      return body;
    },
    enabled: !!token,
    refetchInterval: query => (query.state.data?.current ? 3000 : false),
  });

  const current = statusQuery.data?.current ?? null;
  const running = !!current || starting;

  // When a job finishes, reload the season counts
  const lastJobId = useRef<number | null>(null);
  const refetchSeasons = seasonsQuery.refetch;
  useEffect(() => {
    if (lastJobId.current != null && !current) refetchSeasons();
    lastJobId.current = current?.id ?? null;
  }, [current, refetchSeasons]);

  const start = async (path: string, body: object) => {
    setStarting(true);
    setMessage(null);
    try {
      const res = await authFetch(path, { method: 'POST', body: JSON.stringify(body) });
      const result = await res.json();
      if (!res.ok) {
        setMessage({ kind: 'error', text: result.error || `Request failed (${res.status})` });
      } else {
        setMessage({ kind: 'info', text: result.message });
      }
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      await statusQuery.refetch();
      setStarting(false);
    }
  };

  const seasonName = (seasonId?: number) => {
    const s = seasonsQuery.data?.seasons.find(x => x.seasonId === seasonId);
    return formatSeasonName(s?.name, seasonId);
  };

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
      <div>
        <Button
          variant="ghost"
          className="mb-2 pl-0 hover:bg-transparent hover:text-blue-600"
          onClick={() => router.push('/admin')}
        >
          <ArrowLeft className="w-4 h-4 mr-2" /> Back to Admin
        </Button>
        <h1 className="text-3xl font-bold text-gray-900">Skills Data</h1>
        <p className="text-gray-500">
          World skills standings per season, loaded from the VEX events site. Load an earlier season, re-sync one
          to repair it, or run the daily refresh now. Only one job runs at a time.
        </p>
      </div>

      {message && (
        <div className={`p-3 rounded text-sm ${message.kind === 'error' ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-800'}`}>
          {message.text}
        </div>
      )}

      {/* Status */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {current ? <Loader2 className="w-5 h-5 animate-spin text-blue-600" /> : <Clock className="w-5 h-5 text-gray-500" />}
            {current ? `Running: ${jobTitle(current)}` : 'No job running'}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {current && (
            <div>
              <p className="text-sm text-gray-500 mb-2">Started {formatDateTime(current.startedAt)}</p>
              <JobSteps steps={current.steps} />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => start('/api/admin/skills-refresh/trigger', {})} disabled={running || !token}>
              <RefreshCw className="w-4 h-4 mr-2" /> Run daily refresh now
            </Button>
            <span className="text-sm text-gray-500">
              Re-syncs the current VRC and VEX IQ seasons. Also runs every day at 03:00 UTC.
            </span>
          </div>

          {statusQuery.data && statusQuery.data.history.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-gray-700 mb-2">Recent jobs (since the server last started)</h3>
              <ul className="divide-y divide-gray-100 border border-gray-100 rounded">
                {statusQuery.data.history.map(job => (
                  <li key={job.id} className="p-3">
                    <details>
                      <summary className="flex flex-wrap items-center gap-2 cursor-pointer text-sm">
                        <Badge className={job.status === 'done' ? 'bg-green-100 text-green-700 border-green-200' : 'bg-red-100 text-red-700 border-red-200'}>
                          {job.status === 'done' ? 'Done' : 'Failed'}
                        </Badge>
                        <span className="font-medium text-gray-900">{jobTitle(job)}</span>
                        <span className="text-gray-500">
                          {formatDateTime(job.finishedAt)} · {job.durationSec ?? '—'}s
                        </span>
                      </summary>
                      <div className="mt-2 pl-1">
                        {job.error && <p className="text-sm text-red-700 mb-1">{job.error}</p>}
                        <JobSteps steps={job.steps} />
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {statusQuery.error && <p className="text-sm text-red-700">{(statusQuery.error as Error).message}</p>}
        </CardContent>
      </Card>

      {/* Seasons */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>Seasons</CardTitle>
            <div className="inline-flex rounded-lg border border-gray-300 bg-white p-0.5" role="group" aria-label="Program">
              {SKILLS_PROGRAMS.map(p => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => setProgram(p.value)}
                  aria-pressed={p.value === program}
                  className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
                    p.value === program ? 'bg-blue-600 text-white shadow-sm' : 'text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {seasonsQuery.isLoading && <p className="text-sm text-gray-500">Loading seasons…</p>}
          {seasonsQuery.error && <p className="text-sm text-red-700">{(seasonsQuery.error as Error).message}</p>}
          {seasonsQuery.data?.vexSeasonsError && (
            <p className="text-sm text-amber-700 mb-3">
              Could not load the season list from the VEX API ({seasonsQuery.data.vexSeasonsError}); showing seasons that already have data.
            </p>
          )}
          {seasonsQuery.data && (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-left text-gray-500">
                  <th className="py-2 pr-4 font-medium">Season</th>
                  <th className="py-2 pr-4 font-medium text-right">Teams</th>
                  <th className="py-2 pr-4 font-medium">Last synced</th>
                  <th className="py-2 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {seasonsQuery.data.seasons.map(season => {
                  const isRunningThis = current?.type === 'season' && current.matchType === program && current.seasonId === season.seasonId;
                  return (
                    <tr key={season.seasonId} className="border-b border-gray-100">
                      <td className="py-2 pr-4">
                        <span className="font-medium text-gray-900">{formatSeasonName(season.name, season.seasonId)}</span>
                        <span className="ml-2 text-gray-400">#{season.seasonId}</span>
                        {season.isCurrent && <Badge className="ml-2 bg-blue-100 text-blue-700 border-blue-200">Current</Badge>}
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">{season.teams.toLocaleString()}</td>
                      <td className="py-2 pr-4 text-gray-600">{formatDateTime(season.lastUpdated)}</td>
                      <td className="py-2 text-right">
                        <Button
                          size="sm"
                          variant={season.teams === 0 ? 'default' : 'outline'}
                          disabled={running || !token}
                          onClick={() => start('/api/admin/skills/sync', { matchType: program, seasonId: season.seasonId })}
                          title={season.teams === 0
                            ? `Load ${seasonName(season.seasonId)} from the VEX events site`
                            : `Fetch ${seasonName(season.seasonId)} again; teams no longer listed are removed`}
                        >
                          {isRunningThis ? <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                            : season.teams === 0 ? <Download className="w-4 h-4 mr-1" /> : <RefreshCw className="w-4 h-4 mr-1" />}
                          {season.teams === 0 ? 'Load' : 'Re-sync'}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* Background event sync (follows the program chosen above) */}
      <EventSyncCard
        program={program}
        seasons={seasonsQuery.data?.seasons ?? []}
        authFetch={authFetch}
        enabled={!!token}
      />

      {/* Live results (GET /api/events/:id/live) */}
      <LiveResultsCard authFetch={authFetch} enabled={!!token} />
    </div>
  );
}

export default function SkillsDataPage() {
  return (
    <ProtectedRoute requiredPermission="admin:access">
      <SkillsDataContent />
    </ProtectedRoute>
  );
}
