import { useQuery, type QueryState } from '@tanstack/react-query';
import { polls, pollGap, retryDelay, retryable, type LiveDivision } from '@/lib/live';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

/** The Live tab can be turned off at build time (NEXT_PUBLIC_LIVE_PAGE=off): the hub goes back to its other tabs. */
export const LIVE_PAGE_ON = process.env.NEXT_PUBLIC_LIVE_PAGE !== 'off';

export interface LiveResult {
  data: LiveDivision;
  /** When the server last asked RobotEvents (X-Checked-At), ms */
  checkedAt: number;
  /** When to poll again (local clock), ms; null: never (finished event) */
  pollAt: number | null;
}

export class LiveLoadError extends Error {
  /** status 0: the server couldn't be reached */
  constructor(message: string, readonly status: number, readonly retryAfter: number | null) { super(message); }
}

/** Whether polling goes on after this error (offline, 429, 5xx, an unreadable answer); 400 / 404 stop it. */
export const willRetry = (err: unknown) => !(err instanceof LiveLoadError) || retryable(err.status);

type State = QueryState<LiveResult, LiveLoadError>;

/**
 * When to fetch next (local clock, ms), or null for never: after an error,
 * its back-off (Retry-After, else 30 s doubling up to 5 min); with results,
 * when the server's copy expires; with neither, now.
 */
export function nextFetchAt(s: State): number | null {
  if (s.status === 'error' && s.error) {
    if (!willRetry(s.error)) return null;
    const ra = s.error instanceof LiveLoadError ? s.error.retryAfter : null;
    return s.errorUpdatedAt + retryDelay(s.fetchFailureCount, ra, s.errorUpdatedAt);
  }
  if (!s.data) return 0;
  return s.data.pollAt;
}

const dueNow = (s: State) => {
  const at = nextFetchAt(s);
  return at != null && Date.now() >= at;
};

/**
 * One division's live results, polled until the event is finished, each time
 * the server's copy expires (Cache-Control max-age, so the viewer's clock
 * doesn't matter) plus 0–10 s; never in a hidden browser tab; on return to the
 * tab, on mount and on a division switch only when a fetch is due. The
 * browser's cache revalidates each poll with the ETag (304, no body; the
 * browser adds If-None-Match itself, so no CORS preflight). Failures back off
 * (Retry-After, else 30 s doubling to 5 min) and the last results stay on
 * screen; only 400 / 404 stop polling.
 */
export function useLiveDivision(eventId: string, divisionId: number | null, enabled = true) {
  return useQuery<LiveResult, LiveLoadError>({
    queryKey: ['live', eventId, divisionId],
    enabled: enabled && divisionId != null,
    queryFn: async ({ signal }) => {
      let res: Response;
      try {
        res = await fetch(`${API_BASE_URL}/api/events/${encodeURIComponent(eventId)}/live?division=${divisionId}`,
          { signal, cache: 'no-cache' });
      } catch (err) {
        if (signal.aborted) throw err;
        throw new LiveLoadError('Could not reach the server', 0, null);
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const ra = Number(res.headers.get('Retry-After'));
        throw new LiveLoadError(body?.error || 'Could not load live results', res.status,
          res.headers.has('Retry-After') && Number.isFinite(ra) ? ra : null);
      }
      let data: LiveDivision;
      try {
        data = (await res.json()) as LiveDivision;
      } catch {
        throw new LiveLoadError('Could not read the live results', 500, null);
      }
      const now = Date.now();
      const checked = Date.parse(res.headers.get('X-Checked-At') ?? '');
      const next = Date.parse(res.headers.get('X-Next-Update-At') ?? '');
      const maxAge = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') ?? '')?.[1];
      // The jitter is drawn once per answer, so re-renders don't move the next poll
      const gap = polls(data.tier) ? pollGap(maxAge != null ? Number(maxAge) : null, Number.isFinite(next) ? next : null, now) : null;
      return { data, checkedAt: Number.isFinite(checked) ? checked : now, pollAt: gap == null ? null : now + gap };
    },
    retry: false,
    retryOnMount: false,   // a refused first copy waits for its back-off, also when the tab is shown again
    // Fresh until the next fetch is due: a division switched back to, a remount or a return to
    // the browser tab fetches only then; filter changes never do
    staleTime: (q) => {
      const at = nextFetchAt(q.state);
      return at == null ? Infinity : Math.max(0, at - q.state.dataUpdatedAt);
    },
    gcTime: 30 * 60_000,
    refetchOnMount: (q) => (dueNow(q.state) ? 'always' : false),
    refetchOnWindowFocus: (q) => (dueNow(q.state) ? 'always' : false),
    refetchOnReconnect: (q) => (dueNow(q.state) ? 'always' : false),
    refetchIntervalInBackground: false,
    refetchInterval: (q) => {
      const at = nextFetchAt(q.state);
      return at == null ? false : Math.max(2_000, at - Date.now());
    },
  });
}
