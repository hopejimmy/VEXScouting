// Unit tests for the scouting notes store: `npm test` (node --test, Node 23.6+ runs TypeScript directly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyStore, parseStore, upsertEvent, setTeamNote, togglePick, movePick, setUnavailable, resetUnavailable,
  removeEvent, eventList, teamHistory, exportStore, importInto, ImportError, eventCsv, describeImport, EXPORT_KIND, IMPORT_MAX_BYTES,
  type ScoutingStore,
} from './scouting.ts';

const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-02T10:00:00.000Z';
const T3 = '2026-12-03T10:00:00.000Z';

const vrcEvent = (s: ScoutingStore = emptyStore(), id = '100', start = '2026-12-05T00:00:00Z') =>
  upsertEvent(s, { eventId: id, eventName: `Event name ${id}`, matchType: 'VRC', season: '204', start }, T1);

test('upsertEvent creates once, keeps notes, updates known details only', () => {
  let s = vrcEvent();
  s = setTeamNote(s, '100', '2429a', { rating: 4 }, T2);
  const again = upsertEvent(s, { eventId: '100', matchType: 'VRC' }, T3);
  assert.equal(again, s, 'nothing new: same object');
  const renamed = upsertEvent(s, { eventId: '100', eventName: 'New name', matchType: 'VRC' }, T3);
  assert.equal(renamed.events['100'].eventName, 'New name');
  assert.equal(renamed.events['100'].teams['2429A'].rating, 4);
});

test('setTeamNote: team keys upper case, patch merges, empty note removed, bad values cleaned', () => {
  let s = vrcEvent();
  s = setTeamNote(s, '100', ' 2429a ', { rating: 5, strengths: ['Strong auton', 'Strong auton', ' '] }, T2);
  assert.deepEqual(s.events['100'].teams['2429A'], { rating: 5, strengths: ['Strong auton'], weaknesses: [], note: '', updatedAt: T2 });
  s = setTeamNote(s, '100', '2429A', { note: 'fast' }, T3);
  assert.equal(s.events['100'].teams['2429A'].rating, 5, 'patch keeps rating');
  assert.equal(s.events['100'].teams['2429A'].updatedAt, T3);
  s = setTeamNote(s, '100', '2429A', { rating: 9 as number }, T3);
  assert.equal(s.events['100'].teams['2429A'].rating, null, 'rating outside 1-5 dropped');
  s = setTeamNote(s, '100', '2429A', { rating: null, strengths: [], note: '  ' }, T3);
  assert.equal(s.events['100'].teams['2429A'], undefined, 'empty note removed');
  assert.equal(setTeamNote(s, '999', '1A', { rating: 3 }, T3), s, 'unknown event: no change');
});

test('pick list: add, order, move bounds, remove, taken marks', () => {
  let s = vrcEvent();
  for (const t of ['1A', '2B', '3C']) s = togglePick(s, '100', t, T2);
  assert.deepEqual(s.events['100'].pickList, ['1A', '2B', '3C']);
  s = movePick(s, '100', '3C', -1, T2);
  assert.deepEqual(s.events['100'].pickList, ['1A', '3C', '2B']);
  assert.equal(movePick(s, '100', '1A', -1, T2), s, 'top cannot move up');
  assert.equal(movePick(s, '100', '2B', 1, T2), s, 'bottom cannot move down');
  s = togglePick(s, '100', '1a', T3);
  assert.deepEqual(s.events['100'].pickList, ['3C', '2B']);
  s = setUnavailable(s, '100', '2b', true, T3);
  s = setUnavailable(s, '100', '2B', true, T3);
  assert.deepEqual(s.events['100'].unavailable, ['2B']);
  s = setUnavailable(s, '100', '2B', false, T3);
  assert.deepEqual(s.events['100'].unavailable, []);
  s = setUnavailable(s, '100', '3C', true, T3);
  s = resetUnavailable(s, '100', T3);
  assert.deepEqual(s.events['100'].unavailable, []);
  assert.equal(s.events['100'].pickUpdatedAt, T3);
});

test('parseStore survives garbage and drops bad parts', () => {
  assert.deepEqual(parseStore(null), emptyStore());
  assert.deepEqual(parseStore('not json'), emptyStore());
  assert.deepEqual(parseStore('[1,2]'), emptyStore());
  const s = parseStore(JSON.stringify({ version: 1, events: {
    '100': { eventName: 'Ok', matchType: 'VRC', teams: { '1a': { rating: 3 }, '2B': { rating: 0 }, ['X'.repeat(30)]: { rating: 2 } },
      pickList: ['1a', 5, '1A'], updatedAt: 'nope' },
    'abc': { eventName: 'bad id' },
    '200': { matchType: 'VEXIQ', pickList: ['1A'], teams: 'x' },
  } }));
  assert.deepEqual(Object.keys(s.events).sort(), ['100', '200']);
  assert.deepEqual(Object.keys(s.events['100'].teams), ['1A'], 'empty and over-long team keys dropped');
  assert.deepEqual(s.events['100'].pickList, ['1A']);
  assert.equal(s.events['200'].eventName, 'Event 200');
  assert.deepEqual(s.events['200'].pickList, [], 'IQ has no pick list');
  // round trip
  assert.deepEqual(parseStore(JSON.stringify(s)), s);
});

test('eventList and teamHistory: most recent event first, same program, other events only', () => {
  let s = vrcEvent(emptyStore(), '100', '2026-11-01T00:00:00Z');
  s = vrcEvent(s, '200', '2026-12-01T00:00:00Z');
  s = upsertEvent(s, { eventId: '300', matchType: 'VEXIQ', start: '2026-12-10T00:00:00Z' }, T1);
  s = setTeamNote(s, '100', '1A', { rating: 2 }, T1);
  s = setTeamNote(s, '200', '1A', { rating: 4 }, T2);
  s = setTeamNote(s, '300', '1A', { rating: 5 }, T2);
  assert.deepEqual(eventList(s).map(e => e.eventId), ['300', '200', '100']);
  assert.deepEqual(teamHistory(s, '1a', 'VRC').map(h => [h.eventId, h.note.rating]), [['200', 4], ['100', 2]]);
  assert.deepEqual(teamHistory(s, '1A', 'VRC', '200').map(h => h.eventId), ['100']);
  assert.deepEqual(Object.keys(removeEvent(s, '100').events).sort(), ['200', '300']);
});

test('export / import: newer note wins per team, picks by pick time, summary counts', () => {
  let mine = vrcEvent();
  mine = setTeamNote(mine, '100', '1A', { rating: 2, note: 'mine old' }, T1);
  mine = setTeamNote(mine, '100', '2B', { rating: 5, note: 'mine new' }, T3);
  mine = togglePick(mine, '100', '2B', T3);

  let theirs = vrcEvent();
  theirs = setTeamNote(theirs, '100', '1A', { rating: 4, note: 'theirs newer' }, T2);
  theirs = setTeamNote(theirs, '100', '2B', { rating: 1, note: 'theirs older' }, T2);
  theirs = setTeamNote(theirs, '100', '3C', { rating: 3 }, T2);
  theirs = togglePick(theirs, '100', '3C', T2);   // older pick list than mine
  theirs = upsertEvent(theirs, { eventId: '200', eventName: 'Other', matchType: 'VRC' }, T2);
  theirs = setTeamNote(theirs, '200', '9Z', { note: 'x' }, T2);

  const file = JSON.stringify(exportStore(theirs, null, T3));
  const { store, summary } = importInto(mine, file);
  const t = store.events['100'].teams;
  assert.equal(t['1A'].note, 'theirs newer');
  assert.equal(t['2B'].note, 'mine new');
  assert.equal(t['3C'].rating, 3);
  assert.deepEqual(store.events['100'].pickList, ['2B'], 'my newer pick list kept');
  assert.ok(store.events['200']);
  assert.deepEqual(summary, { events: 2, newEvents: 1, added: 2, updated: 1, removed: 0, kept: 1, skipped: 0, eventsSkipped: 0 });
  // importing the same file again changes nothing
  const again = importInto(store, file);
  assert.deepEqual(again.summary, { events: 2, newEvents: 0, added: 0, updated: 0, removed: 0, kept: 4, skipped: 0, eventsSkipped: 0 });
  // export of one event only
  assert.deepEqual(Object.keys(exportStore(store, ['200'], T3).events), ['200']);
});

test('import: their newer pick list replaces mine; other program for the same id is ignored', () => {
  let mine = vrcEvent();
  mine = togglePick(mine, '100', '1A', T1);
  let theirs = vrcEvent();
  theirs = togglePick(theirs, '100', '5E', T2);
  theirs = setUnavailable(theirs, '100', '6F', true, T2);
  const r = importInto(mine, JSON.stringify(exportStore(theirs, null, T3)));
  assert.deepEqual(r.store.events['100'].pickList, ['5E']);
  assert.deepEqual(r.store.events['100'].unavailable, ['6F']);

  const iq = { kind: EXPORT_KIND, version: 1, exportedAt: T3,
    events: { '100': { eventId: '100', matchType: 'VEXIQ', eventName: 'IQ', teams: { '7G': { rating: 1, updatedAt: T3 } } } } };
  const r2 = importInto(mine, JSON.stringify(iq));
  assert.equal(r2.store.events['100'].teams['7G'], undefined);
  assert.equal(r2.summary.skipped, 1, 'reported as skipped, not as kept');
  assert.match(describeImport(r2.summary), /Skipped 1 note for an event that is a different program/);
});

test('deletions travel with the notes: an older copy does not bring a deleted note back', () => {
  let mine = vrcEvent();
  mine = setTeamNote(mine, '100', '1A', { rating: 3 }, T1);
  const oldFile = JSON.stringify(exportStore(mine, null, T1));
  mine = setTeamNote(mine, '100', '1A', { rating: null }, T2);          // I delete it
  assert.equal(mine.events['100'].teams['1A'], undefined);
  assert.equal(mine.events['100'].deleted['1A'], T2);
  let r = importInto(mine, oldFile);                                     // teammate's older copy
  assert.equal(r.store.events['100'].teams['1A'], undefined, 'stays deleted');
  assert.equal(r.summary.kept, 1);
  // a teammate's note written after my deletion does come in
  let theirs = vrcEvent();
  theirs = setTeamNote(theirs, '100', '1A', { rating: 5 }, T3);
  r = importInto(mine, JSON.stringify(exportStore(theirs, null, T3)));
  assert.equal(r.store.events['100'].teams['1A'].rating, 5);
  assert.equal(r.store.events['100'].deleted['1A'], undefined);
  // and a teammate's later deletion removes my older note
  const a = setTeamNote(vrcEvent(), '100', '2B', { rating: 4 }, T1);
  let b = setTeamNote(vrcEvent(), '100', '2B', { rating: 4 }, T1);
  b = setTeamNote(b, '100', '2B', { rating: null }, T2);
  r = importInto(a, JSON.stringify(exportStore(b, null, T3)));
  assert.equal(r.store.events['100'].teams['2B'], undefined);
  assert.equal(r.summary.removed, 1);
  // saving an empty note where there was none changes nothing
  assert.equal(setTeamNote(a, '100', '9Z', { note: ' ' }, T3), a);
  // nor does saving a note unchanged: it keeps its time
  assert.equal(setTeamNote(a, '100', '2B', { rating: 4 }, T3), a);
});

test('limits apply to imported files, not to notes already saved here', () => {
  const many: Record<string, unknown> = {};
  for (let i = 1; i <= 520; i++) many[String(i)] = { matchType: 'VRC', teams: { '1A': { rating: 3, updatedAt: T1 } } };
  assert.equal(Object.keys(parseStore(JSON.stringify({ version: 1, events: many })).events).length, 520, 'own store: all kept');
  const r = importInto(emptyStore(), JSON.stringify({ kind: EXPORT_KIND, events: many }));
  assert.equal(Object.keys(r.store.events).length, 500);
  assert.equal(r.summary.eventsSkipped, 20);
  assert.match(describeImport(r.summary), /20 events left out/);
});

test('upsertEvent takes the program from the event (a wrong guess is corrected)', () => {
  let s = upsertEvent(emptyStore(), { eventId: '7', matchType: 'VRC' }, T1);
  s = togglePick(s, '7', '1A', T1);
  s = upsertEvent(s, { eventId: '7', matchType: 'VEXIQ' }, T2);
  assert.equal(s.events['7'].matchType, 'VEXIQ');
  assert.deepEqual(s.events['7'].pickList, []);
});

test('import refuses a file over the size limit', () => {
  const big = JSON.stringify({ kind: EXPORT_KIND, events: {}, pad: 'x'.repeat(IMPORT_MAX_BYTES) });
  assert.throws(() => importInto(emptyStore(), big), /too large/);
});

test('import rejects files that are not an export', () => {
  assert.throws(() => importInto(emptyStore(), 'nope'), ImportError);
  assert.throws(() => importInto(emptyStore(), JSON.stringify({ events: {} })), ImportError);
  assert.throws(() => importInto(emptyStore(), JSON.stringify({ kind: 'something-else', events: {} })), ImportError);
});

test('eventCsv: all teams in order, quoting, no spreadsheet formulas, VRC pick columns', () => {
  let s = vrcEvent();
  s = setTeamNote(s, '100', '1A', { rating: 4, strengths: ['Reliable', 'Fast'], note: 'says "hi", =SUM(A1)' }, T2);
  s = togglePick(s, '100', '1A', T2);
  s = setUnavailable(s, '100', '2B', true, T2);
  s = setTeamNote(s, '100', '77X', { note: '\tcmd' }, T2);   // noted, no longer registered
  const csv = eventCsv(s.events['100'], [{ teamNumber: '2b', teamName: 'Two' }, { teamNumber: '1A', teamName: '=cmd' }]).split('\n');
  assert.equal(csv[0], '"Team","Name","My rating","Strengths","Weaknesses","Notes","Pick #","Taken","Updated"');
  assert.equal(csv[1], '"2B","Two","","","","","","yes",""');
  assert.equal(csv[2], `"1A","'=cmd","4","Reliable; Fast","","says ""hi"", =SUM(A1)","1","","${T2}"`);
  assert.equal(csv[3], `"77X","","","","","'\tcmd","","","${T2}"`, 'noted team not in the list comes last; tab neutralised');
  // a team on the pick list that is no longer registered keeps its pick number
  const s2 = togglePick(s, '100', '88Y', T3);
  assert.ok(eventCsv(s2.events['100'], []).split('\n').some(l => l.startsWith('"88Y","","","","","","2"')));
  const iq = upsertEvent(emptyStore(), { eventId: '5', matchType: 'VEXIQ' }, T1);
  assert.equal(eventCsv(iq.events['5'], []).split(',').length, 7, 'IQ: no pick columns');
});
