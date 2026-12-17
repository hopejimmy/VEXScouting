import { useQuery, type QueryState } from '@tanstack/react-query';
import { retryDelay, retryable } from '@/lib/live';
import { extrasGap, type EventAwards, type EventSkills } from '@/lib/eventExtras';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

/** A tab not shown asks at most this often (enough to show the tab once results exist) */
const HIDDEN_GAP = 5 * 60_000;
/** Awards while their tab isn't shown: the header, My team and Live's "Awards are in" (the server refreshes them every 10 min) */
const AWARDS_IDLE_GAP = 3 * 60_000;

export interface ExtrasResult<T> {
  data: T;
  /** The server's max-age (s), to plan the next fetch */
  maxAge: number | null;
  receivedAt: number;
  /** 0–1, drawn once per answer so re-renders don't move the next fetch */
  jitter: number;
}

export class ExtrasLoadError extends Error {
  fails = 1;
  /** status 0: the server couldn't be reached */
  constructor(message: string, readonly status: number, readonly retryAfter: number | null) { super(message); }
}

type Kind = 'skills' | 'awards';
type State<T> = QueryState<ExtrasResult<T>, ExtrasLoadError>;

const failures = new Map<string, number>();

function nextFetchAt<T extends { phase: EventSkills['phase'] }>(s: State<T>, minGap: number): number | null {
  if (s.status === 'error' && s.error) {
    if (!retryable(s.error.status)) return null;
    // Nothing shown yet: as the server asks (Retry-After), so a refusal at a busy moment doesn't
    // hold back the tab or the "Awards are in" badge; with an answer on screen, not before minGap
    const wait = retryDelay(s.error.fails, s.error.retryAfter, s.errorUpdatedAt);
    return s.errorUpdatedAt + (s.data ? Math.max(minGap, wait) : wait);
  }
  const r = s.data;
  if (!r) return 0;
  const gap = extrasGap(r.data.phase, r.maxAge, r.receivedAt, minGap, r.jitter);
  return gap == null ? null : r.receivedAt + gap;
}

async function load<T>(eventId: string, kind: Kind, signal: AbortSignal): Promise<ExtrasResult<T>> {
  let res: Response;
  try {
    // no-cache: the browser revalidates its copy with the ETag (304, no body)
    res = await fetch(`${API_BASE_URL}/api/events/${encodeURIComponent(eventId)}/${kind}`, { signal, cache: 'no-cache' });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new ExtrasLoadError('Could not reach the server', 0, null);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const ra = Number(res.headers.get('Retry-After'));
    throw new ExtrasLoadError(body?.error || `Could not load the ${kind}`, res.status,
      res.headers.has('Retry-After') && Number.isFinite(ra) ? ra : null);
  }
  let data: T;
  try {
    data = (await res.json()) as T;
  } catch {
    throw new ExtrasLoadError(`Could not read the ${kind}`, 500, null);
  }
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') ?? '')?.[1];
  return { data, maxAge: maxAge != null ? Number(maxAge) : null, receivedAt: Date.now(), jitter: Math.random() };
}

/**
 * The event's skills ranking or awards, asked again when the server's copy
 * expires until the event is finished (every minute on event days, at most
 * every 5 min while `active` is false), never in a hidden browser tab.
 * Failures back off (Retry-After, else 30 s doubling to 5 min) and keep the
 * last answer; 400 / 404 stop.
 */
function useExtras<T extends { phase: EventSkills['phase'] }>(eventId: string, kind: Kind, active: boolean, idleGap: number) {
  const minGap = active ? 0 : idleGap;
  const due = (s: State<T>) => {
    const at = nextFetchAt(s, minGap);
    return at != null && Date.now() >= at;
  };
  return useQuery<ExtrasResult<T>, ExtrasLoadError>({
    queryKey: ['eventExtras', kind, eventId],
    enabled: /^\d{1,9}$/.test(eventId),
    queryFn: async ({ signal }) => {
      const key = `${kind}:${eventId}`;
      try {
        const r = await load<T>(eventId, kind, signal);
        failures.delete(key);
        return r;
      } catch (err) {
        if (signal.aborted) throw err;
        const e = err instanceof ExtrasLoadError ? err : new ExtrasLoadError(`Could not load the ${kind}`, 500, null);
        e.fails = (failures.get(key) ?? 0) + 1;
        failures.set(key, e.fails);
        throw e;
      }
    },
    retry: false,
    retryOnMount: false,
    staleTime: (q) => {
      const at = nextFetchAt(q.state, minGap);
      return at == null ? Infinity : Math.max(0, at - q.state.dataUpdatedAt);
    },
    gcTime: 30 * 60_000,
    refetchOnMount: (q) => (due(q.state) ? 'always' : false),
    refetchOnWindowFocus: (q) => (due(q.state) ? 'always' : false),
    refetchOnReconnect: (q) => (due(q.state) ? 'always' : false),
    refetchIntervalInBackground: false,
    refetchInterval: (q) => {
      const at = nextFetchAt(q.state, minGap);
      return at == null ? false : Math.max(2_000, at - Date.now());
    },
  });
}

/** The event's own skills ranking; `active` while the Skills tab is shown (else every 5 min at most). */
export const useEventSkills = (eventId: string, active = true) => useExtras<EventSkills>(eventId, 'skills', active, HIDDEN_GAP);

/** The event's awards; `active` while the Awards tab is shown (else every 3 min at most). */
export const useEventAwards = (eventId: string, active = true) => useExtras<EventAwards>(eventId, 'awards', active, AWARDS_IDLE_GAP);
