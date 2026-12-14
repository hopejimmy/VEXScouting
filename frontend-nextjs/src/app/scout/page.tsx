'use client';

// The events I have scouted, with sharing (export / import) of all notes.

import { useRef, useState } from 'react';
import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import { ClipboardList, Download, FileUp, Trash2 } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useScouting } from '@/contexts/ScoutingContext';
import { eventList, ImportError, type EventScouting } from '@/lib/scouting';
import { downloadFile } from '@/lib/download';

const scoutHref = (e: EventScouting) =>
  `/scout/${e.eventId}?${new URLSearchParams({ matchType: e.matchType, ...(e.season ? { season: e.season } : {}) })}`;

export default function ScoutPage() {
  const scouting = useScouting();
  const events = eventList(scouting.store);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [deleting, setDeleting] = useState<EventScouting | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const exportAll = () => {
    const file = scouting.exportData(null);
    downloadFile(`scouting-notes-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(file, null, 2), 'application/json');
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const s = scouting.importFile(await file.text());
      setMessage({ kind: 'ok', text: `Imported ${s.events} event${s.events === 1 ? '' : 's'} (${s.newEvents} new): ${s.added} new and ${s.updated} newer note${s.updated === 1 ? '' : 's'}; kept ${s.kept} of yours that were newer or the same.` });
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof ImportError ? e.message : 'Could not read that file.' });
    }
    if (fileInput.current) fileInput.current.value = '';
  };

  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-3xl font-bold text-gray-900"><ClipboardList className="h-7 w-7" /> Scouting</h1>
            <p className="mt-1 text-gray-600">Your notes on other teams, event by event. Saved in this browser.</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={exportAll} disabled={events.length === 0}>
              <Download className="h-4 w-4" /> Share all notes
            </Button>
            <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
              <FileUp className="h-4 w-4" /> Import
            </Button>
            <input ref={fileInput} type="file" accept="application/json,.json" className="hidden" aria-label="Import scouting notes file"
              onChange={(e) => importFile(e.target.files?.[0])} />
          </div>
        </div>

        {message && (
          <div role="status" className={`mb-4 rounded-md border px-4 py-3 text-sm ${message.kind === 'ok' ? 'border-green-200 bg-green-50 text-green-800' : 'border-red-200 bg-red-50 text-red-800'}`}>
            {message.text}
            <button className="ml-3 underline" onClick={() => setMessage(null)}>Dismiss</button>
          </div>
        )}
        {scouting.saveError && (
          <div role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{scouting.saveError}</div>
        )}

        {scouting.loaded && events.length === 0 && (
          <Card className="p-8 text-center">
            <p className="font-medium text-gray-900">No scouting notes yet</p>
            <p className="mt-2 text-sm text-gray-600">
              Open an event&apos;s rankings (from a team page, click an event) and press <b>Scout this event</b>.
              Rate teams, tag their strengths and weaknesses, and for VRC build your pick list for alliance selection.
            </p>
            <p className="mt-2 text-sm text-gray-600">Got a file from a teammate? Press <b>Import</b>.</p>
          </Card>
        )}

        <ul className="space-y-3">
          {events.map(e => {
            const n = Object.keys(e.teams).length;
            return (
              <li key={e.eventId}>
                <Card className="flex flex-wrap items-center gap-4 p-4">
                  <div className="min-w-0 flex-1">
                    <Link href={scoutHref(e)} className="font-semibold text-gray-900 hover:underline">{e.eventName}</Link>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-gray-600">
                      <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">{e.matchType === 'VEXIQ' ? 'VEX IQ' : 'VRC'}</span>
                      {e.start && <span>{new Date(e.start).toLocaleDateString()}</span>}
                      <span>{n} team{n === 1 ? '' : 's'} noted</span>
                      {e.matchType === 'VRC' && e.pickList.length > 0 && <span>{e.pickList.length} on pick list</span>}
                    </div>
                  </div>
                  <Button asChild size="sm"><Link href={scoutHref(e)}>Open</Link></Button>
                  <Button variant="ghost" size="sm" className="text-red-600 hover:bg-red-50 hover:text-red-700"
                    onClick={() => setDeleting(e)} aria-label={`Delete notes for ${e.eventName}`}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </Card>
              </li>
            );
          })}
        </ul>
      </main>

      <Dialog.Root open={deleting != null} onOpenChange={(o) => { if (!o) setDeleting(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[71] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg bg-white p-5 shadow-xl">
            <Dialog.Title className="text-base font-semibold text-gray-900">Delete these notes?</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-gray-600">
              Your notes{deleting?.matchType === 'VRC' ? ' and pick list' : ''} for {deleting?.eventName} will be removed from this
              browser. It can&apos;t be undone; use <b>Share all notes</b> first to keep a copy.
            </Dialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close asChild><Button variant="outline" size="sm">Cancel</Button></Dialog.Close>
              <Button size="sm" className="bg-red-600 text-white hover:bg-red-700"
                onClick={() => { if (deleting) scouting.deleteEvent(deleting.eventId); setDeleting(null); }}>
                Delete
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
