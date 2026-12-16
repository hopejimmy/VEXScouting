'use client';

// Scouting one event (the page around ScoutEventView).

import { Suspense } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { ScoutEventView } from '@/components/event/ScoutEventView';

function ScoutEventPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const sp = useSearchParams();

  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <Link href="/scout" className="mb-4 inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900">
          <ArrowLeft className="h-4 w-4" /> All scouted events
        </Link>

        <ScoutEventView
          eventId={eventId}
          matchType={sp.get('matchType') || 'VRC'}
          season={sp.get('season') || undefined}
          eventName={sp.get('eventName')}
        />
      </main>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-screen"><Header /></div>}>
      <ScoutEventPage />
    </Suspense>
  );
}
