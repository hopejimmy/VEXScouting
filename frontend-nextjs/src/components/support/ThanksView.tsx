'use client';

// /support/thanks?session_id=cs_...: where Stripe sends a donor after paying.
// Shows the gift from GET /api/support/session/:id and marks this browser as
// a supporter (the support reminder never shows here again).

import { Suspense, useEffect } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Clock, Heart, Home } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { Footer } from '@/components/navigation/Footer';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useSupportConfig, useSupportSession } from '@/hooks/useSupport';
import { SUPPORTED_KEY, formatMoney, intervalText, thanksState } from '@/lib/support';

export function ThanksPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50">
      <Header />
      <main className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
        <Suspense fallback={<Skeleton className="h-48 w-full" />}>
          <ThanksBody />
        </Suspense>
      </main>
      <Footer />
    </div>
  );
}

function ThanksBody() {
  const sessionId = useSearchParams().get('session_id');
  const { data: session, isPending, isError } = useSupportSession(sessionId);
  const { data: config } = useSupportConfig();
  const state = thanksState(session, isError || !sessionId);

  useEffect(() => {
    if (state !== 'paid') return;
    try { window.localStorage.setItem(SUPPORTED_KEY, new Date().toISOString()); } catch { /* private mode */ }
  }, [state]);

  if (sessionId && isPending) return <Skeleton className="h-48 w-full" />;

  const amount = session?.amount != null && session.currency ? formatMoney(session.amount, session.currency) : null;
  const monthly = session?.interval === 'month';
  const portalUrl = config?.enabled ? config.portalUrl : null;

  return (
    <Card className="p-8 text-center" data-testid="support-thanks" data-state={state}>
      {state === 'unpaid' ? (
        <>
          <h1 className="text-2xl font-bold text-gray-900">This payment wasn&apos;t completed</h1>
          <p className="mt-2 text-gray-600">Nothing was charged. You can try again whenever you like.</p>
          <Button asChild size="lg" className="mt-6"><Link href="/support">Back to Support</Link></Button>
        </>
      ) : (
        <>
          {state === 'processing'
            ? <Clock className="mx-auto h-12 w-12 text-amber-500" aria-hidden />
            : <Heart className="mx-auto h-12 w-12 text-rose-500" aria-hidden />}
          <h1 className="mt-3 text-3xl font-bold text-gray-900">Thank you!</h1>
          {state === 'paid' && amount && (
            <p className="mt-3 text-lg text-gray-800" data-testid="support-thanks-amount">
              {monthly
                ? <>Your support of <strong>{amount}</strong> every month helps keep VEX Scouting free for every team.</>
                : <>Your <strong>{amount}</strong> {intervalText('once')} gift helps keep VEX Scouting free for every team.</>}
            </p>
          )}
          {state === 'paid' && !amount && <p className="mt-3 text-lg text-gray-800">Your gift helps keep VEX Scouting free for every team.</p>}
          {state === 'processing' && (
            <p className="mt-3 text-gray-700" data-testid="support-thanks-processing">Your payment is still being processed. Stripe will email your receipt once it goes through.</p>
          )}
          {state === 'unknown' && (
            <p className="mt-3 text-gray-700">If your payment went through, Stripe will email you a receipt.</p>
          )}
          {state === 'paid' && <p className="mt-2 text-sm text-gray-600">A receipt is on its way to your email from Stripe.</p>}
          {monthly && portalUrl && (
            <p className="mt-4 text-sm text-gray-600">
              Need to change or cancel later? Use the link in your receipt, or <a className="text-blue-600 hover:underline" href={portalUrl} target="_blank" rel="noopener noreferrer">manage your gift here</a>.
            </p>
          )}
          <Button asChild size="lg" className="mt-6"><Link href="/"><Home /> Back to VEX Scouting</Link></Button>
        </>
      )}
    </Card>
  );
}
