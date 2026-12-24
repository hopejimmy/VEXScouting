// Support VEX Scouting (donations). Built only with NEXT_PUBLIC_SUPPORT_ON=on;
// otherwise the route is a 404. See components/support/ and lib/support.ts.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SupportPage } from '@/components/support/SupportView';
import { SUPPORT_PAGE_ON } from '@/lib/support';

export const metadata: Metadata = {
  title: 'Support VEX Scouting',
  description: 'VEX Scouting is free for every team, with no ads. A small gift keeps it running and growing.',
};

export default function Page() {
  if (!SUPPORT_PAGE_ON) notFound();
  return <SupportPage />;
}
