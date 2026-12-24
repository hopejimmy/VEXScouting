// Unit tests for the Support page helpers: `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAmount, feeCents, formatCad, formatMoney, parseDollars, totalCents, intervalText, thanksState } from './support.ts';

const CFG = { minCents: 100, maxCents: 100_000 };

test('parseDollars: whole cents from what people type', () => {
  const cases: [string, number | null][] = [
    ['5', 500], ['5.5', 550], ['5.50', 550], ['  12.34 ', 1234], ['$5', 500], ['C$5', 500], ['c$ 7', 700],
    ['1,000', 100000], ['1,000.50', 100050], ['1000.00', 100000], ['.5', 50], ['0', 0], ['007', 700],
    // French Canadian: decimal comma, space thousands, trailing $
    ['5,555', 555500 /* English thousands: over the limit, rejected by checkAmount */], ['5,50', 550], ['5,5', 550], ['1,00', 100], ['5,50 $', 550], ['5 $', 500], ['1 000', 100000], ['1 000,50 $', 100050], ['1\u00a0000', 100000],
    ['', null], ['   ', null], ['-5', null], ['5.555', null], ['5.', null], ['abc', null], ['5e2', null], ['$', null],
    ['1,0,0', null], ['0,500', null], ['0,999', null], ['0 500', null], ['0,50', 50], ['05,50', 550], ['1,000,50', null], ['10 00', null], ['1,000,000.5.5', null], ['5,50.25', null],
  ];
  for (const [text, cents] of cases) assert.equal(parseDollars(text), cents, JSON.stringify(text));
});

test('formatCad: no decimals for whole dollars, thousands separators', () => {
  assert.equal(formatCad(100), 'C$1');
  assert.equal(formatCad(550), 'C$5.50');
  assert.equal(formatCad(534), 'C$5.34');
  assert.equal(formatCad(5), 'C$0.05');
  assert.equal(formatCad(100000), 'C$1,000');
  assert.equal(formatCad(123456), 'C$1,234.56');
});

test('formatMoney: CAD as C$, other currencies with their own decimals', () => {
  assert.equal(formatMoney(500, 'cad'), 'C$5');
  assert.equal(formatMoney(372, 'usd'), 'US$3.72');
  assert.equal(formatMoney(500, 'jpy'), 'JP¥500', 'yen has no minor unit');
  assert.match(formatMoney(2650, 'cny'), /26\.50/);
  assert.equal(formatMoney(100, 'not-a-currency'), '1.00 NOT-A-CURRENCY');
});

test('feeCents: the top-up that leaves the whole gift after 2.9% + 30¢', () => {
  assert.equal(feeCents(100), 34);
  assert.equal(feeCents(500), 46);
  assert.equal(feeCents(1000), 61);
  for (const gift of [100, 300, 500, 1000, 1234, 5000, 99_000]) {
    const total = totalCents(gift, true);
    const net = total - Math.round(total * 0.029) - 30;
    assert.ok(net >= gift && net <= gift + 1, `${gift}: net ${net}`);
  }
  assert.equal(totalCents(500, false), 500);
});

test('checkAmount: limits, with and without the fee top-up', () => {
  assert.deepEqual(checkAmount(500, false, CFG), { ok: true, total: 500 });
  assert.deepEqual(checkAmount(500, true, CFG), { ok: true, total: 546 });
  assert.deepEqual(checkAmount(100, false, CFG), { ok: true, total: 100 });
  assert.deepEqual(checkAmount(100_000, false, CFG), { ok: true, total: 100_000 });
  assert.match((checkAmount(null, false, CFG) as { message: string }).message, /Enter an amount/);
  assert.match((checkAmount(99, false, CFG) as { message: string }).message, /smallest gift is C\$1\./);
  assert.match((checkAmount(100_001, false, CFG) as { message: string }).message, /largest gift here is C\$1,000\./);
  assert.match((checkAmount(100_000, true, CFG) as { message: string }).message, /card fee added the total is over C\$1,000/);
  assert.equal(checkAmount(97_000, true, CFG).ok, true, 'just fits with the fee');
  assert.equal(checkAmount(undefined as unknown as number, false, CFG).ok, false, 'no amount (e.g. no presets)');
  assert.equal(checkAmount(5.5, false, CFG).ok, false, 'not whole cents');
});

test('intervalText', () => {
  assert.equal(intervalText('once'), 'one-time');
  assert.equal(intervalText('month'), 'every month');
});

test('thanksState: paid, processing, not completed, unknown', () => {
  const s = (over: object) => ({ status: 'complete', paid: true, interval: 'once', amount: 500, currency: 'cad', ...over }) as const;
  assert.equal(thanksState(s({}), false), 'paid');
  assert.equal(thanksState(s({ paid: false }), false), 'processing', 'delayed payment method');
  assert.equal(thanksState(s({ status: 'open', paid: false }), false), 'unpaid');
  assert.equal(thanksState(s({ status: 'expired', paid: false }), false), 'unpaid');
  assert.equal(thanksState(undefined, false), 'unknown');
  assert.equal(thanksState(s({}), true), 'unknown', 'lookup failed');
});
