'use client';

// Edit one team's scouting note at an event: rating, strength / weakness tags
// and text, with the team's notes from earlier events below.

import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RatingInput, RatingDisplay } from './RatingStars';
import { TAGS, NOTE_MAX, type ScoutProgram, type TeamNote, type NotePatch } from '@/lib/scouting';

export interface EditorTeam {
  teamNumber: string;
  teamName?: string | null;
  strength?: number | null;
  combinedScore?: number | null;
}

interface History { eventId: string; eventName: string; start: string | null; note: TeamNote }

function TagGroup({ label, options, chosen, tone, onToggle }: {
  label: string; options: string[]; chosen: string[]; tone: 'good' | 'bad'; onToggle: (tag: string) => void;
}) {
  // Tags imported from a teammate's file that aren't in this list still show
  const all = [...options, ...chosen.filter(t => !options.includes(t))];
  const on = tone === 'good' ? 'bg-green-600 text-white border-green-600' : 'bg-red-600 text-white border-red-600';
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-gray-900">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {all.map(tag => {
          const pressed = chosen.includes(tag);
          return (
            <button key={tag} type="button" aria-pressed={pressed} onClick={() => onToggle(tag)}
              className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${pressed ? on : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}>
              {tag}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function NoteEditor({ open, onOpenChange, matchType, team, note, history, onSave }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  matchType: ScoutProgram;
  team: EditorTeam | null;
  note: TeamNote | undefined;
  history: History[];
  onSave: (patch: NotePatch) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
        <Dialog.Content
          className="fixed inset-x-0 bottom-0 z-[71] flex max-h-[92dvh] flex-col rounded-t-xl bg-white shadow-xl
                     sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[calc(100%-2rem)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-lg">
          {team && (
            // Keyed by team: the form starts from that team's saved note when opened, and a
            // change made in another tab meanwhile doesn't wipe what is being typed
            <EditorBody key={team.teamNumber} matchType={matchType} team={team} note={note}
              history={history} onSave={(p) => { onSave(p); onOpenChange(false); }} />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function EditorBody({ matchType, team, note, history, onSave }: {
  matchType: ScoutProgram; team: EditorTeam; note: TeamNote | undefined; history: History[]; onSave: (patch: NotePatch) => void;
}) {
  const [rating, setRating] = useState<number | null>(note?.rating ?? null);
  const [strengths, setStrengths] = useState<string[]>(note?.strengths ?? []);
  const [weaknesses, setWeaknesses] = useState<string[]>(note?.weaknesses ?? []);
  const [text, setText] = useState(note?.note ?? '');
  const toggle = (list: string[], set: (v: string[]) => void) => (tag: string) =>
    set(list.includes(tag) ? list.filter(t => t !== tag) : [...list, tag]);
  const tags = TAGS[matchType];

  return (
    <form className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => { e.preventDefault(); onSave({ rating, strengths, weaknesses, note: text }); }}>
      <div className="flex items-start justify-between gap-4 border-b px-5 py-4">
        <div className="min-w-0">
          <Dialog.Title className="text-lg font-semibold text-gray-900">
            {team.teamNumber}
            {team.teamName && <span className="ml-2 font-normal text-gray-600">{team.teamName}</span>}
          </Dialog.Title>
          <Dialog.Description className="text-sm text-gray-500">
            {matchType === 'VRC' ? 'Your notes on this team at this event.' : 'Your notes on this team as a teamwork partner at this event.'}
            {team.strength != null && <> Strength {team.strength}.</>}
            {team.combinedScore != null && <> Skills {team.combinedScore}.</>}
          </Dialog.Description>
        </div>
        <Dialog.Close className="rounded p-1 text-gray-500 hover:bg-gray-100" aria-label="Close">
          <X className="h-5 w-5" />
        </Dialog.Close>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <div>
          <div className="mb-1 text-sm font-medium text-gray-900">My rating</div>
          <RatingInput value={rating} onChange={setRating} />
        </div>
        <TagGroup label="Strengths" options={tags.strengths} chosen={strengths} tone="good" onToggle={toggle(strengths, setStrengths)} />
        <TagGroup label="Weaknesses" options={tags.weaknesses} chosen={weaknesses} tone="bad" onToggle={toggle(weaknesses, setWeaknesses)} />
        <div>
          <label htmlFor="scout-note" className="mb-1 block text-sm font-medium text-gray-900">Notes</label>
          <textarea id="scout-note" value={text} maxLength={NOTE_MAX} rows={4} onChange={(e) => setText(e.target.value)}
            placeholder={matchType === 'VRC' ? 'What did you see? Auton route, driving, defense, reliability…' : 'How do they play with a partner? Their usual plan, what they need from you…'}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200" />
          <div className="text-right text-xs text-gray-400">{text.length}/{NOTE_MAX}</div>
        </div>

        {history.length > 0 && (
          <section aria-label="Notes from earlier events">
            <h3 className="mb-2 text-sm font-medium text-gray-900">Earlier events</h3>
            <ul className="space-y-2">
              {history.map(h => (
                <li key={h.eventId} className="rounded-md bg-gray-50 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-gray-800">{h.eventName}</span>
                    <span className="text-xs text-gray-500">{h.start ? new Date(h.start).toLocaleDateString() : ''}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <RatingDisplay rating={h.note.rating} size="xs" />
                    {h.note.strengths.map(t => <span key={`s-${t}`} className="rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-800">{t}</span>)}
                    {h.note.weaknesses.map(t => <span key={`w-${t}`} className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-800">{t}</span>)}
                  </div>
                  {h.note.note && <p className="mt-1 whitespace-pre-wrap text-gray-700">{h.note.note}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t px-5 py-3">
        {note ? (
          <Button type="button" variant="ghost" size="sm" className="text-red-600 hover:bg-red-50 hover:text-red-700"
            onClick={() => onSave({ rating: null, strengths: [], weaknesses: [], note: '' })}>
            Delete note
          </Button>
        ) : <span />}
        <div className="flex gap-2">
          <Dialog.Close asChild>
            <Button type="button" variant="outline" size="sm">Cancel</Button>
          </Dialog.Close>
          <Button type="submit" size="sm">Save</Button>
        </div>
      </div>
    </form>
  );
}
