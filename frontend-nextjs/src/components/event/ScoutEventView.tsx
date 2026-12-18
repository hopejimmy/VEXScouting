'use client';

// Scouting one event: every registered team with my rating, tags and notes;
// for VRC a pick list for alliance selection. The event hub's Scouting tab
// (/scout/[eventId] redirects there); takes the event from props.

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDown, ArrowUp, ClipboardList, Download, FileUp, ListOrdered, Pencil, Plus, Search, Trash2, Users, Check, UserRound,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TierChip } from '@/components/team/TierChip';
import { NoteEditor, type EditorTeam } from '@/components/scouting/NoteEditor';
import { RatingDisplay } from '@/components/scouting/RatingStars';
import { useEventRankings } from '@/hooks/useEventRankings';
import { useScouting } from '@/contexts/ScoutingContext';
import { TAGS, teamHistory, teamKey, eventCsv, hasContent, describeImport, ImportError, IMPORT_MAX_BYTES, type ScoutProgram, type TeamNote } from '@/lib/scouting';
import { downloadFile, fileSlug } from '@/lib/download';
import type { EventRanking } from '@/types/skills';

type Show = 'all' | 'noted' | 'not-noted' | 'picks';
type Sort = 'rating' | 'strength' | 'skills' | 'number';

const byNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
// stable empty values, so the memoised lists below don't recompute every render
const NO_NOTES: Record<string, TeamNote> = {};
const NO_TEAMS: string[] = [];

export interface ScoutEventViewProps {
  eventId: string;
  /** The program the link said; the event's own program wins once it loads */
  matchType: string;
  season?: string;
  /** The event's name from the link, until the event loads */
  eventName?: string | null;
  /** False where the page shows the event's name itself (the event hub) */
  showTitle?: boolean;
  /** Where "Event rankings" goes (default: the rankings page) */
  rankingsHref?: string;
  followed?: string;
  /** Where a team's number links (its matches in the event hub; the team's page stays an icon
   *  next to it). Without it the number links to the team's page */
  teamHref?: (team: string) => string;
}

export function ScoutEventView({
  eventId, matchType: urlMatchType, season, eventName: eventNameParam = null, showTitle = true, rankingsHref: rankingsHrefProp, teamHref, followed,
}: ScoutEventViewProps) {
  const scouting = useScouting();
  const { data, isLoading, error } = useEventRankings(eventId, urlMatchType, 'All', undefined, season, true);
  const matchType: ScoutProgram = (data?.matchType ?? urlMatchType) === 'VEXIQ' ? 'VEXIQ' : 'VRC';
  const vrc = matchType === 'VRC';

  const meta = useMemo(() => data ? {
    eventId, eventName: data.eventName || eventNameParam, matchType,
    season: data.seasonId != null ? String(data.seasonId) : season ?? null, start: data.eventStart ?? null,
  } : null, [data, eventId, eventNameParam, matchType, season]);

  // The event is saved with the first note or pick (just looking adds nothing to
  // Scouting); once saved, its name and date follow the event's details.
  const { ensureEvent, loaded } = scouting;
  const ev = scouting.store.events[eventId];
  const saved = ev != null;
  useEffect(() => {
    if (loaded && meta && saved) ensureEvent(meta);
  }, [loaded, meta, saved, ensureEvent]);
  const withEvent = (fn: () => void) => { if (meta) ensureEvent(meta); fn(); };

  const notes = ev?.teams ?? NO_NOTES;
  const pickList = ev?.pickList ?? NO_TEAMS;
  const taken = ev?.unavailable ?? NO_TEAMS;

  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [sortChoice, setSort] = useState<Sort | null>(null);
  // Strength is VRC only; the program is known for sure once the event loads
  const sort: Sort = sortChoice && (vrc || sortChoice !== 'strength') ? sortChoice : vrc ? 'strength' : 'skills';
  const [tag, setTag] = useState('');
  const [editing, setEditing] = useState<EditorTeam | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const teams: EventRanking[] = useMemo(() => data?.rankings ?? [], [data]);
  const teamByKey = useMemo(() => new Map(teams.map(t => [teamKey(t.teamNumber), t])), [teams]);
  const notedCount = teams.filter(t => notes[teamKey(t.teamNumber)]).length;

  const usedTags = useMemo(() => {
    const all = new Set<string>();
    Object.values(notes).forEach(n => [...n.strengths, ...n.weaknesses].forEach(t => all.add(t)));
    return [...TAGS[matchType].strengths, ...TAGS[matchType].weaknesses, ...all].filter((t, i, a) => a.indexOf(t) === i && all.has(t));
  }, [notes, matchType]);
  // The chosen tag, while some team still has it (otherwise the filter would hide everything with no way back)
  const activeTag = usedTags.includes(tag) ? tag : '';

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = teams.filter(t => {
      const n = notes[teamKey(t.teamNumber)];
      if (q && !t.teamNumber.toLowerCase().includes(q) && !(t.teamName ?? '').toLowerCase().includes(q)) return false;
      if (show === 'noted' && !n) return false;
      if (show === 'not-noted' && n) return false;
      if (show === 'picks' && !pickList.includes(teamKey(t.teamNumber))) return false;
      if (activeTag && !(n && (n.strengths.includes(activeTag) || n.weaknesses.includes(activeTag)))) return false;
      return true;
    });
    const rating = (t: EventRanking) => notes[teamKey(t.teamNumber)]?.rating ?? -1;
    // Higher first, missing last (no NaN when both are missing)
    const desc = (a: number | null | undefined, b: number | null | undefined) =>
      a == null ? (b == null ? 0 : 1) : b == null ? -1 : b - a;
    // Ties keep the event rankings' order (strength, then its tie-breaks; skills for IQ)
    const order = new Map(teams.map((t, i) => [t.teamNumber, i]));
    const apiOrder = (a: EventRanking, b: EventRanking) => (order.get(a.teamNumber) ?? 0) - (order.get(b.teamNumber) ?? 0);
    return [...list].sort((a, b) =>
      Number(teamKey(b.teamNumber) === followed) - Number(teamKey(a.teamNumber) === followed) ||
      (sort === 'number' ? byNumber(a.teamNumber, b.teamNumber)
        : (sort === 'rating' ? rating(b) - rating(a)
          : sort === 'strength' ? desc(a.strength, b.strength)
          : desc(a.combinedScore, b.combinedScore))
          || apiOrder(a, b)));
  }, [teams, notes, query, show, activeTag, sort, pickList, followed]);

  const exportJson = () => {
    const file = scouting.exportData([eventId]);
    downloadFile(`scouting-${eventId}-${fileSlug(ev?.eventName ?? '')}.json`, JSON.stringify(file, null, 2), 'application/json');
  };
  const exportCsv = () => {
    if (!ev) return;
    downloadFile(`scouting-${eventId}-${fileSlug(ev.eventName)}.csv`, '\uFEFF' + eventCsv(ev, teams), 'text/csv;charset=utf-8');
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      if (file.size > IMPORT_MAX_BYTES) throw new ImportError('This file is too large to be a scouting notes export.');
      setMessage({ kind: 'ok', text: describeImport(scouting.importFile(await file.text())) });
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof ImportError ? e.message : 'Could not read that file.' });
    }
    if (fileInput.current) fileInput.current.value = '';
  };

  // Moving a row re-orders the DOM, which drops keyboard focus: put it back on the same
  // arrow, or on the other one when the team reached the end and that arrow is disabled
  const [pickNews, setPickNews] = useState('');
  const movePick = (k: string, delta: number) => {
    scouting.movePick(eventId, k, delta);
    setPickNews(`${k} is now number ${pickList.indexOf(k) + delta + 1}.`);
    requestAnimationFrame(() => {
      const row = document.querySelector(`[data-pick="${CSS.escape(k)}"]`);
      const [same, other] = delta < 0 ? ['up', 'down'] : ['down', 'up'];
      const btn = row?.querySelector<HTMLButtonElement>(`button[data-move="${same}"]`);
      (btn && !btn.disabled ? btn : row?.querySelector<HTMLButtonElement>(`button[data-move="${other}"]`))?.focus();
    });
  };

  const rankingsHref = rankingsHrefProp ?? `/event-rankings/${eventId}?${new URLSearchParams({ matchType, ...(season ? { season } : {}), ...(data?.eventName ? { eventName: data.eventName } : {}) })}`;
  const nextPick = pickList.find(t => !taken.includes(t));

  return (
    <>
    <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        {showTitle && (
          <h1 className="text-2xl font-bold text-gray-900 sm:text-3xl">
            {data?.eventName ?? ev?.eventName ?? eventNameParam ?? `Event ${eventId}`}
          </h1>
        )}
        <div className={`${showTitle ? 'mt-1 ' : ''}flex flex-wrap items-center gap-2 text-sm text-gray-600`}>
          <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">{vrc ? 'VRC' : 'VEX IQ'}</span>
          {data?.eventStart && <span>{new Date(data.eventStart).toLocaleDateString()}</span>}
          {data && <span>{notedCount} of {teams.length} teams noted</span>}
          <Link href={rankingsHref} className="text-blue-600 hover:underline">Event rankings</Link>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={exportJson} disabled={!ev} title="A file a teammate can import">
          <Download className="h-4 w-4" /> Share notes
        </Button>
        <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
          <FileUp className="h-4 w-4" /> Import
        </Button>
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={!ev}>
          <Download className="h-4 w-4" /> CSV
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
    <p className="mb-4 rounded-md border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-900">
      {vrc
        ? <>Rate and tag teams as you watch their matches, then add the ones you want to the <b>pick list</b> for alliance selection. </>
        : <>In VEX IQ every match is teamwork: note how each team plays with a partner, so you can plan together when you are paired. </>}
      Notes are saved in this browser. Use <b>Share notes</b> to send them to a teammate, who imports the file.
    </p>

    {isLoading && <p className="py-12 text-center text-gray-500">Loading teams…</p>}
    {error && <p className="py-12 text-center text-red-600">Could not load this event&apos;s teams: {(error as Error).message}</p>}

    {data && (
      <div className={`grid gap-6 ${vrc ? 'lg:grid-cols-[1fr_20rem]' : ''}`}>
        {vrc && (
          <aside aria-label="Pick list" className="min-w-0 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-20 lg:self-start">
            <Card className="p-4">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-semibold text-gray-900"><ClipboardList className="h-4 w-4" /> Pick list</h2>
                {taken.length > 0 && (
                  <button className="text-xs text-gray-500 underline hover:text-gray-700" onClick={() => { setPickNews(""); scouting.resetTaken(eventId); }}>
                    Clear taken
                  </button>
                )}
              </div>
              {pickList.length === 0 ? (
                <p className="text-sm text-gray-500">Press <b>Pick</b> on a team to add it. During alliance selection, tick the teams others take; the first one left is your next pick.</p>
              ) : (
                <>
                  <p className="mb-2 text-sm text-gray-700" aria-hidden>
                    {nextPick ? <>Next pick: <b>{nextPick}</b></> : 'Every team on your list is taken.'}
                  </p>
                  <ol className="space-y-1">
                    {pickList.map((k, i) => {
                      const t = teamByKey.get(k);
                      const isTaken = taken.includes(k);
                      return (
                        <li key={k} data-pick={k} className={`flex items-center gap-2 rounded px-2 py-1.5 text-sm ${k === nextPick ? 'bg-amber-50 ring-1 ring-amber-300' : ''}`}>
                          <span className="w-5 text-right text-gray-500">{i + 1}</span>
                          <label className="flex min-w-0 flex-1 items-center gap-2">
                            <input type="checkbox" checked={isTaken} onChange={(e) => { setPickNews(""); scouting.setTaken(eventId, k, e.target.checked); }}
                              aria-label={`${k} taken by another alliance`} />
                            <span className={`shrink-0 ${isTaken ? 'text-gray-400 line-through' : 'font-medium text-gray-900'}`}>{k}</span>
                            {t?.teamName && <span className="min-w-0 truncate text-xs text-gray-500" title={t.teamName}>{t.teamName}</span>}
                          </label>
                          <RatingDisplay rating={notes[k]?.rating} size="xs" />
                          <button className="rounded p-1 text-gray-500 hover:bg-gray-100 disabled:opacity-30" disabled={i === 0}
                            data-move="up" onClick={() => movePick(k, -1)} aria-label={`Move ${k} up`}><ArrowUp className="h-4 w-4" /></button>
                          <button className="rounded p-1 text-gray-500 hover:bg-gray-100 disabled:opacity-30" disabled={i === pickList.length - 1}
                            data-move="down" onClick={() => movePick(k, 1)} aria-label={`Move ${k} down`}><ArrowDown className="h-4 w-4" /></button>
                          <button className="rounded p-1 text-gray-500 hover:bg-red-50 hover:text-red-600"
                            onClick={() => { setPickNews(""); scouting.togglePick(eventId, k); }} aria-label={`Remove ${k} from pick list`}><Trash2 className="h-4 w-4" /></button>
                        </li>
                      );
                    })}
                  </ol>
                  <p className="mt-3 text-xs text-gray-500">Tick a team when another alliance takes it.</p>
                </>
              )}
              <p className="sr-only" aria-live="polite">
                {pickNews} {pickList.length > 0 && (nextPick ? `Next pick: ${nextPick}.` : 'Every team on your list is taken.')}
              </p>
            </Card>
          </aside>
        )}

        <section aria-label="Teams" className="min-w-0 lg:col-start-1 lg:row-start-1">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <label className="relative basis-full sm:min-w-[12rem] sm:flex-1 sm:basis-auto">
              <span className="sr-only">Search teams</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Team number or name"
                className="w-full rounded-md border border-gray-300 py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200" />
            </label>
            <select aria-label="Show" value={show} onChange={(e) => setShow(e.target.value as Show)}
              className="rounded-md border border-gray-300 bg-white px-2 py-2 text-sm">
              <option value="all">All teams</option>
              <option value="noted">With notes</option>
              <option value="not-noted">No notes yet</option>
              {vrc && <option value="picks">Pick list</option>}
            </select>
            <select aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as Sort)}
              className="rounded-md border border-gray-300 bg-white px-2 py-2 text-sm">
              <option value="rating">My rating</option>
              {vrc && <option value="strength">Strength</option>}
              <option value="skills">Skills</option>
              <option value="number">Team number</option>
            </select>
            {usedTags.length > 0 && (
              <select aria-label="Tag" value={activeTag} onChange={(e) => setTag(e.target.value)}
                className="rounded-md border border-gray-300 bg-white px-2 py-2 text-sm">
                <option value="">Any tag</option>
                {usedTags.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            )}
          </div>

          <Card className="divide-y overflow-hidden p-0">
            {shown.length === 0 && (
              <p className="px-4 py-10 text-center text-sm text-gray-500">
                {teams.length === 0 ? 'No teams registered for this event yet.' : 'No teams match.'}
              </p>
            )}
            {shown.map(t => {
              const k = teamKey(t.teamNumber);
              const n = notes[k];
              const pickIdx = pickList.indexOf(k);
              const tagsShown = n ? [...n.strengths.map(x => ['s', x]), ...n.weaknesses.map(x => ['w', x])] : [];
              return (
                <div key={k} data-team={k} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <div className="w-32 shrink-0">
                    {k === followed && <span className="block text-xs font-semibold text-indigo-700">Following</span>}
                    {teamHref ? (
                      <span className="inline-flex items-center gap-1">
                        <Link href={teamHref(t.teamNumber)} className="font-semibold text-gray-900 hover:underline">{t.teamNumber}</Link>
                        <Link href={`/team/${encodeURIComponent(t.teamNumber)}?matchType=${matchType}`} title="Team page"
                          aria-label={`${t.teamNumber} team page`} className="text-gray-400 hover:text-gray-700">
                          <UserRound className="h-3.5 w-3.5" aria-hidden="true" />
                        </Link>
                      </span>
                    ) : (
                      <Link href={`/team/${encodeURIComponent(t.teamNumber)}?matchType=${matchType}`} className="font-semibold text-gray-900 hover:underline">
                        {t.teamNumber}
                      </Link>
                    )}
                    <div className="truncate text-xs text-gray-500" title={t.teamName ?? ''}>{t.teamName}</div>
                  </div>
                  <div className="flex w-40 shrink-0 items-center gap-2 whitespace-nowrap text-xs text-gray-600">
                    {vrc && (t.strength != null
                      ? <span className="flex items-center gap-1" title="Strength this season"><b className="text-sm text-indigo-600">{t.strength}</b>{t.tier && <TierChip tier={t.tier} />}</span>
                      : <span title="No strength score yet">—</span>)}
                    <span title="World skills score">{t.combinedScore != null ? `Skills ${t.combinedScore}` : vrc ? '' : 'No skills'}</span>
                  </div>
                  <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                    {n ? (
                      <>
                        <div className="flex flex-wrap items-center gap-1">
                          <RatingDisplay rating={n.rating} />
                          {tagsShown.slice(0, 4).map(([kind, x]) => (
                            <span key={kind + x} className={`rounded-full px-2 py-0.5 text-xs ${kind === 's' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>{x}</span>
                          ))}
                          {tagsShown.length > 4 && <span className="text-xs text-gray-500">+{tagsShown.length - 4}</span>}
                        </div>
                        {n.note && <p className="mt-0.5 truncate text-sm text-gray-600" title={n.note}>{n.note}</p>}
                      </>
                    ) : <span className="text-sm text-gray-400">No notes yet</span>}
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-2">
                    <Button variant={n ? 'outline' : 'default'} size="sm"
                      onClick={() => setEditing({ teamNumber: t.teamNumber, teamName: t.teamName, strength: t.strength, combinedScore: t.combinedScore })}
                      aria-label={`${n ? 'Edit' : 'Add'} notes for ${t.teamNumber}`}>
                      {n ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                      <span>{n ? 'Edit' : 'Notes'}</span>
                    </Button>
                    {vrc && (
                      <Button variant="outline" size="sm" aria-pressed={pickIdx >= 0}
                        aria-label={pickIdx >= 0 ? `Remove ${t.teamNumber} from pick list` : `Add ${t.teamNumber} to pick list`}
                        onClick={() => { setPickNews(""); withEvent(() => scouting.togglePick(eventId, k)); }}
                        className={pickIdx >= 0 ? 'border-amber-300 bg-amber-50 text-amber-800' : ''}>
                        {pickIdx >= 0 ? <><Check className="h-4 w-4" /> Pick #{pickIdx + 1}</> : <><ListOrdered className="h-4 w-4" /> Pick</>}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </Card>
        </section>

      </div>
    )}
    {data && teams.length > 0 && (
      <p className="mt-4 flex items-center gap-2 text-xs text-gray-500"><Users className="h-3.5 w-3.5" /> {teams.length} registered teams.</p>
    )}

      <NoteEditor
        open={editing != null}
        onOpenChange={(o) => { if (!o) setEditing(null); }}
        matchType={matchType}
        team={editing}
        note={editing ? notes[teamKey(editing.teamNumber)] : undefined}
        history={editing ? teamHistory(scouting.store, editing.teamNumber, matchType, eventId) : []}
        onSave={(patch) => { if (!editing || (!saved && !hasContent({ rating: patch.rating ?? null, strengths: patch.strengths ?? [], weaknesses: patch.weaknesses ?? [], note: patch.note ?? "" }))) return; withEvent(() => scouting.setNote(eventId, editing.teamNumber, patch)); }}
      />
    </>
  );
}
