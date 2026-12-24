// Helpers for the Support pages (/support, /support/thanks): reading a typed
// amount, the optional "cover the card fee" top-up, checks against the
// backend's limits, and money formatting. Pure functions, unit tested.

/** The pages exist only when built with NEXT_PUBLIC_SUPPORT_ON=on (off by default). */
export const SUPPORT_PAGE_ON = process.env.NEXT_PUBLIC_SUPPORT_ON === 'on';

/** Optional email for gifts above the maximum or sponsorships (NEXT_PUBLIC_SUPPORT_CONTACT). */
export const SUPPORT_CONTACT = process.env.NEXT_PUBLIC_SUPPORT_CONTACT || '';

/** From this amount the confirmation shows the total in large type. */
export const BIG_GIFT_CENTS = 10_000;

/** Stripe's Canadian card fee, used for the optional top-up (an estimate: international cards cost more). */
export const CARD_FEE_PERCENT = 0.029;
export const CARD_FEE_FIXED_CENTS = 30;

/** Set in localStorage on the thank-you page; the support reminder never shows again on that device. */
export const SUPPORTED_KEY = 'vexscouting.supported';

export type SupportInterval = 'once' | 'month';

/** GET /api/support/config */
export interface SupportConfig {
  enabled: boolean;
  currency: string;
  minCents: number;
  maxCents: number;
  presets: number[];
  intervals: SupportInterval[];
  portalUrl: string | null;
}

/** GET /api/support/session/:id */
export interface SupportSession {
  status: 'open' | 'complete' | 'expired';
  paid: boolean;
  interval: SupportInterval;
  amount: number | null;
  currency: string | null;
}

/**
 * A typed dollar amount → whole cents, or null when it isn't one.
 * English and French Canadian ways of writing it both work:
 *   "5", "5.5", "5.50", "$5", "C$5", "1,000", "1,000.50"   (comma groups thousands)
 *   "5,50", "5,50 $", "1 000", "1 000,50 $"               (comma is the decimal mark)
 * Anything ambiguous or malformed ("1,0,0", "0,500", "5.555", "-5") is not an amount.
 */
export function parseDollars(text: string): number | null {
  let t = text.trim().replace(/^c?\$\s*/i, '').replace(/\s*\$$/, '').trim();
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d{1,2})?$/.test(t)) t = t.replace(/,/g, '');                       // 1,000.50
  else if (/^[1-9]\d{0,2}([ \u00a0\u202f]\d{3})+(,\d{1,2})?$/.test(t)) t = t.replace(/[ \u00a0\u202f]/g, '').replace(',', '.');   // 1 000,50
  else if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(',', '.');                                    // 5,50
  if (!/^\d+(\.\d{1,2})?$/.test(t) && !/^\.\d{1,2}$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  const cents = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Cents → "C$5", "C$5.50", "C$1,000". */
export function formatCad(cents: number): string {
  const dollars = Math.floor(cents / 100);
  const rest = cents % 100;
  return `C$${dollars.toLocaleString('en-CA')}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`;
}

/**
 * An amount in Stripe's smallest unit for that currency → text. CAD uses
 * formatCad; others (Adaptive Pricing charges donors in their own currency)
 * use the currency's own decimals, so ¥500 is not shown as ¥5.00.
 */
export function formatMoney(amount: number, currency: string): string {
  const code = currency.toUpperCase();
  if (code === 'CAD') return formatCad(amount);
  try {
    const fmt = new Intl.NumberFormat('en-CA', { style: 'currency', currency: code });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    return fmt.format(amount / 10 ** digits);
  } catch {
    return `${(amount / 100).toFixed(2)} ${code}`;
  }
}

/** The top-up that covers the card fee: total = (gift + 30¢) / (1 − 2.9%), rounded up to the cent. */
export function feeCents(giftCents: number): number {
  return Math.ceil((giftCents + CARD_FEE_FIXED_CENTS) / (1 - CARD_FEE_PERCENT)) - giftCents;
}

export function totalCents(giftCents: number, coverFee: boolean): number {
  return coverFee ? giftCents + feeCents(giftCents) : giftCents;
}

export type AmountCheck = { ok: true; total: number } | { ok: false; message: string };

/** The gift (and top-up) against the backend's limits, with a message to show when it doesn't fit. */
export function checkAmount(giftCents: number | null, coverFee: boolean, cfg: Pick<SupportConfig, 'minCents' | 'maxCents'>): AmountCheck {
  if (giftCents === null || !Number.isInteger(giftCents)) return { ok: false, message: 'Enter an amount, like 5 or 12.50.' };
  if (giftCents < cfg.minCents) return { ok: false, message: `The smallest gift is ${formatCad(cfg.minCents)}.` };
  if (giftCents > cfg.maxCents) return { ok: false, message: `The largest gift here is ${formatCad(cfg.maxCents)}.` };
  const total = totalCents(giftCents, coverFee);
  if (total > cfg.maxCents) {
    return { ok: false, message: `With the card fee added the total is over ${formatCad(cfg.maxCents)}. Untick the fee box or lower the amount.` };
  }
  return { ok: true, total };
}

export const intervalText = (interval: SupportInterval) => (interval === 'month' ? 'every month' : 'one-time');

/** What the thank-you page says: thanks (paid), still processing (delayed methods), not completed, or unknown (lookup failed). */
export function thanksState(session: SupportSession | undefined, failed: boolean): 'paid' | 'processing' | 'unpaid' | 'unknown' {
  if (failed || !session) return 'unknown';
  if (session.paid) return 'paid';
  if (session.status === 'complete') return 'processing';
  return 'unpaid';
}
