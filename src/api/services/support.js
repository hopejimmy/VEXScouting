// Voluntary support ("donations") through Stripe Checkout.
//
// Flow: the site's /support page (frontend) posts an amount and one-time /
// monthly choice → POST /api/support/checkout creates a Stripe Checkout
// Session → the donor pays on Stripe's hosted page → Stripe calls
// POST /api/support/webhook → one row per successful payment in `donations`.
//
// We never see card details, and we store no names or emails: only the
// amount, currency, one-time / monthly and the time. Stripe keeps the rest.
// Donors manage or cancel monthly gifts in Stripe's customer portal (its
// login link is STRIPE_PORTAL_URL; no endpoint here).
//
// Kill switch: nothing is offered unless SUPPORT_ON=on. The webhook records
// payments whenever STRIPE_WEBHOOK_SECRET is set, so gifts already started
// are still recorded after the switch is turned off.

export const CURRENCY = 'cad';
export const MIN_CENTS = 100;        // $1
export const MAX_CENTS = 100_000;    // $1,000
export const PRESETS = [100, 300, 500, 1000];
export const INTERVALS = ['once', 'month'];
export const PRODUCT_ID = 'vexscouting_support';
// Shown on Stripe Checkout and receipts. Written like the rest of the site.
export const PRODUCT_NAME = 'Support VEX Scouting';
const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

export class SupportInputError extends Error {
  constructor(message) { super(message); this.name = 'SupportInputError'; this.status = 400; }
}

/** The request body → { amountCents, interval }, or a SupportInputError. */
export function parseSupportRequest(body) {
  const amountCents = body?.amountCents;
  const interval = body?.interval;
  if (!Number.isInteger(amountCents)) throw new SupportInputError('amountCents must be a whole number of cents');
  if (amountCents < MIN_CENTS || amountCents > MAX_CENTS) {
    throw new SupportInputError(`amountCents must be between ${MIN_CENTS} and ${MAX_CENTS}`);
  }
  if (!INTERVALS.includes(interval)) throw new SupportInputError(`interval must be one of ${INTERVALS.join(', ')}`);
  return { amountCents, interval };
}

/**
 * Checkout Session parameters for one gift. Payment methods are not listed:
 * Stripe picks them per donor from the ones turned on in the Dashboard
 * (cards, wallets, Link, Alipay, WeChat Pay). Adaptive Pricing shows the
 * amount in the donor's currency; we settle in CAD.
 */
export function checkoutParams({ amountCents, interval }, siteUrl) {
  const site = String(siteUrl).replace(/\/+$/, '');
  const metadata = { kind: 'support', interval };
  const price = { currency: CURRENCY, unit_amount: amountCents, product: PRODUCT_ID };
  const common = {
    success_url: `${site}/support/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}/support?canceled=1`,
    metadata,
    adaptive_pricing: { enabled: true },
    // Gifts are not digital goods: never use Managed Payments, even if the
    // account turns it on by default (the session would be rejected).
    managed_payments: { enabled: false },
  };
  if (interval === 'month') {
    return {
      ...common,
      mode: 'subscription',
      line_items: [{ quantity: 1, price_data: { ...price, recurring: { interval: 'month' } } }],
      subscription_data: { description: `${PRODUCT_NAME} (monthly)`, metadata, billing_mode: { type: 'flexible' } },
    };
  }
  return {
    ...common,
    mode: 'payment',
    submit_type: 'donate',
    line_items: [{ quantity: 1, price_data: price }],
    payment_intent_data: { description: `${PRODUCT_NAME} (one-time)`, metadata },
  };
}

const isSupport = (metadata) => metadata?.kind === 'support';
const toTime = (unixSeconds) => new Date(unixSeconds * 1000);

/**
 * A Stripe event → the donation row it records, or null when it records none.
 *   - one-time: checkout.session.completed once paid, or
 *     checkout.session.async_payment_succeeded for delayed methods;
 *   - monthly: invoice.paid for each month, the first one included (the
 *     subscription's checkout.session.completed is not counted, so the first
 *     month is never counted twice).
 * amountCad is the CAD amount when known (Adaptive Pricing may charge the
 * donor in their own currency; Stripe then reports the CAD source amount).
 */
export function donationFromEvent(event) {
  const obj = event?.data?.object;
  if (!obj) return null;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      if (obj.mode !== 'payment' || obj.payment_status !== 'paid' || !isSupport(obj.metadata)) return null;
      const conv = obj.currency_conversion;
      const amountCad = conv?.source_currency === CURRENCY ? conv.amount_total
        : obj.currency === CURRENCY ? obj.amount_total : null;
      return { stripeId: obj.id, kind: 'once', amount: obj.amount_total, currency: obj.currency, amountCad, paidAt: toTime(event.created) };
    }
    case 'invoice.paid': {
      // API 2025-03-31+ puts the subscription under parent.subscription_details;
      // older webhook endpoint versions send invoice.subscription_details
      const sub = obj.parent?.subscription_details ?? obj.subscription_details;
      if (!sub || !isSupport(sub.metadata) || !(obj.amount_paid > 0)) return null;
      return {
        stripeId: obj.id, kind: 'month', amount: obj.amount_paid, currency: obj.currency,
        amountCad: obj.currency === CURRENCY ? obj.amount_paid : null,
        paidAt: toTime(obj.status_transitions?.paid_at ?? event.created),
      };
    }
    default:
      return null;
  }
}

/** What the thank-you page may show about a Checkout Session (no personal data). */
export function sessionSummary(cs) {
  return {
    status: cs.status,                      // open | complete | expired
    paid: cs.payment_status === 'paid',
    interval: cs.mode === 'subscription' ? 'month' : 'once',
    amount: cs.amount_total,
    currency: cs.currency,
  };
}

/**
 * stripe: a Stripe client (null when STRIPE_SECRET_KEY is not set).
 * enabled: SUPPORT_ON=on. siteUrl: where Stripe sends the donor back.
 */
export function createSupport({ pool, stripe, enabled, siteUrl, webhookSecret, portalUrl = null, log = console }) {
  let productReady = null;

  // The one product every gift uses: created when missing, re-activated when
  // archived in the Dashboard (Stripe refuses inactive products in price_data),
  // and renamed when its name differs from PRODUCT_NAME.
  async function ensureProduct() {
    productReady ??= (async () => {
      let product = null;
      try {
        product = await stripe.products.retrieve(PRODUCT_ID);
      } catch (err) {
        if (err?.code !== 'resource_missing') throw err;
      }
      if (!product) {
        try {
          await stripe.products.create({
            id: PRODUCT_ID,
            name: PRODUCT_NAME,
            description: 'Voluntary support for vexscouting.ca. Nothing is given in return.',
            metadata: { kind: 'support' },
          });
        } catch (err) {
          if (err?.code !== 'resource_already_exists') throw err;   // another instance made it
        }
      } else if (product.active === false || product.name !== PRODUCT_NAME) {
        if (product.active === false) log.warn?.(`[support] product ${PRODUCT_ID} was archived; re-activating it`);
        if (product.name !== PRODUCT_NAME) log.log?.(`[support] renaming product ${PRODUCT_ID} to "${PRODUCT_NAME}"`);
        await stripe.products.update(PRODUCT_ID, { active: true, name: PRODUCT_NAME });
      }
    })().catch((err) => { productReady = null; throw err; });
    return productReady;
  }

  const offered = () => Boolean(enabled && stripe);

  return {
    offered,
    /** The thank-you lookup works whenever there is a key, so a donor who paid
     *  just before support was switched off still sees their thank-you. */
    canLookUp: () => Boolean(stripe),

    async ensureSchema() {
      await pool.query(`CREATE TABLE IF NOT EXISTS donations (
        id BIGSERIAL PRIMARY KEY,
        stripe_id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL CHECK (kind IN ('once', 'month')),
        amount INTEGER NOT NULL,
        currency TEXT NOT NULL,
        amount_cad INTEGER,
        paid_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    },

    /** Public settings for the /support page. */
    config() {
      return {
        enabled: offered(),
        currency: CURRENCY,
        minCents: MIN_CENTS,
        maxCents: MAX_CENTS,
        presets: PRESETS,
        intervals: INTERVALS,
        portalUrl: offered() ? portalUrl : null,
      };
    },

    /** body → { url } of the Stripe Checkout page. */
    async createCheckout(body) {
      const gift = parseSupportRequest(body);
      const params = checkoutParams(gift, siteUrl);
      await ensureProduct();
      let cs;
      try {
        cs = await stripe.checkout.sessions.create(params);
      } catch (err) {
        // The product may have been archived since it was last checked:
        // check it again (re-activating it) and try once more
        if (err?.rawType !== 'invalid_request_error' && err?.type !== 'StripeInvalidRequestError') throw err;
        productReady = null;
        await ensureProduct();
        cs = await stripe.checkout.sessions.create(params);
      }
      return { url: cs.url };
    },

    async summary(sessionId) {
      if (!SESSION_ID.test(String(sessionId))) throw new SupportInputError('Invalid session id');
      const cs = await stripe.checkout.sessions.retrieve(sessionId);
      // Only our own support sessions (the account could be used for more later)
      if (!isSupport(cs.metadata)) throw Object.assign(new Error('Session not found'), { code: 'resource_missing' });
      return sessionSummary(cs);
    },

    /**
     * The raw request body and Stripe-Signature header → { recorded }.
     * Throws a SupportInputError (400) when the signature does not check;
     * database errors propagate (500) so Stripe retries later. A payment
     * delivered twice is stored once (stripe_id is unique).
     */
    async handleWebhook(rawBody, signature) {
      let event;
      try {
        event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
      } catch (err) {
        throw new SupportInputError(`Webhook signature check failed: ${err.message}`);
      }
      const row = donationFromEvent(event);
      if (!row) return { recorded: false, type: event.type };
      const r = await pool.query(
        `INSERT INTO donations (stripe_id, kind, amount, currency, amount_cad, paid_at)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (stripe_id) DO NOTHING`,
        [row.stripeId, row.kind, row.amount, row.currency, row.amountCad, row.paidAt]);
      if (r.rowCount) log.log?.(`[support] recorded ${row.kind} ${row.amount} ${row.currency}`);
      return { recorded: r.rowCount > 0, type: event.type };
    },
  };
}
