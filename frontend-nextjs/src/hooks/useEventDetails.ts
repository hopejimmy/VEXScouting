import { useQuery } from '@tanstack/react-query';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

export interface EventDivision { id: number; name: string; order?: number }

/** GET /api/events/:id: the event hub's header (from the event mirror, usually no VEX call). */
export interface EventDetails {
  id: number;
  sku: string;
  name: string;
  start: string;
  end: string;
  matchType: 'VRC' | 'VEXIQ';
  season: { id: number; name?: string } | null;
  location: { venue?: string | null; city?: string | null; region?: string | null; country?: string | null };
  divisions: EventDivision[];
  level?: string | null;
  type?: string | null;
  teamCount: number | null;
  phase: 'upcoming' | 'live' | 'finished';
}

export class EventLoadError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function useEventDetails(eventId: string) {
  return useQuery<EventDetails, EventLoadError>({
    queryKey: ['event', eventId],
    queryFn: async ({ signal }) => {
      const res = await fetch(`${API_BASE_URL}/api/events/${encodeURIComponent(eventId)}`, { signal });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new EventLoadError(body?.error || 'Could not load the event', res.status);
      }
      return res.json();
    },
    enabled: /^\d{1,9}$/.test(eventId),
    staleTime: 5 * 60 * 1000,
    // A missing event stays missing; anything else gets two more tries
    retry: (count, err) => err.status !== 404 && err.status !== 400 && count < 2,
    refetchOnWindowFocus: false,
  });
}

/**
 * The division a team plays in at an event: the only one, or for a
 * multi-division event the server's answer (it looks in division rankings,
 * then match lists). null when not found (lists not out yet) or on error.
 */
export function useTeamDivision(event: EventDetails | undefined, team: string | null) {
  const divisions = event?.divisions ?? [];
  const multi = divisions.length > 1;
  const q = useQuery<EventDivision | null>({
    queryKey: ['team-division', event?.id, team],
    queryFn: async ({ signal }) => {
      const p = new URLSearchParams({
        divisionIds: divisions.map(d => d.id).join(','), divisionNames: divisions.map(d => d.name).join(','),
      });
      const ctrl = new AbortController();
      const abort = () => ctrl.abort();
      signal.addEventListener('abort', abort);
      const timer = setTimeout(abort, 10_000);   // a big event can be slow: then "not known"
      try {
        const res = await fetch(`${API_BASE_URL}/api/events/${event!.id}/teams/${encodeURIComponent(team!)}/division?${p}`, { signal: ctrl.signal });
        if (!res.ok) return null;
        const data = await res.json();
        const id = Number(data?.divisionId);
        // The name from the event's list (the server splits names on commas)
        return id ? { id, name: divisions.find(d => d.id === id)?.name ?? data.divisionName ?? '' } : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      }
    },
    enabled: multi && !!team,
    // Not found yet may change when the schedule comes out: ask again after a while
    staleTime: (query) => (query.state.data ? 30 * 60 * 1000 : 60 * 1000),
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (!event || !team) return { division: null, pending: false };
  if (!multi) return { division: divisions[0] ?? null, pending: false };
  return { division: q.data ?? null, pending: q.isPending };
}
