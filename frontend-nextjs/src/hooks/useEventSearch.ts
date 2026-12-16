// Data for the Matches list: GET /api/events (event search, served from the
// server's event mirror, 0 VEX API calls), and the browser's position for Near me.

import { useCallback, useEffect, useRef, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { MAX_OFFSET, NEAR_KEY, roundPosition } from '@/lib/matches';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

export interface EventRow {
  id: number;
  sku: string;
  name: string;
  matchType: 'VRC' | 'VEXIQ';
  start: string;
  end: string;
  startDate: string;
  endDate: string;
  city: string | null;
  region: string | null;
  country: string | null;
  venue: string | null;
  level: string | null;
  seasonId: number | null;
  divisionCount: number;
  divisions: { id: number; name: string }[];
  long: boolean;
  sessions?: string[];
  distanceKm?: number;
  teamCount: number | null;
  myTeams?: string[] | null;
}

export interface Facets {
  countries: { name: string; n: number }[];
  regions: { country: string; name: string; n: number }[];
}

export interface SearchPage {
  events: EventRow[];
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  facets?: Facets;
}

export class SearchFailed extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function fetchEvents(params: URLSearchParams, signal?: AbortSignal): Promise<SearchPage> {
  const res = await fetch(`${API_BASE_URL}/api/events?${params}`, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new SearchFailed(body?.error || 'Could not load events', res.status);
  }
  return res.json();
}

/** Retry once on a network or server error; a rejected search (4xx) would fail the same way again. */
const retryOnce = (n: number, err: unknown) => n < 1 && !(err instanceof SearchFailed && err.status < 500);

/** One search, a page at a time ("Load more"); facets come with the first page. */
export function useEventSearch(params: URLSearchParams | null) {
  const key = params?.toString() ?? '';
  return useInfiniteQuery({
    queryKey: ['eventSearch', key],
    queryFn: ({ pageParam, signal }) => {
      const p = new URLSearchParams(key);
      if (pageParam) { p.set('offset', String(pageParam)); p.delete('facets'); }
      return fetchEvents(p, signal);
    },
    initialPageParam: 0,
    // The API serves pages starting up to offset 1000; past that, narrow the search instead
    getNextPageParam: (last: SearchPage) => (last.nextOffset != null && last.nextOffset <= MAX_OFFSET ? last.nextOffset : undefined),
    enabled: !!params,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60 * 1000,     // the list changes only when the hourly sync runs
    gcTime: 30 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: retryOnce,
  });
}

/** My teams' events (one request, at most 50 rows). */
export function useMyTeamsEvents(params: URLSearchParams | null) {
  const key = params?.toString() ?? '';
  return useQuery({
    queryKey: ['myTeamsEvents', key],
    queryFn: ({ signal }) => fetchEvents(new URLSearchParams(key), signal),
    enabled: !!params,
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: retryOnce,
  });
}

export type NearStatus = 'off' | 'locating' | 'on' | 'denied' | 'unavailable';

/**
 * Near me: the browser's own geolocation, asked on the first tap. Once allowed,
 * later visits use it without asking (unless turned off). Only the on/off choice
 * is remembered; the position stays in memory, rounded to about 1 km.
 */
export function useNearMe() {
  const [status, setStatus] = useState<NearStatus>('off');
  const [position, setPosition] = useState<{ lat: number; lon: number } | null>(null);
  const request = useRef(0);   // a late answer to an older request (e.g. turned off meanwhile) is ignored
  // A remembered Near me is being restored: the page waits for it instead of searching twice
  const [pending, setPending] = useState(false);

  const locate = useCallback((quiet: boolean) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      if (!quiet) setStatus('unavailable');
      return;
    }
    setStatus('locating');
    const id = ++request.current;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (id !== request.current) return;
        setPosition(roundPosition(pos.coords.latitude, pos.coords.longitude));
        setStatus('on');
        setPending(false);
        try { localStorage.setItem(NEAR_KEY, '1'); } catch { /* storage off */ }
      },
      (err) => {
        if (id !== request.current) return;
        setPending(false);
        setPosition(null);
        if (err.code === err.PERMISSION_DENIED) {
          setStatus(quiet ? 'off' : 'denied');
          try { localStorage.setItem(NEAR_KEY, '0'); } catch { /* storage off */ }
        } else {
          setStatus(quiet ? 'off' : 'unavailable');
        }
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 10 * 60 * 1000 },
    );
  }, []);

  // Later visits: only when it was on last time and the browser still allows it (no prompt)
  useEffect(() => {
    let wanted = false;
    try { wanted = localStorage.getItem(NEAR_KEY) === '1'; } catch { /* storage off */ }
    if (!wanted || !navigator.permissions?.query || !navigator.geolocation) return;
    let cancelled = false;
    setPending(true);
    // Never hold the list back for long: search without the position after 4 s
    const giveUp = setTimeout(() => setPending(false), 4000);
    navigator.permissions.query({ name: 'geolocation' as PermissionName })
      .then((p) => {
        if (cancelled) return;
        if (p.state === 'granted') locate(true);
        else setPending(false);
      })
      .catch(() => setPending(false));
    return () => { cancelled = true; clearTimeout(giveUp); };
  }, [locate]);

  const toggle = useCallback(() => {
    if (status === 'on' || status === 'locating') {
      request.current++;
      setPending(false);
      setStatus('off');
      setPosition(null);
      try { localStorage.setItem(NEAR_KEY, '0'); } catch { /* storage off */ }
      return;
    }
    locate(false);
  }, [status, locate]);

  return { status, position: status === 'on' ? position : null, pending, toggle };
}
