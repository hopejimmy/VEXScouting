'use client';

// Scouting notes, kept in this browser (localStorage), like favorites. The
// store logic is in lib/scouting.ts; this provider loads it, saves each change
// and follows changes made in another tab.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  STORAGE_KEY, emptyStore, parseStore, upsertEvent, setTeamNote, togglePick, movePick, setUnavailable,
  resetUnavailable, removeEvent, importInto, exportStore, ImportError,
  type ScoutingStore, type EventMeta, type NotePatch, type ImportSummary, type ScoutingExport,
} from '@/lib/scouting';

interface ScoutingContextType {
  store: ScoutingStore;
  loaded: boolean;
  /** Set when the browser refused to save (storage full or blocked). */
  saveError: string | null;
  ensureEvent: (meta: EventMeta) => void;
  setNote: (eventId: string, team: string, patch: NotePatch) => void;
  togglePick: (eventId: string, team: string) => void;
  movePick: (eventId: string, team: string, delta: number) => void;
  setTaken: (eventId: string, team: string, taken: boolean) => void;
  resetTaken: (eventId: string) => void;
  deleteEvent: (eventId: string) => void;
  importFile: (text: string) => ImportSummary;
  exportData: (eventIds: string[] | null) => ScoutingExport;
}

const ScoutingContext = createContext<ScoutingContextType | undefined>(undefined);

const now = () => new Date().toISOString();
const SAVE_FAILED = 'Your browser could not save the scouting notes (storage is full or blocked). Export them to keep a copy.';

export function ScoutingProvider({ children }: { children: ReactNode }) {
  const [store, setStore] = useState<ScoutingStore>(emptyStore);
  const [loaded, setLoaded] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const storeRef = useRef(store);
  // The raw text last read from or written to storage: a change we made
  // ourselves is not re-applied, and an unchanged store is not re-written.
  const lastRaw = useRef<string | null>(null);

  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch {
      // Storage blocked (e.g. some privacy settings): notes work until the page closes
      setSaveError(SAVE_FAILED);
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

  const update = useCallback((fn: (s: ScoutingStore) => ScoutingStore) => {
    const prev = storeRef.current;
    const next = fn(prev);
    if (next === prev) return;
    storeRef.current = next;
    setStore(next);
    const raw = JSON.stringify(next);
    try {
      localStorage.setItem(STORAGE_KEY, raw);
      lastRaw.current = raw;
      setSaveError(null);
    } catch {
      setSaveError(SAVE_FAILED);
    }
  }, []);

  const value = useMemo<ScoutingContextType>(() => ({
    store,
    loaded,
    saveError,
    ensureEvent: (meta) => update(s => upsertEvent(s, meta, now())),
    setNote: (eventId, team, patch) => update(s => setTeamNote(s, eventId, team, patch, now())),
    togglePick: (eventId, team) => update(s => togglePick(s, eventId, team, now())),
    movePick: (eventId, team, delta) => update(s => movePick(s, eventId, team, delta, now())),
    setTaken: (eventId, team, taken) => update(s => setUnavailable(s, eventId, team, taken, now())),
    resetTaken: (eventId) => update(s => resetUnavailable(s, eventId, now())),
    deleteEvent: (eventId) => update(s => removeEvent(s, eventId)),
    importFile: (text) => {
      // Throws ImportError for a file that isn't an export, or that can't be
      // saved (storage full); nothing changes then
      const r = importInto(storeRef.current, text);
      const raw = JSON.stringify(r.store);
      try {
        localStorage.setItem(STORAGE_KEY, raw);
      } catch {
        throw new ImportError('Your browser could not save the imported notes (storage is full or blocked). Nothing was changed.');
      }
      lastRaw.current = raw;
      storeRef.current = r.store;
      setStore(r.store);
      setSaveError(null);
      return r.summary;
    },
    exportData: (eventIds) => exportStore(storeRef.current, eventIds, now()),
  }), [store, loaded, saveError, update]);

  return <ScoutingContext.Provider value={value}>{children}</ScoutingContext.Provider>;
}

export function useScouting() {
  const ctx = useContext(ScoutingContext);
  if (!ctx) throw new Error('useScouting must be used within a ScoutingProvider');
  return ctx;
}
