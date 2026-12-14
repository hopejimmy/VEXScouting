// Scouting notes: a team's own notes on other teams, per event, kept in this
// browser (like favorites). Pure functions only (no React, no storage), so they
// can be unit tested with `node --test` (scouting.test.ts).
//
// One event's notes: a 1-5 rating, strength and weakness tags and free text per
// team; for VRC also a pick list for alliance selection and the teams already
// taken. Each note and each pick list carries the time it was last changed, so
// notes imported from a teammate (or, later, synced to an account) merge by
// "newer wins".

export type ScoutProgram = 'VRC' | 'VEXIQ';

export interface TeamNote {
  rating: number | null;      // 1-5
  strengths: string[];
  weaknesses: string[];
  note: string;
  updatedAt: string;          // ISO
}

export interface EventScouting {
  eventId: string;
  eventName: string;
  matchType: ScoutProgram;
  season: string | null;
  start: string | null;       // ISO, event start
  teams: Record<string, TeamNote>;   // by team number, upper case
  // When a team's note was deleted, so an import of an older copy doesn't bring it back
  deleted: Record<string, string>;
  pickList: string[];         // VRC: alliance pick order
  unavailable: string[];      // VRC: already picked by others / captains
  pickUpdatedAt: string | null;
  updatedAt: string;
}

export interface ScoutingStore {
  version: 1;
  events: Record<string, EventScouting>;
}

export const STORAGE_KEY = 'vex-scouting-notes';
export const NOTE_MAX = 2000;
export const TAG_MAX = 40;
// Limits on an imported file, so a bad or huge one can't fill the browser's storage
// (never applied to the notes already saved here)
export const IMPORT_MAX_BYTES = 2_000_000;
const IMPORT_EVENTS_MAX = 500;
const IMPORT_TEAMS_MAX = 400;      // per event (the largest events have ~250 teams)

// Generic words that fit any season's game
export const TAGS: Record<ScoutProgram, { strengths: string[]; weaknesses: string[] }> = {
  VRC: {
    strengths: ['Strong auton', 'High scoring', 'Skilled driver', 'Good defense', 'Reliable', 'Good endgame', 'Good communication'],
    weaknesses: ['Weak auton', 'Slow', 'Breaks down', 'Penalties', 'Inconsistent', 'Poor communication'],
  },
  VEXIQ: {
    strengths: ['Good communication', 'Consistent', 'Fast scoring', 'Skilled driver', 'Strong skills', 'Adapts plan'],
    weaknesses: ['Poor communication', 'Inconsistent', 'Breaks down', 'Slow', 'Needs clear plan'],
  },
};

export const teamKey = (n: string) => String(n || '').trim().toUpperCase();

export const emptyStore = (): ScoutingStore => ({ version: 1, events: {} });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const iso = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);
const tags = (v: unknown) => (Array.isArray(v)
  ? [...new Set(v.filter((t): t is string => typeof t === 'string').map(t => t.trim().slice(0, TAG_MAX)).filter(Boolean))].slice(0, 20)
  : []);
const validTeam = (t: string) => t.length > 0 && t.length <= 10;
const teamList = (v: unknown, max: number) => (Array.isArray(v)
  ? [...new Set(v.filter((t): t is string => typeof t === 'string').map(teamKey).filter(validTeam))].slice(0, max)
  : []);

/** True when a note holds anything worth keeping. */
export function hasContent(n: Pick<TeamNote, 'rating' | 'strengths' | 'weaknesses' | 'note'>): boolean {
  return n.rating != null || n.strengths.length > 0 || n.weaknesses.length > 0 || n.note.trim() !== '';
}

function cleanNote(v: unknown): TeamNote | null {
  if (!isObj(v)) return null;
  const r = Number(v.rating);
  const n: TeamNote = {
    rating: Number.isInteger(r) && r >= 1 && r <= 5 ? r : null,
    strengths: tags(v.strengths),
    weaknesses: tags(v.weaknesses),
    note: str(v.note, NOTE_MAX),
    updatedAt: iso(v.updatedAt) ?? new Date(0).toISOString(),
  };
  return hasContent(n) ? n : null;
}

function cleanEvent(id: string, v: unknown, teamsMax: number): EventScouting | null {
  if (!isObj(v)) return null;
  const eventId = str(v.eventId || id, 20);
  if (!/^\d+$/.test(eventId)) return null;
  const matchType: ScoutProgram = v.matchType === 'VEXIQ' ? 'VEXIQ' : 'VRC';
  const teams: Record<string, TeamNote> = {};
  if (isObj(v.teams)) {
    for (const [k, n] of Object.entries(v.teams).slice(0, teamsMax)) {
      const t = teamKey(k);
      const note = cleanNote(n);
      if (validTeam(t) && note) teams[t] = note;
    }
  }
  const deleted: Record<string, string> = {};
  if (isObj(v.deleted)) {
    for (const [k, at] of Object.entries(v.deleted).slice(0, teamsMax)) {
      const t = teamKey(k);
      const when = iso(at);
      if (validTeam(t) && when && !teams[t]) deleted[t] = when;
    }
  }
  return {
    eventId,
    eventName: str(v.eventName, 300) || `Event ${eventId}`,
    matchType,
    season: str(v.season, 10) || null,
    start: iso(v.start),
    teams,
    deleted,
    pickList: matchType === 'VRC' ? teamList(v.pickList, teamsMax) : [],
    unavailable: matchType === 'VRC' ? teamList(v.unavailable, teamsMax) : [],
    pickUpdatedAt: iso(v.pickUpdatedAt),
    updatedAt: iso(v.updatedAt) ?? new Date(0).toISOString(),
  };
}

function cleanEvents(events: unknown, limits = { events: Infinity, teams: Infinity }): ScoutingStore {
  const out = emptyStore();
  if (!isObj(events)) return out;
  for (const [id, ev] of Object.entries(events).slice(0, limits.events)) {
    const e = cleanEvent(id, ev, limits.teams);
    if (e) out.events[e.eventId] = e;
  }
  return out;
}

/** The stored JSON (or anything else) as a valid store; bad parts are dropped. */
export function parseStore(raw: string | null | undefined): ScoutingStore {
  if (!raw) return emptyStore();
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return emptyStore(); }
  return cleanEvents(isObj(data) ? data.events : null);
}

export interface EventMeta {
  eventId: string;
  eventName?: string | null;
  matchType: ScoutProgram;
  season?: string | null;
  start?: string | null;
}

/** The event, created if new; known details updated, notes kept. The program comes from the event itself. */
export function upsertEvent(store: ScoutingStore, meta: EventMeta, now: string): ScoutingStore {
  const old = store.events[meta.eventId];
  if (old) {
    const ev = {
      ...old,
      eventName: meta.eventName || old.eventName,
      matchType: meta.matchType,
      season: meta.season ?? old.season,
      start: meta.start ?? old.start,
      ...(meta.matchType === 'VEXIQ' ? { pickList: [], unavailable: [] } : {}),
    };
    if (ev.eventName === old.eventName && ev.matchType === old.matchType && ev.season === old.season && ev.start === old.start) return store;
    return { ...store, events: { ...store.events, [meta.eventId]: ev } };
  }
  const ev: EventScouting = {
    eventId: meta.eventId,
    eventName: meta.eventName || `Event ${meta.eventId}`,
    matchType: meta.matchType,
    season: meta.season ?? null,
    start: meta.start ?? null,
    teams: {},
    deleted: {},
    pickList: [],
    unavailable: [],
    pickUpdatedAt: null,
    updatedAt: now,
  };
  return { ...store, events: { ...store.events, [meta.eventId]: ev } };
}

const withEvent = (store: ScoutingStore, eventId: string, fn: (e: EventScouting) => EventScouting): ScoutingStore => {
  const e = store.events[eventId];
  return e ? { ...store, events: { ...store.events, [eventId]: fn(e) } } : store;
};

export type NotePatch = Partial<Pick<TeamNote, 'rating' | 'strengths' | 'weaknesses' | 'note'>>;

const sameNote = (a: TeamNote, b: TeamNote) => a.rating === b.rating && a.note === b.note
  && a.strengths.join('\n') === b.strengths.join('\n') && a.weaknesses.join('\n') === b.weaknesses.join('\n');

/** Sets a team's note; a note left empty is removed (and the deletion remembered). */
export function setTeamNote(store: ScoutingStore, eventId: string, team: string, patch: NotePatch, now: string): ScoutingStore {
  const t = teamKey(team);
  const e0 = store.events[eventId];
  if (!e0 || !validTeam(t)) return store;
  const old = e0.teams[t];
  const next = cleanNote({ ...(old ?? { rating: null, strengths: [], weaknesses: [], note: '' }), ...patch, updatedAt: now });
  if (!next && !old) return store;   // nothing there, nothing to save
  if (next && old && sameNote(next, old)) return store;   // nothing changed: keep its time
  return withEvent(store, eventId, e => {
    const teams = { ...e.teams };
    const deleted = { ...e.deleted };
    if (next) { teams[t] = next; delete deleted[t]; } else { delete teams[t]; deleted[t] = now; }
    return { ...e, teams, deleted, updatedAt: now };
  });
}

/** Adds the team to the end of the pick list, or removes it. */
export function togglePick(store: ScoutingStore, eventId: string, team: string, now: string): ScoutingStore {
  const t = teamKey(team);
  return withEvent(store, eventId, e => ({
    ...e,
    pickList: e.pickList.includes(t) ? e.pickList.filter(x => x !== t) : [...e.pickList, t],
    pickUpdatedAt: now,
    updatedAt: now,
  }));
}

/** Moves a team up (delta -1) or down (+1) the pick list. */
export function movePick(store: ScoutingStore, eventId: string, team: string, delta: number, now: string): ScoutingStore {
  const t = teamKey(team);
  const list0 = store.events[eventId]?.pickList ?? [];
  const i0 = list0.indexOf(t);
  if (i0 < 0 || i0 + delta < 0 || i0 + delta >= list0.length) return store;   // nothing to move
  return withEvent(store, eventId, e => {
    const i = e.pickList.indexOf(t);
    const j = i + delta;
    const list = [...e.pickList];
    [list[i], list[j]] = [list[j], list[i]];
    return { ...e, pickList: list, pickUpdatedAt: now, updatedAt: now };
  });
}

/** Marks a team as already picked by someone else (or available again). */
export function setUnavailable(store: ScoutingStore, eventId: string, team: string, taken: boolean, now: string): ScoutingStore {
  const t = teamKey(team);
  return withEvent(store, eventId, e => ({
    ...e,
    unavailable: taken ? [...new Set([...e.unavailable, t])] : e.unavailable.filter(x => x !== t),
    pickUpdatedAt: now,
    updatedAt: now,
  }));
}

/** Clears the "taken" marks (a new alliance selection). */
export function resetUnavailable(store: ScoutingStore, eventId: string, now: string): ScoutingStore {
  return withEvent(store, eventId, e => ({ ...e, unavailable: [], pickUpdatedAt: now, updatedAt: now }));
}

export function removeEvent(store: ScoutingStore, eventId: string): ScoutingStore {
  if (!store.events[eventId]) return store;
  const events = { ...store.events };
  delete events[eventId];
  return { ...store, events };
}

const eventTime = (e: EventScouting) => Date.parse(e.start ?? '') || Date.parse(e.updatedAt) || 0;

/** Events, most recent first. */
export function eventList(store: ScoutingStore): EventScouting[] {
  return Object.values(store.events).sort((a, b) => eventTime(b) - eventTime(a));
}

/** A team's notes at other events of the same program, most recent event first. */
export function teamHistory(store: ScoutingStore, team: string, matchType: ScoutProgram, exceptEventId?: string) {
  const t = teamKey(team);
  return eventList(store)
    .filter(e => e.eventId !== exceptEventId && e.matchType === matchType && e.teams[t])
    .map(e => ({ eventId: e.eventId, eventName: e.eventName, start: e.start, note: e.teams[t] }));
}

// ---- Export / import -------------------------------------------------------

export const EXPORT_KIND = 'vex-scouting-notes';

export interface ScoutingExport {
  kind: typeof EXPORT_KIND;
  version: 1;
  exportedAt: string;
  events: Record<string, EventScouting>;
}

export function exportStore(store: ScoutingStore, eventIds: string[] | null, now: string): ScoutingExport {
  const events: Record<string, EventScouting> = {};
  for (const e of Object.values(store.events)) if (!eventIds || eventIds.includes(e.eventId)) events[e.eventId] = e;
  return { kind: EXPORT_KIND, version: 1, exportedAt: now, events };
}

export interface ImportSummary {
  events: number;        // events in the file
  newEvents: number;
  added: number;         // team notes that were not here
  updated: number;       // newer than the note here
  removed: number;       // deleted in the file after the note here was written
  kept: number;          // the note here is newer or the same
  skipped: number;       // notes for an event that is a different program here (VRC / VEX IQ)
  eventsSkipped: number; // events left out: the file has too many
}

export class ImportError extends Error {}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The result of an import, in words. */
export function describeImport(s: ImportSummary): string {
  const parts = [`${plural(s.added, 'new note')}`, `${plural(s.updated, 'newer note')}`];
  if (s.removed) parts.push(`${plural(s.removed, 'note')} deleted by your teammate`);
  let text = `Imported ${s.events === 1 ? '1 event' : `${s.events} events`}${s.newEvents ? ` (${s.newEvents} new)` : ''}: ${parts.join(', ')}.`;
  if (s.kept) text += ` Kept ${plural(s.kept, 'note')} of yours that ${s.kept === 1 ? 'was' : 'were'} newer or the same.`;
  if (s.skipped) text += ` Skipped ${plural(s.skipped, 'note')} for an event that is a different program here.`;
  if (s.eventsSkipped) text += ` The file has too many events: ${plural(s.eventsSkipped, 'event')} left out.`;
  return text;
}

const later = (a: string | null, b: string | null) => (Date.parse(a ?? '') || 0) > (Date.parse(b ?? '') || 0);

/**
 * Merges an exported file into the store. Per team the latest change wins: a
 * note, or its deletion. The pick list comes from whichever side changed it last.
 */
export function importInto(store: ScoutingStore, raw: string): { store: ScoutingStore; summary: ImportSummary } {
  if (raw.length > IMPORT_MAX_BYTES) throw new ImportError('This file is too large to be a scouting notes export.');
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new ImportError('This file is not a scouting notes export (not JSON).'); }
  if (!isObj(data) || data.kind !== EXPORT_KIND) throw new ImportError('This file is not a VEX Scouting notes export.');
  const inFile = isObj(data.events) ? Object.keys(data.events).length : 0;
  const incoming = cleanEvents(data.events, { events: IMPORT_EVENTS_MAX, teams: IMPORT_TEAMS_MAX });
  const summary: ImportSummary = { events: 0, newEvents: 0, added: 0, updated: 0, removed: 0, kept: 0, skipped: 0,
    eventsSkipped: Math.max(0, inFile - IMPORT_EVENTS_MAX) };
  const events = { ...store.events };
  for (const inc of Object.values(incoming.events)) {
    const cur = events[inc.eventId];
    summary.events++;
    if (!cur) {
      events[inc.eventId] = inc;
      summary.newEvents++;
      summary.added += Object.keys(inc.teams).length;
      continue;
    }
    if (cur.matchType !== inc.matchType) { summary.skipped += Object.keys(inc.teams).length; continue; }
    const teams = { ...cur.teams };
    const deleted = { ...cur.deleted };
    for (const [t, n] of Object.entries(inc.teams)) {
      const mine = teams[t];
      const myTime = mine?.updatedAt ?? deleted[t] ?? null;
      if (!myTime) { teams[t] = n; summary.added++; }
      else if (later(n.updatedAt, myTime)) { teams[t] = n; delete deleted[t]; if (mine) summary.updated++; else summary.added++; }
      else summary.kept++;
    }
    for (const [t, at] of Object.entries(inc.deleted)) {
      const mine = teams[t];
      if (mine && later(at, mine.updatedAt)) { delete teams[t]; deleted[t] = at; summary.removed++; }
      else if (!mine && later(at, deleted[t] ?? null)) deleted[t] = at;
    }
    const theirPicks = later(inc.pickUpdatedAt, cur.pickUpdatedAt);
    events[inc.eventId] = {
      ...cur,
      eventName: /^Event \d+$/.test(cur.eventName) ? inc.eventName : cur.eventName,
      start: cur.start ?? inc.start,
      season: cur.season ?? inc.season,
      teams,
      deleted,
      ...(theirPicks ? { pickList: inc.pickList, unavailable: inc.unavailable, pickUpdatedAt: inc.pickUpdatedAt } : {}),
      updatedAt: later(inc.updatedAt, cur.updatedAt) ? inc.updatedAt : cur.updatedAt,
    };
  }
  return { store: { ...store, events }, summary };
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Quote everything; a leading = + - @ tab or CR would run as a formula in a spreadsheet
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/**
 * One event's notes as CSV: the given teams in order (with or without a note),
 * then any team noted or on the pick list that isn't in it (e.g. no longer registered).
 */
export function eventCsv(e: EventScouting, teams: { teamNumber: string; teamName?: string | null }[]): string {
  const pick = (t: string) => { const i = e.pickList.indexOf(t); return i < 0 ? '' : i + 1; };
  const vrc = e.matchType === 'VRC';
  const header = ['Team', 'Name', 'My rating', 'Strengths', 'Weaknesses', 'Notes', ...(vrc ? ['Pick #', 'Taken'] : []), 'Updated'];
  const listed = new Set(teams.map(t => teamKey(t.teamNumber)));
  const others = [...new Set([...Object.keys(e.teams), ...e.pickList, ...e.unavailable])]
    .filter(t => !listed.has(t)).map(t => ({ teamNumber: t, teamName: '' }));
  const rows = [...teams, ...others].map(({ teamNumber, teamName }) => {
    const t = teamKey(teamNumber);
    const n = e.teams[t];
    return [t, teamName ?? '', n?.rating ?? '', n?.strengths.join('; ') ?? '', n?.weaknesses.join('; ') ?? '', n?.note ?? '',
      ...(vrc ? [pick(t), e.unavailable.includes(t) ? 'yes' : ''] : []), n?.updatedAt ?? ''];
  });
  return [header, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
}
