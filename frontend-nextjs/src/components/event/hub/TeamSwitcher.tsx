'use client';

// The event hub's "Following: 1234A ▾" panel: pick the team followed at this
// event (my teams attending first, or search the event's teams), or no one.
// A bottom sheet on phones, a dialog on larger screens.

import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Heart, Search, UserCheck, UserX, X } from 'lucide-react';
import { searchTeams } from '@/lib/eventHub';
import type { FollowedTeam } from '@/lib/myTeam';
import type { EventRanking } from '@/types/skills';

export interface TeamSwitcherProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The event's teams; undefined while loading */
  teams: EventRanking[] | undefined;
  teamsError: boolean;
  followed: FollowedTeam | null;
  /** My teams at this event (followed first, then favorites) */
  mine: FollowedTeam[];
  onPick: (team: FollowedTeam | null) => void;
}

const SHOWN = 50;
const row = 'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500';

export function TeamSwitcher(props: TeamSwitcherProps) {
  const { open, onOpenChange } = props;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
        <Dialog.Content
          className="fixed inset-x-0 bottom-0 z-[71] flex max-h-[85dvh] flex-col rounded-t-xl bg-white shadow-xl
                     sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[calc(100%-2rem)] sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-lg">
          {/* Mounted only while open: the search starts empty each time */}
          {open && <SwitcherBody {...props} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SwitcherBody({ teams, teamsError, followed, mine, onPick }: TeamSwitcherProps) {
  const [query, setQuery] = useState('');
  const matching = teams ? searchTeams(teams, query, Infinity) : [];
  const found = matching.slice(0, SHOWN);
  const total = teams?.length ?? 0;
  const mineSet = new Set(mine.map(t => t.number));

  const teamButton = (t: FollowedTeam, favorite: boolean) => {
    const current = followed?.number === t.number;
    return (
      <button type="button" className={row} onClick={() => onPick(t)} aria-current={current || undefined}>
        <span className="w-16 shrink-0 font-semibold text-gray-900">{t.number}</span>
        <span className="min-w-0 flex-1 truncate text-gray-600">{t.name}</span>
        {favorite && !current && <Heart className="h-4 w-4 shrink-0 text-rose-500" aria-label="favorite" />}
        {current && <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-indigo-700"><Check className="h-4 w-4" aria-hidden="true" />Following</span>}
      </button>
    );
  };

  return (
    <>
      <div className="flex items-start justify-between gap-4 border-b px-5 py-4">
        <div className="min-w-0">
          <Dialog.Title className="text-lg font-semibold text-gray-900">Follow a team at this event</Dialog.Title>
          <Dialog.Description className="text-sm text-gray-500">
            Its matches are under My team and it is highlighted on every tab. It also becomes your team for the next event.
          </Dialog.Description>
        </div>
        <Dialog.Close className="rounded p-1 text-gray-500 hover:bg-gray-100" aria-label="Close">
          <X className="h-5 w-5" />
        </Dialog.Close>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {mine.length > 0 && (
          <section aria-labelledby="switch-mine" className="mb-3">
            <h3 id="switch-mine" className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">My teams here</h3>
            <ul>{mine.map(t => <li key={t.number}>{teamButton(t, t.number !== followed?.number)}</li>)}</ul>
          </section>
        )}

        <section aria-labelledby="switch-all">
          <h3 id="switch-all" className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
            All teams at this event{teams ? ` (${total})` : ''}
          </h3>
          <div className="relative px-3 pb-2">
            <Search className="pointer-events-none absolute left-6 top-2.5 h-4 w-4 text-gray-400" aria-hidden="true" />
            <input type="search" value={query} onChange={e => setQuery(e.target.value)} maxLength={40}
              aria-label="Search teams at this event" placeholder="Team number or name"
              className="w-full rounded-md border border-gray-300 py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200" />
          </div>
          {teamsError ? (
            <p className="px-3 py-2 text-sm text-red-700">Could not load this event&apos;s teams. Try again later.</p>
          ) : !teams ? (
            <p className="px-3 py-2 text-sm text-gray-500">Loading teams…</p>
          ) : found.length === 0 ? (
            <p className="px-3 py-2 text-sm text-gray-500">{total === 0 ? 'No teams are registered yet.' : `No team matches “${query.trim()}”.`}</p>
          ) : (
            <ul aria-label="Teams at this event">
              {found.map(t => <li key={t.teamNumber}>{teamButton({ number: t.teamNumber.toUpperCase(), name: t.teamName ?? '' }, mineSet.has(t.teamNumber.toUpperCase()))}</li>)}
            </ul>
          )}
          {found.length < matching.length && (
            <p className="px-3 pt-1 text-xs text-gray-500">Showing the first {found.length}: type more to narrow.</p>
          )}
        </section>
      </div>

      <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
        {followed ? (
          <button type="button" onClick={() => onPick(null)}
            className="inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-gray-700 hover:bg-gray-100">
            <UserX className="h-4 w-4" aria-hidden="true" />Follow no one at this event
          </button>
        ) : (
          <span className="inline-flex items-center gap-2 text-sm text-gray-500"><UserCheck className="h-4 w-4" aria-hidden="true" />Not following a team here</span>
        )}
        <Dialog.Close className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50">Close</Dialog.Close>
      </div>
    </>
  );
}
