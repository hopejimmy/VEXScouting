// Old link to scouting an event: now the event hub's Scouting tab.

import { redirect } from 'next/navigation';
import { legacyHubHref } from '@/lib/eventHub';

export default async function ScoutEventRedirect({ params, searchParams }: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { eventId } = await params;
  redirect(legacyHubHref('scout', eventId, await searchParams));
}
