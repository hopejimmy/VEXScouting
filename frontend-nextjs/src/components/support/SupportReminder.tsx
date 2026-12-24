'use client';

// A small banner at the bottom of the screen after 30 minutes of use, asking
// for support once (rules in lib/supportReminder.ts). It never blocks the page
// or takes the focus. The count stays in this browser; nothing is sent.
// Mounted in the root layout, so it survives moving between pages. Only when
// the support pages are on, and only while the backend accepts gifts.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Heart } from 'lucide-react';
import { useSupportConfig } from '@/hooks/useSupport';
import { SUPPORT_PAGE_ON, SUPPORTED_KEY } from '@/lib/support';
import {
  REMINDER_KEY, TICK_MS, addUse, answered, isDue, parseReminder, showsReminder, type ReminderStore,
} from '@/lib/supportReminder';

export function SupportReminder() {
  return SUPPORT_PAGE_ON ? <ReminderTimer /> : null;
}

/** False when the browser blocks storage: an answer couldn't be remembered, so the banner isn't shown. */
function save(store: ReminderStore): boolean {
  try {
    localStorage.setItem(REMINDER_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

function ReminderTimer() {
  const pathname = usePathname();
  const [due, setDue] = useState(false);

  useEffect(() => {
    let since: number | null = null;   // counting from here; null while the page is hidden

    /** Reads the stored count, adds the visible time from `from` (null: none), and shows or hides the banner. */
    const update = (from: number | null) => {
      const now = Date.now();
      try {
        if (localStorage.getItem(SUPPORTED_KEY)) return setDue(false);
        const store = parseReminder(localStorage.getItem(REMINDER_KEY));
        const next = from === null ? store : addUse(store, from, now);
        setDue((next === store || save(next)) && isDue(next, now));
      } catch {
        setDue(false);   // storage blocked
      }
    };

    const tick = () => {
      const from = since;
      since = document.visibilityState === 'visible' ? Date.now() : null;
      update(from);
    };
    // Answered, or a gift made, in another tab. Only reads: counting here would
    // write, wake the other tab, and the two would keep waking each other.
    const onStorage = () => update(null);

    tick();
    const timer = window.setInterval(tick, TICK_MS);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('storage', onStorage);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const answer = useCallback(() => {
    save(answered(Date.now()));
    setDue(false);
  }, []);

  return due && showsReminder(pathname) ? <ReminderBanner onAnswer={answer} /> : null;
}

function ReminderBanner({ onAnswer }: { onAnswer: () => void }) {
  const { data: config } = useSupportConfig();
  if (!config?.enabled) return null;

  return (
    <aside
      aria-label="Support VEX Scouting"
      data-testid="support-reminder"
      className="fixed inset-x-3 bottom-3 z-40 mx-auto max-w-xl rounded-xl border border-rose-200 bg-white p-4 shadow-lg"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
        <p className="flex-1 text-sm leading-relaxed text-gray-700">
          <Heart className="mr-1.5 inline h-4 w-4 align-[-3px] text-rose-500" aria-hidden />
          VEX Scouting is free for every team, with no ads. If it helps your team, a parent or coach can chip in
          to keep it running.
        </p>
        <div className="flex flex-none items-center justify-end gap-2">
          <button
            type="button"
            onClick={onAnswer}
            className="rounded-lg px-3 py-2 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
          >
            Not now
          </button>
          <Link
            href="/support"
            onClick={onAnswer}
            className="rounded-lg bg-rose-500 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-rose-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:ring-offset-2"
          >
            Support
          </Link>
        </div>
      </div>
    </aside>
  );
}
