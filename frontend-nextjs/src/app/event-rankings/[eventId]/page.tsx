// Old link to an event's rankings: now the event hub's Teams tab (same team
// highlighted, same division, same way back).

import { redirect } from 'next/navigation';
import { legacyHubHref } from '@/lib/eventHub';

export default async function EventRankingsRedirect({ params, searchParams }: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { eventId } = await params;
  redirect(legacyHubHref('rankings', eventId, await searchParams));
}
