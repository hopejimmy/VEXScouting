'use client';

// "My team" (the followed team, one per program), kept in this browser like
// favorites and shared by every page. The store logic is in lib/myTeam.ts;
// this provider loads it, saves each change and follows changes made in
// another tab.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  STORAGE_KEY, emptyStore, parseStore, followedTeam, follow, declineFavorite, hasDeclinedFavorite,
  type MyTeamStore, type MyTeamProgram, type FollowedTeam,
} from '@/lib/myTeam';

interface MyTeamContextType {
  store: MyTeamStore;
  /** False until the browser's copy has been read (render nothing team-specific before). */
  loaded: boolean;
  /** The team followed in a program; at an event, that event's pick if one was made there. */
  followed: (program: MyTeamProgram, eventId?: string | number) => FollowedTeam | null;
  /** Follow a team, or no one (null); with an event, for that event (and as the default). */
  setFollowed: (program: MyTeamProgram, team: FollowedTeam | null, eventId?: string | number) => void;
  declineFavorite: (number: string, program: MyTeamProgram) => void;
  hasDeclinedFavorite: (number: string, program: string) => boolean;
}

const MyTeamContext = createContext<MyTeamContextType | undefined>(undefined);

export function MyTeamProvider({ children }: { children: ReactNode }) {
  const [store, setStore] = useState<MyTeamStore>(emptyStore);
  const [loaded, setLoaded] = useState(false);
  const storeRef = useRef(store);
  // The raw text last read from or written to storage: our own change isn't re-applied
  const lastRaw = useRef<string | null>(null);

  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch {
      // Storage blocked: following works until the page closes
    }
    lastRaw.current = raw;
    const s = parseStore(raw);
    storeRef.current = s;
    setStore(s);
    setLoaded(true);
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY || e.newValue === lastRaw.current) return;
      lastRaw.current = e.newValue;
      const next = parseStore(e.newValue);
      storeRef.current = next;
      setStore(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const update = useCallback((fn: (s: MyTeamStore) => MyTeamStore) => {
    const prev = storeRef.current;
    const next = fn(prev);
    if (next === prev) return;
    storeRef.current = next;
    setStore(next);
    const raw = JSON.stringify(next);
    try {
      localStorage.setItem(STORAGE_KEY, raw);
      lastRaw.current = raw;
    } catch {
      // Storage full or blocked: kept for this page only (a tiny store; favorites behave the same)
    }
  }, []);

  const value = useMemo<MyTeamContextType>(() => ({
    store,
    loaded,
    followed: (program, eventId) => followedTeam(store, program, eventId),
    setFollowed: (program, team, eventId) => update(s => follow(s, program, team, eventId)),
    declineFavorite: (number, program) => update(s => declineFavorite(s, number, program)),
    hasDeclinedFavorite: (number, program) => hasDeclinedFavorite(store, number, program),
  }), [store, loaded, update]);

  return <MyTeamContext.Provider value={value}>{children}</MyTeamContext.Provider>;
}

export function useMyTeam() {
  const ctx = useContext(MyTeamContext);
  if (!ctx) throw new Error('useMyTeam must be used within a MyTeamProvider');
  return ctx;
}
