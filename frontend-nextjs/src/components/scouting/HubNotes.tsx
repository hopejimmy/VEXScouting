'use client';

import { createContext, useContext, useState } from 'react';
import { useScouting } from '@/contexts/ScoutingContext';
import { hasContent, teamHistory, teamKey, type EventMeta } from '@/lib/scouting';
import { NoteEditor, type EditorTeam } from './NoteEditor';
import { RatingDisplay } from './RatingStars';

const EditNote = createContext<{ edit: (number: string) => void; eventId: string } | null>(null);

// One editor for the hub's two tables. Opening a team never creates a saved event.
export function HubNotes({ meta, teamRow, children }: {
  meta: EventMeta; teamRow: (number: string) => EditorTeam | undefined; children: React.ReactNode;
}) {
  const { store, loaded, ensureEvent, setNote } = useScouting();
  const [number, edit] = useState<string | null>(null);
  const ev = store.events[meta.eventId];
  return (
    <EditNote.Provider value={loaded ? { edit, eventId: meta.eventId } : null}>
      {children}
      {number && <NoteEditor open onOpenChange={open => { if (!open) edit(null); }}
        matchType={meta.matchType} team={teamRow(number) ?? { teamNumber: number }}
        note={ev?.teams[number]} history={teamHistory(store, number, meta.matchType, meta.eventId)}
        onSave={patch => {
          if (!ev && !hasContent({ rating: null, strengths: [], weaknesses: [], note: '', ...patch })) return;
          ensureEvent(meta);
          setNote(meta.eventId, number, patch);
        }} />}
    </EditNote.Provider>
  );
}

export function HubNoteButton({ number }: { number: string }) {
  const ctx = useContext(EditNote);
  const key = teamKey(number);
  const note = useScouting().store.events[ctx?.eventId ?? '']?.teams[key];
  if (!ctx) return null;
  return (
    <button type="button" className="block w-fit rounded py-1 text-xs font-medium text-amber-800 hover:underline"
      aria-label={`${note ? 'Edit' : 'Add'} notes for ${key}`} title={note?.note || 'Scouting notes'} onClick={() => ctx.edit(key)}>
      {note?.rating != null ? <RatingDisplay rating={note.rating} size="xs" /> : note ? 'Noted' : '+ Note'}
    </button>
  );
}
