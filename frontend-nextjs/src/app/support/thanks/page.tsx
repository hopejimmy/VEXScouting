// Where Stripe sends a donor after paying (?session_id=cs_...).
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ThanksPage } from '@/components/support/ThanksView';
import { SUPPORT_PAGE_ON } from '@/lib/support';

export const metadata: Metadata = {
  title: 'Thank you | VEX Scouting',
  robots: { index: false },
};

export default function Page() {
  if (!SUPPORT_PAGE_ON) notFound();
  return <ThanksPage />;
}
