// Small "Support VEX Scouting" card for the home page. Shown only when the
// support pages are on (NEXT_PUBLIC_SUPPORT_ON=on at build time).

import Link from 'next/link';
import { Heart, Server, RefreshCw, Sparkles } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { SUPPORT_PAGE_ON } from '@/lib/support';

export function SupportCard() {
  if (!SUPPORT_PAGE_ON) return null;

  return (
    <Card data-testid="support-card" className="mx-auto max-w-3xl border-rose-200 bg-gradient-to-r from-rose-50 via-white to-purple-50 p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h4 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
            <Heart className="h-5 w-5 text-rose-500" aria-hidden /> Support VEX Scouting
          </h4>
          <p className="mt-1 text-sm leading-relaxed text-gray-600">
            VEX Scouting is free for every team, with no ads. If it helps your team, a parent or coach can give
            a one-time or monthly gift from C$1 to keep it running.
          </p>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-gray-500">
            <li className="flex items-center gap-1"><Server className="h-3.5 w-3.5" aria-hidden /> Servers</li>
            <li className="flex items-center gap-1"><RefreshCw className="h-3.5 w-3.5" aria-hidden /> Daily data updates</li>
            <li className="flex items-center gap-1"><Sparkles className="h-3.5 w-3.5" aria-hidden /> New features</li>
          </ul>
        </div>
        <Link
          href="/support"
          className="inline-flex flex-none items-center justify-center gap-2 rounded-lg bg-rose-500 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-rose-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:ring-offset-2"
        >
          <Heart className="h-4 w-4" aria-hidden /> Support
        </Link>
      </div>
    </Card>
  );
}
