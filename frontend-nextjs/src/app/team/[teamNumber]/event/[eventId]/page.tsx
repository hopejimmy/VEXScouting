// Old link to a team's matches at an event: now the event hub's My team tab
// on that team.

import { redirect } from 'next/navigation';
import { legacyHubHref } from '@/lib/eventHub';

export default async function TeamEventRedirect({ params, searchParams }: {
  params: Promise<{ teamNumber: string; eventId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { teamNumber, eventId } = await params;
  redirect(legacyHubHref('team', eventId, await searchParams, teamNumber));
}
