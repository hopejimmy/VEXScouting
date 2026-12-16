import { useQuery } from '@tanstack/react-query';
import { polls, pollDelay, retryDelay, type LiveDivision } from '@/lib/live';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

/** The Live tab can be turned off at build time (NEXT_PUBLIC_LIVE_PAGE=off): the hub goes back to its other tabs. */
export const LIVE_PAGE_ON = process.env.NEXT_PUBLIC_LIVE_PAGE !== 'off';

export interface LiveResult {
  data: LiveDivision;
  /** When the server last asked RobotEvents (X-Checked-At), ms */
  checkedAt: number;
  /** When the server will ask again (X-Next-Update-At), ms; null when it won't (finished, not watched) */
  nextUpdateAt: number | null;
}

export class LiveLoadError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter: number | null) { super(message); }
}

const header = (res: Response, name: string) => {
  const t = Date.parse(res.headers.get(name) ?? '');
  return Number.isFinite(t) ? t : null;
};

/**
 * One division's live results, polled while the division is hot or warm: at
 * the server's next update plus 0–10 s, never in a hidden browser tab, and on
 * return to the tab only when an update is due. The browser's cache
 * revalidates each poll with the ETag (304, no body; the browser adds
 * If-None-Match itself, so no CORS preflight). A refused request (503 / 429)
 * is retried after its Retry-After; the last results stay on screen.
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
        throw new LiveLoadError('Could not reach the server', 0, null);   // offline: tried again in 30 s
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const ra = Number(res.headers.get('Retry-After'));
        throw new LiveLoadError(body?.error || 'Could not load live results', res.status,
          res.headers.has('Retry-After') && Number.isFinite(ra) ? ra : null);
      }
      const data = (await res.json()) as LiveDivision;
      return { data, checkedAt: header(res, 'X-Checked-At') ?? Date.now(), nextUpdateAt: header(res, 'X-Next-Update-At') };
    },
    retry: false,
    // Tab and filter changes never refetch; cached results show at once on return
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    refetchOnMount: (q) => due(q.state),
    refetchOnWindowFocus: (q) => due(q.state),
    refetchOnReconnect: (q) => due(q.state),
    refetchIntervalInBackground: false,
    refetchInterval: (q) => {
      const err = q.state.error;
      // Refused for now (busy, starting up, too many divisions): again after Retry-After; others are final
      if (q.state.status === 'error') return err && (err.status === 503 || err.status === 429 || err.status === 0) ? retryDelay(err.retryAfter) : false;
      const r = q.state.data;
      if (!r || !polls(r.data.tier)) return false;
      return pollDelay(r.nextUpdateAt, Date.now()) ?? false;
    },
  });
}

/**
 * On mount / focus / reconnect: fetch again only when the server has a newer
 * copy due, or a refused request can be retried ('always': the results never
 * go stale by time, so plain true would do nothing).
 */
function due({ data: r, error: err, status, errorUpdatedAt }: {
  data: LiveResult | undefined; error: LiveLoadError | null; status: string; errorUpdatedAt: number;
}): 'always' | false {
  if (status === 'error' && err) {
    const retryable = err.status === 503 || err.status === 429 || err.status === 0;
    return retryable && Date.now() >= errorUpdatedAt + (err.retryAfter ?? 0) * 1000 ? 'always' : false;
  }
  if (!r) return 'always';
  return polls(r.data.tier) && r.nextUpdateAt != null && Date.now() >= r.nextUpdateAt ? 'always' : false;
}
