'use client';

// /support: pick an amount (presets or your own), one-time or monthly, an
// optional top-up that covers the card fee, then a confirmation step before
// Stripe's hosted payment page. Limits come from GET /api/support/config and
// are checked again on the server.

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Heart, Lock, RefreshCw, Server, Sparkles, Zap } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { Footer } from '@/components/navigation/Footer';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { startCheckout, useSupportConfig } from '@/hooks/useSupport';
import {
  BIG_GIFT_CENTS, SUPPORT_CONTACT, checkAmount, feeCents, formatCad, intervalText, parseDollars,
  type SupportConfig, type SupportInterval,
} from '@/lib/support';
import { cn } from '@/lib/utils';

export function SupportPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50">
      <Header />
      <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        <h1 className="flex items-center gap-2 text-3xl font-bold text-gray-900">
          <Heart className="h-7 w-7 text-rose-500" aria-hidden /> Support VEX Scouting
        </h1>
        <p className="mt-2 text-gray-600">
          VEX Scouting is free for every team, with no ads. If it helps your team, a small gift keeps it running and growing.
        </p>
        <p className="mt-2 text-sm text-gray-600" data-testid="support-independent">
          VEX Scouting is an independent website. It is not affiliated with, sponsored by, or endorsed by VEX Robotics.
        </p>
        <Suspense fallback={<FormSkeleton />}>
          <SupportBody />
        </Suspense>
      </main>
      <Footer />
    </div>
  );
}

function SupportBody() {
  const canceled = useSearchParams().get('canceled') === '1';
  const { data: config, isPending, isError, refetch } = useSupportConfig();

  return (
    <>
      {canceled && (
        <p role="status" data-testid="support-canceled" className="mt-6 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Payment canceled. Nothing was charged.
        </p>
      )}
      <WhereItGoes />
      {isPending ? <FormSkeleton /> : isError ? (
        <Card className="mt-6 p-6 text-center">
          <p className="text-gray-700">Couldn&apos;t load this page. Please try again.</p>
          <Button variant="outline" className="mt-3" onClick={() => refetch()}><RefreshCw /> Try again</Button>
        </Card>
      ) : !config.enabled ? (
        <Card className="mt-6 p-6 text-center" data-testid="support-closed">
          <p className="text-gray-700">Support isn&apos;t open yet. Please check back soon.</p>
        </Card>
      ) : (
        <GiftForm config={config} />
      )}
      <FinePrint portalUrl={config?.enabled ? config.portalUrl : null} />
    </>
  );
}

function WhereItGoes() {
  const items = [
    { icon: Server, text: 'Servers and the database behind every page' },
    { icon: Zap, text: 'Live match data during events' },
    { icon: Sparkles, text: 'New features for teams, parents and coaches' },
  ];
  return (
    <Card className="mt-6 p-5">
      <h2 className="font-semibold text-gray-900">Where your support goes</h2>
      <ul className="mt-3 space-y-2">
        {items.map(({ icon: Icon, text }) => (
          <li key={text} className="flex items-center gap-2 text-sm text-gray-700"><Icon className="h-4 w-4 text-blue-600" aria-hidden /> {text}</li>
        ))}
      </ul>
    </Card>
  );
}

type Choice = { kind: 'preset'; cents: number } | { kind: 'custom' };

function GiftForm({ config }: { config: SupportConfig }) {
  const [interval, setHowOften] = useState<SupportInterval>('once');
  const [choice, setChoice] = useState<Choice>({ kind: 'preset', cents: config.presets[2] ?? config.presets[0] });
  const [customText, setCustomText] = useState('');
  const [coverFee, setCoverFee] = useState(false);
  const [step, setStep] = useState<'choose' | 'confirm'>('choose');
  const [touched, setTouched] = useState(false);

  const gift = choice.kind === 'preset' ? choice.cents : parseDollars(customText);
  const check = checkAmount(gift, coverFee, config);
  const fee = gift !== null && gift > 0 ? feeCents(gift) : 0;

  if (step === 'confirm' && check.ok && gift !== null) {
    return <Confirm gift={gift} total={check.total} interval={interval} coverFee={coverFee} onBack={() => setStep('choose')} />;
  }

  const showError = !check.ok && (choice.kind === 'preset' || touched || customText.trim() !== '');
  return (
    <Card className="mt-6 p-5" data-testid="support-form">
      <fieldset>
        <legend className="font-semibold text-gray-900">How often</legend>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {(['once', 'month'] as const).filter(i => config.intervals.includes(i)).map(i => (
            <button
              key={i}
              type="button"
              aria-pressed={interval === i}
              data-testid={`support-interval-${i}`}
              onClick={() => setHowOften(i)}
              className={cn('h-10 rounded-md border text-sm font-medium transition-colors',
                interval === i ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50')}
            >
              {i === 'once' ? 'One-time' : 'Monthly'}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="mt-5">
        <legend className="font-semibold text-gray-900">Amount (Canadian dollars)</legend>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {config.presets.map(cents => {
            const on = choice.kind === 'preset' && choice.cents === cents;
            return (
              <button
                key={cents}
                type="button"
                aria-pressed={on}
                data-testid={`support-preset-${cents}`}
                onClick={() => { setChoice({ kind: 'preset', cents }); setTouched(false); }}
                className={cn('h-11 rounded-md border text-base font-semibold transition-colors',
                  on ? 'border-blue-600 bg-blue-50 text-blue-700 ring-2 ring-blue-600' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50')}
              >
                {formatCad(cents)}
              </button>
            );
          })}
        </div>
        <label className="mt-3 block text-sm text-gray-700" htmlFor="support-custom">Or your own amount</label>
        <div className={cn('mt-1 flex h-11 items-center rounded-md border bg-white px-3',
          choice.kind === 'custom' ? 'border-blue-600 ring-2 ring-blue-600' : 'border-gray-300')}>
          <span className="text-gray-500" aria-hidden>C$</span>
          <input
            id="support-custom"
            data-testid="support-custom"
            inputMode="decimal"
            autoComplete="off"
            placeholder={`${config.minCents / 100} to ${(config.maxCents / 100).toLocaleString('en-CA')}`}
            value={customText}
            onFocus={() => setChoice({ kind: 'custom' })}
            onChange={e => { setChoice({ kind: 'custom' }); setCustomText(e.target.value); }}
            onBlur={() => setTouched(true)}
            aria-invalid={showError && choice.kind === 'custom'}
            aria-describedby="support-amount-msg"
            className="ml-1 h-full w-full bg-transparent text-base outline-none"
          />
        </div>
      </fieldset>

      {gift !== null && gift > 0 && (
        <label className="mt-4 flex items-start gap-2 text-sm text-gray-700">
          <Checkbox checked={coverFee} onCheckedChange={v => setCoverFee(v === true)} data-testid="support-cover-fee" className="mt-0.5" />
          <span>Add {formatCad(fee)} to help cover the card fee, so more of your {formatCad(gift)} reaches VEX Scouting.</span>
        </label>
      )}

      <p id="support-amount-msg" aria-live="polite" className={cn('mt-4 min-h-5 text-sm', showError ? 'text-red-600' : 'text-gray-600')} data-testid="support-amount-msg">
        {showError && !check.ok ? check.message
          : check.ok ? `${formatCad(check.total)} ${intervalText(interval)}${interval === 'month' ? ', until you cancel' : ''}` : ''}
      </p>

      <Button size="lg" className="mt-2 w-full" disabled={!check.ok} onClick={() => setStep('confirm')} data-testid="support-continue">
        Continue
      </Button>
    </Card>
  );
}

function Confirm({ gift, total, interval, coverFee, onBack }: { gift: number; total: number; interval: SupportInterval; coverFee: boolean; onBack: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const big = total >= BIG_GIFT_CENTS;
  const card = useRef<HTMLDivElement>(null);
  // On phones the form is taller than the screen: bring the confirmation into view
  useEffect(() => { card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, []);
  // The browser's Back button from Stripe can restore this page from its cache, still "busy"
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setBusy(false); };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      window.location.assign(await startCheckout(total, interval));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the payment. Please try again.');
      setBusy(false);
    }
  };

  return (
    <Card ref={card} className="mt-6 scroll-mt-20 p-6 text-center" data-testid="support-confirm">
      <h2 className="text-lg font-semibold text-gray-900">Please check your gift</h2>
      <p className="mt-3 text-gray-600">You&apos;re giving</p>
      <p className={cn('font-bold text-gray-900', big ? 'text-5xl sm:text-6xl' : 'text-4xl')} data-testid="support-confirm-amount">{formatCad(total)}</p>
      <p className="mt-1 text-lg font-medium text-gray-800" data-testid="support-confirm-interval">{intervalText(interval)}</p>
      {coverFee && <p className="mt-1 text-sm text-gray-600">{formatCad(gift)} plus {formatCad(total - gift)} for the card fee</p>}
      {big && <p className="mt-2 text-sm font-medium text-amber-700" data-testid="support-confirm-big">That&apos;s a large gift. Thank you! Please make sure the amount is right.</p>}
      {interval === 'month' && (
        <p className="mt-3 text-sm text-gray-600">Charged today, then on the same day every month until you cancel. You can cancel anytime from the link in your receipt email.</p>
      )}
      {error && <p role="alert" className="mt-4 text-sm text-red-600" data-testid="support-error">{error}</p>}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-center">
        <Button variant="outline" size="lg" onClick={onBack} disabled={busy} data-testid="support-back"><ArrowLeft /> Back</Button>
        <Button size="lg" onClick={pay} disabled={busy} data-testid="support-pay">
          <Lock /> {busy ? 'Opening secure payment…' : 'Continue to payment'}
        </Button>
      </div>
      <p className="mt-4 text-xs text-gray-500">Payments are handled by Stripe. VEX Scouting never sees your card details.</p>
    </Card>
  );
}

function FinePrint({ portalUrl }: { portalUrl: string | null }) {
  return (
    <div className="mt-6 space-y-2 text-sm text-gray-600">
      <p>Students: please ask a parent or guardian before giving.</p>
      <p>VEX Scouting is not a registered charity, so gifts are not tax-deductible and no tax receipt is issued. Nothing is given in return.</p>
      {SUPPORT_CONTACT && (
        <p>For larger gifts or sponsorships, email <a className="text-blue-600 hover:underline" href={`mailto:${SUPPORT_CONTACT}`}>{SUPPORT_CONTACT}</a>.</p>
      )}
      {portalUrl && (
        <p>Already giving monthly? <a className="text-blue-600 hover:underline" href={portalUrl} target="_blank" rel="noopener noreferrer" data-testid="support-portal">Change or cancel your gift</a>.</p>
      )}
      <p><Link href="/" className="text-blue-600 hover:underline">Back to VEX Scouting</Link></p>
    </div>
  );
}

function FormSkeleton() {
  return (
    <Card className="mt-6 space-y-3 p-5">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-11 w-full" />
      <Skeleton className="h-11 w-full" />
      <Skeleton className="h-10 w-full" />
    </Card>
  );
}
