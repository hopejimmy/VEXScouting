// Tests for voluntary support (services/support.js): input checks, Checkout
// Session parameters, which Stripe events record a donation, webhook
// signatures (Stripe's own signing helper, fake key), and the Stripe product
// being created once. The donations table test needs a throwaway Postgres:
// TEST_DATABASE_URL=postgres://... node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import fs from 'node:fs';
import Stripe from 'stripe';
import {
  parseSupportRequest, checkoutParams, donationFromEvent, sessionSummary, createSupport,
  SupportInputError, MIN_CENTS, MAX_CENTS, PRODUCT_ID, PRODUCT_NAME,
} from './support.js';

const SITE = 'https://www.vexscouting.ca/';
const SECRET = 'whsec_test_unit';
const realStripe = new Stripe('sk_test_unit_fake_key');   // only its webhook helpers are used

test('parseSupportRequest: whole cents from $1 to $1,000, once or month', () => {
  assert.deepEqual(parseSupportRequest({ amountCents: 500, interval: 'once' }), { amountCents: 500, interval: 'once' });
  assert.deepEqual(parseSupportRequest({ amountCents: MIN_CENTS, interval: 'month' }), { amountCents: 100, interval: 'month' });
  assert.deepEqual(parseSupportRequest({ amountCents: MAX_CENTS, interval: 'once' }), { amountCents: 100000, interval: 'once' });
  for (const bad of [
    { amountCents: 99, interval: 'once' }, { amountCents: 100001, interval: 'once' },
    { amountCents: 5.5, interval: 'once' }, { amountCents: '500', interval: 'once' },
    { amountCents: 500, interval: 'year' }, { amountCents: 500 }, {}, null, undefined,
  ]) {
    assert.throws(() => parseSupportRequest(bad), SupportInputError, JSON.stringify(bad));
  }
});

test('checkoutParams: one-time is a payment with the Donate button, our product, CAD, Adaptive Pricing', () => {
  const p = checkoutParams({ amountCents: 500, interval: 'once' }, SITE);
  assert.equal(p.mode, 'payment');
  assert.equal(p.submit_type, 'donate');
  assert.deepEqual(p.line_items, [{ quantity: 1, price_data: { currency: 'cad', unit_amount: 500, product: PRODUCT_ID } }]);
  assert.equal(p.success_url, 'https://www.vexscouting.ca/support/thanks?session_id={CHECKOUT_SESSION_ID}');
  assert.equal(p.cancel_url, 'https://www.vexscouting.ca/support?canceled=1');
  assert.deepEqual(p.metadata, { kind: 'support', interval: 'once' });
  assert.deepEqual(p.payment_intent_data.metadata, { kind: 'support', interval: 'once' });
  assert.deepEqual(p.adaptive_pricing, { enabled: true });
  assert.equal(p.payment_method_types, undefined, 'Stripe picks payment methods (Dashboard settings)');
  assert.equal(p.subscription_data, undefined);
  assert.deepEqual(p.managed_payments, { enabled: false }, 'never Managed Payments');
});

test('checkoutParams: monthly is a subscription at the chosen amount, flexible billing, no Donate button', () => {
  const p = checkoutParams({ amountCents: 1234, interval: 'month' }, 'http://localhost:3001');
  assert.equal(p.mode, 'subscription');
  assert.equal(p.submit_type, undefined, 'Stripe does not allow submit_type on subscriptions');
  assert.deepEqual(p.line_items[0].price_data, { currency: 'cad', unit_amount: 1234, product: PRODUCT_ID, recurring: { interval: 'month' } });
  assert.deepEqual(p.subscription_data.metadata, { kind: 'support', interval: 'month' });
  assert.deepEqual(p.subscription_data.billing_mode, { type: 'flexible' });
  assert.equal(p.success_url, 'http://localhost:3001/support/thanks?session_id={CHECKOUT_SESSION_ID}');
  assert.equal(p.payment_intent_data, undefined);
  assert.deepEqual(p.managed_payments, { enabled: false }, 'never Managed Payments');
});

// Event shapes trimmed from Stripe API 2026-12-16 test-mode objects
const at = 1798080000;   // 2026-12-24T02:40:00Z
const session = (over) => ({
  id: 'cs_test_a1', object: 'checkout.session', mode: 'payment', payment_status: 'paid', status: 'complete',
  amount_total: 500, currency: 'cad', metadata: { kind: 'support', interval: 'once' }, currency_conversion: null, ...over,
});
const ev = (type, object, created = at) => ({ id: 'evt_1', type, created, data: { object } });
const invoice = (over) => ({
  id: 'in_1', object: 'invoice', amount_paid: 300, currency: 'cad', status: 'paid',
  status_transitions: { paid_at: at + 60 },
  parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1', metadata: { kind: 'support', interval: 'month' } } },
  ...over,
});

test('donationFromEvent: a paid one-time session records once, in CAD', () => {
  assert.deepEqual(donationFromEvent(ev('checkout.session.completed', session())), {
    stripeId: 'cs_test_a1', kind: 'once', amount: 500, currency: 'cad', amountCad: 500, paidAt: new Date(at * 1000),
  });
  assert.equal(donationFromEvent(ev('checkout.session.async_payment_succeeded', session())).kind, 'once',
    'delayed methods record when they succeed');
});

test('donationFromEvent: Adaptive Pricing keeps the donor currency and the CAD source amount', () => {
  const row = donationFromEvent(ev('checkout.session.completed', session({
    amount_total: 372, currency: 'usd',
    currency_conversion: { amount_subtotal: 500, amount_total: 500, fx_rate: '0.744', source_currency: 'cad' },
  })));
  assert.equal(row.amount, 372);
  assert.equal(row.currency, 'usd');
  assert.equal(row.amountCad, 500);
  assert.equal(donationFromEvent(ev('checkout.session.completed', session({ currency: 'usd', amount_total: 372 }))).amountCad, null,
    'foreign currency without conversion data: CAD amount unknown');
});

test('donationFromEvent: unpaid, subscription-mode and other sites\' sessions record nothing', () => {
  assert.equal(donationFromEvent(ev('checkout.session.completed', session({ payment_status: 'unpaid' }))), null, 'delayed method still pending');
  assert.equal(donationFromEvent(ev('checkout.session.completed', session({ mode: 'subscription' }))), null, 'monthly gifts count from invoice.paid');
  assert.equal(donationFromEvent(ev('checkout.session.completed', session({ metadata: {} }))), null);
  assert.equal(donationFromEvent(ev('checkout.session.expired', session({ status: 'expired' }))), null);
  assert.equal(donationFromEvent(null), null);
  assert.equal(donationFromEvent({ type: 'checkout.session.completed' }), null);
});

test('donationFromEvent: each paid monthly invoice records, at its paid time', () => {
  assert.deepEqual(donationFromEvent(ev('invoice.paid', invoice())), {
    stripeId: 'in_1', kind: 'month', amount: 300, currency: 'cad', amountCad: 300, paidAt: new Date((at + 60) * 1000),
  });
  assert.equal(donationFromEvent(ev('invoice.paid', invoice({ status_transitions: {} }))).paidAt.getTime(), at * 1000,
    'falls back to the event time');
  assert.equal(donationFromEvent(ev('invoice.paid', invoice({ currency: 'usd' }))).amountCad, null);
});

test('donationFromEvent: $0, non-subscription and non-support invoices record nothing', () => {
  assert.equal(donationFromEvent(ev('invoice.paid', invoice({ amount_paid: 0 }))), null);
  assert.equal(donationFromEvent(ev('invoice.paid', invoice({ parent: null }))), null);
  assert.equal(donationFromEvent(ev('invoice.paid', invoice({
    parent: { type: 'subscription_details', subscription_details: { metadata: {} } } }))), null);
  assert.equal(donationFromEvent(ev('invoice.payment_failed', invoice())), null);
});

test('donationFromEvent: invoices in a pre-2025-03-31 webhook API version (subscription_details at the top) still record', () => {
  const old = invoice({ parent: undefined, subscription: 'sub_1', subscription_details: { metadata: { kind: 'support', interval: 'month' } } });
  assert.equal(donationFromEvent(ev('invoice.paid', old))?.kind, 'month');
  assert.equal(donationFromEvent(ev('invoice.paid', invoice({ parent: undefined, subscription_details: { metadata: {} } }))), null);
});

test('sessionSummary: only status, paid, interval and amount (no email or name)', () => {
  const cs = { ...session({ mode: 'subscription', amount_total: 300 }), customer_details: { email: 'x@example.com', name: 'X' } };
  assert.deepEqual(sessionSummary(cs), { status: 'complete', paid: true, interval: 'month', amount: 300, currency: 'cad' });
});

// A Stripe client whose API calls are recorded; webhooks are Stripe's real helper
function fakeStripe({ productExists = true, productActive = true, productName = PRODUCT_NAME, failRetrieveOnce = false, createRace = false, sessionMeta = { kind: 'support', interval: 'once' }, rejectInactive = false } = {}) {
  const calls = [];
  let failed = false;
  return {
    calls,
    webhooks: realStripe.webhooks,
    products: {
      async retrieve(id) {
        calls.push(['products.retrieve', id]);
        if (failRetrieveOnce && !failed) { failed = true; throw Object.assign(new Error('timeout'), { type: 'StripeConnectionError' }); }
        if (!productExists) throw Object.assign(new Error('No such product'), { code: 'resource_missing' });
        return { id, active: productActive, name: productName };
      },
      async create(params) {
        calls.push(['products.create', params.id, params.name]);
        if (createRace) throw Object.assign(new Error('Product already exists'), { code: 'resource_already_exists' });
        productExists = true; return { id: params.id };
      },
      async update(id, params) { calls.push(['products.update', id, params.active, params.name]); productActive = params.active; productName = params.name; return { id, active: params.active, name: params.name }; },
    },
    checkout: {
      sessions: {
        async create(params) {
          calls.push(['sessions.create', params.mode, params.line_items[0].price_data.unit_amount]);
          if (rejectInactive && !productActive) throw Object.assign(new Error('The product is inactive'), { type: 'StripeInvalidRequestError', rawType: 'invalid_request_error' });
          return { id: 'cs_test_new', url: 'https://checkout.stripe.com/c/pay/cs_test_new' };
        },
        archive() { productActive = false; },
        async retrieve(id) { calls.push(['sessions.retrieve', id]); return session({ id, metadata: sessionMeta }); },
      },
    },
  };
}
const fakePool = () => {
  const rows = new Map();
  return {
    rows,
    async query(sql, params) {
      if (/^INSERT INTO donations/.test(sql.trim())) {
        if (rows.has(params[0])) return { rowCount: 0 };
        rows.set(params[0], params);
        return { rowCount: 1 };
      }
      return { rowCount: 0, rows: [] };
    },
  };
};
const quiet = { log() {}, warn() {} };
const make = (over = {}) => {
  const stripe = over.stripe ?? fakeStripe();
  const pool = over.pool ?? fakePool();
  const support = createSupport({ pool, stripe, enabled: true, siteUrl: SITE, webhookSecret: SECRET, portalUrl: 'https://billing.stripe.com/p/login/test_x', log: quiet, ...over });
  return { support, stripe, pool };
};

test('config: off unless SUPPORT_ON and a Stripe key; the portal link only when on', () => {
  assert.deepEqual(make().support.config(), {
    enabled: true, currency: 'cad', minCents: 100, maxCents: 100000, presets: [100, 300, 500, 1000],
    intervals: ['once', 'month'], portalUrl: 'https://billing.stripe.com/p/login/test_x',
  });
  assert.equal(make({ enabled: false }).support.config().enabled, false);
  assert.equal(make({ enabled: false }).support.config().portalUrl, null);
  assert.equal(createSupport({ pool: fakePool(), stripe: null, enabled: true, siteUrl: SITE }).offered(), false, 'no key: off');
});

test('createCheckout: checks the input first, creates the product once, returns only the URL', async () => {
  const stripe = fakeStripe({ productExists: false });
  const { support } = make({ stripe });
  await assert.rejects(support.createCheckout({ amountCents: 50, interval: 'once' }), SupportInputError);
  assert.equal(stripe.calls.length, 0, 'nothing sent to Stripe for a bad amount');
  assert.deepEqual(await support.createCheckout({ amountCents: 500, interval: 'once' }), { url: 'https://checkout.stripe.com/c/pay/cs_test_new' });
  await support.createCheckout({ amountCents: 300, interval: 'month' });
  assert.deepEqual(stripe.calls, [
    ['products.retrieve', PRODUCT_ID], ['products.create', PRODUCT_ID, 'Support VEX Scouting'],
    ['sessions.create', 'payment', 500], ['sessions.create', 'subscription', 300],
  ]);
});

test('createCheckout: a failed product check is retried on the next gift', async () => {
  const stripe = fakeStripe({ failRetrieveOnce: true });
  const { support } = make({ stripe });
  await assert.rejects(support.createCheckout({ amountCents: 500, interval: 'once' }), /timeout/);
  assert.ok(await support.createCheckout({ amountCents: 500, interval: 'once' }));
  assert.deepEqual(stripe.calls.map(c => c[0]), ['products.retrieve', 'products.retrieve', 'sessions.create']);
});

test('createCheckout: an archived product is re-activated; a product made by another instance at the same moment is fine', async () => {
  const archived = fakeStripe({ productActive: false });
  await make({ stripe: archived }).support.createCheckout({ amountCents: 500, interval: 'once' });
  assert.deepEqual(archived.calls.map(c => c[0]), ['products.retrieve', 'products.update', 'sessions.create']);
  assert.deepEqual(archived.calls[1], ['products.update', PRODUCT_ID, true, PRODUCT_NAME]);
  const race = fakeStripe({ productExists: false, createRace: true });
  assert.ok(await make({ stripe: race }).support.createCheckout({ amountCents: 500, interval: 'once' }));
  assert.deepEqual(race.calls.map(c => c[0]), ['products.retrieve', 'products.create', 'sessions.create']);
});

test('createCheckout: a product with the old name is renamed once, then left alone', async () => {
  const stripe = fakeStripe({ productName: 'Support VEXScouting' });
  const { support } = make({ stripe });
  await support.createCheckout({ amountCents: 500, interval: 'once' });
  await support.createCheckout({ amountCents: 500, interval: 'once' });
  assert.deepEqual(stripe.calls.map(c => c[0]), ['products.retrieve', 'products.update', 'sessions.create', 'sessions.create']);
  assert.deepEqual(stripe.calls[1], ['products.update', PRODUCT_ID, true, 'Support VEX Scouting']);
});

test('checkoutParams: descriptions use the site name as written on the site', () => {
  assert.equal(checkoutParams({ amountCents: 500, interval: 'once' }, SITE).payment_intent_data.description, 'Support VEX Scouting (one-time)');
  assert.equal(checkoutParams({ amountCents: 500, interval: 'month' }, SITE).subscription_data.description, 'Support VEX Scouting (monthly)');
});

test('createCheckout: a product archived while running is re-checked and re-activated on the next gift; other errors are not retried', async () => {
  const stripe = fakeStripe({ rejectInactive: true });
  const { support } = make({ stripe });
  await support.createCheckout({ amountCents: 500, interval: 'once' });
  stripe.checkout.sessions.archive();
  assert.ok(await support.createCheckout({ amountCents: 500, interval: 'once' }));
  assert.deepEqual(stripe.calls.map(c => c[0]), [
    'products.retrieve', 'sessions.create',
    'sessions.create', 'products.retrieve', 'products.update', 'sessions.create',
  ]);
  const down = fakeStripe();
  down.checkout.sessions.create = async () => { throw Object.assign(new Error('network'), { type: 'StripeConnectionError' }); };
  await assert.rejects(make({ stripe: down }).support.createCheckout({ amountCents: 500, interval: 'once' }), /network/);
  assert.deepEqual(down.calls.map(c => c[0]), ['products.retrieve'], 'not retried');
});

test('summary: rejects malformed session ids before asking Stripe', async () => {
  const { support, stripe } = make();
  await assert.rejects(support.summary('../../v1/customers'), SupportInputError);
  await assert.rejects(support.summary('cs_test_'), SupportInputError);
  assert.equal(stripe.calls.length, 0);
  assert.deepEqual(await support.summary('cs_test_a1B2c3D4e5F6'), { status: 'complete', paid: true, interval: 'once', amount: 500, currency: 'cad' });
});

test('summary: sessions that are not support gifts are "not found"; lookups work while support is switched off', async () => {
  const { support } = make({ stripe: fakeStripe({ sessionMeta: { kind: 'shop' } }) });
  await assert.rejects(support.summary('cs_test_a1B2c3D4e5F6'), (err) => err.code === 'resource_missing');
  const off = make({ enabled: false }).support;
  assert.equal(off.offered(), false);
  assert.equal(off.canLookUp(), true, 'a donor who paid just before the switch still gets a thank-you');
  assert.equal(createSupport({ pool: fakePool(), stripe: null, enabled: true, siteUrl: SITE }).canLookUp(), false);
});

test('server.js: the webhook route is registered before the JSON body parser (signatures need the raw body)', () => {
  const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const webhook = src.indexOf("app.post('/api/support/webhook', express.raw(");
  const json = src.indexOf('app.use(express.json())');
  assert.ok(webhook > 0 && json > 0, 'both found');
  assert.ok(webhook < json, 'webhook route must come first');
});

const signed = (event, secret = SECRET) => {
  const payload = JSON.stringify(event);
  return { payload: Buffer.from(payload), header: realStripe.webhooks.generateTestHeaderString({ payload, secret }) };
};

test('handleWebhook: a signed paid session is stored once, even when Stripe delivers it twice', async () => {
  const { support, pool } = make();
  const { payload, header } = signed(ev('checkout.session.completed', session()));
  assert.deepEqual(await support.handleWebhook(payload, header), { recorded: true, type: 'checkout.session.completed' });
  assert.deepEqual(await support.handleWebhook(payload, header), { recorded: false, type: 'checkout.session.completed' });
  assert.deepEqual(pool.rows.get('cs_test_a1'), ['cs_test_a1', 'once', 500, 'cad', 500, new Date(at * 1000)]);
});

test('handleWebhook: bad or missing signatures and tampered bodies are rejected, nothing stored', async () => {
  const { support, pool } = make();
  const { payload, header } = signed(ev('checkout.session.completed', session()));
  const other = signed(ev('checkout.session.completed', session()), 'whsec_someone_else');
  await assert.rejects(support.handleWebhook(payload, other.header), SupportInputError);
  await assert.rejects(support.handleWebhook(payload, undefined), SupportInputError);
  const tampered = Buffer.from(payload.toString().replace('"amount_total":500', '"amount_total":99999'));
  await assert.rejects(support.handleWebhook(tampered, header), SupportInputError);
  assert.equal(pool.rows.size, 0);
});

test('handleWebhook: events that are not donations are acknowledged without a row', async () => {
  const { support, pool } = make();
  const { payload, header } = signed(ev('customer.subscription.deleted', { id: 'sub_1', object: 'subscription' }));
  assert.deepEqual(await support.handleWebhook(payload, header), { recorded: false, type: 'customer.subscription.deleted' });
  assert.equal(pool.rows.size, 0);
});

test('handleWebhook: a database error propagates so Stripe retries', async () => {
  const pool = { async query() { throw new Error('connection refused'); } };
  const { support } = make({ pool });
  const { payload, header } = signed(ev('invoice.paid', invoice()));
  await assert.rejects(support.handleWebhook(payload, header), /connection refused/);
});

const DB_URL = process.env.TEST_DATABASE_URL;
test('donations table: created idempotently; duplicate deliveries store one row', { skip: DB_URL ? false : 'TEST_DATABASE_URL not set' }, async () => {
  const pool = new pg.Pool({ connectionString: DB_URL });
  try {
    await pool.query('DROP TABLE IF EXISTS donations');
    const { support } = make({ pool });
    await support.ensureSchema();
    await support.ensureSchema();
    const a = signed(ev('checkout.session.completed', session()));
    const b = signed(ev('invoice.paid', invoice()));
    await support.handleWebhook(a.payload, a.header);
    await support.handleWebhook(a.payload, a.header);
    await support.handleWebhook(b.payload, b.header);
    const { rows } = await pool.query('SELECT stripe_id, kind, amount, currency, amount_cad, paid_at FROM donations ORDER BY id');
    assert.deepEqual(rows.map(r => [r.stripe_id, r.kind, r.amount, r.currency, r.amount_cad, r.paid_at.toISOString()]), [
      ['cs_test_a1', 'once', 500, 'cad', 500, new Date(at * 1000).toISOString()],
      ['in_1', 'month', 300, 'cad', 300, new Date((at + 60) * 1000).toISOString()],
    ]);
    await assert.rejects(pool.query(`INSERT INTO donations (stripe_id, kind, amount, currency, paid_at) VALUES ('x', 'year', 1, 'cad', now())`),
      /check constraint/, 'kind is once or month');
  } finally {
    await pool.query('DROP TABLE IF EXISTS donations').catch(() => {});
    await pool.end();
  }
});
