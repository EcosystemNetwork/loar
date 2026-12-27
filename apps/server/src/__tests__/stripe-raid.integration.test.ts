/**
 * Signed Stripe events through the real webhook, against the Firestore emulator:
 * buying grants paid credits, and a chargeback or fraud warning freezes them.
 *
 * Prereq: firebase emulators:start --only firestore --project loar-db
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import './_real-firebase';

// setup.ts stubs getStripe; signature checks need the real client (no network).
vi.mock('../routers/credits/stripe.routes', (orig) => orig());

process.env.STRIPE_SECRET_KEY = 'sk_test_unused';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

const { db } = await import('../lib/firebase');
const { stripeWebhookRoutes } = await import('../routes/stripe-webhook');
const { cardCheckFor } = await import('../routers/credits/stripe.routes');
const { deductCredits } = await import('../lib/credits-ledger');

const stripe = new Stripe('sk_test_unused');
let uid: string;
let pi: string;

async function send(type: string, object: Record<string, unknown>): Promise<number> {
  const payload = JSON.stringify({ id: `evt_${randomUUID()}`, type, data: { object } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test' });
  const res = await stripeWebhookRoutes.request('/webhook', {
    method: 'POST',
    body: payload,
    headers: { 'stripe-signature': signature },
  });
  return res.status;
}
const user = async () => (await db!.collection('userCredits').doc(uid).get()).data();
const buy = () =>
  send('payment_intent.succeeded', {
    id: pi,
    amount: 400,
    currency: 'usd',
    metadata: { packageId: 'starter', userId: uid },
  });

beforeEach(() => {
  uid = `u-${randomUUID()}`;
  pi = `pi_${randomUUID()}`;
});

describe('card purchases', () => {
  it('grants paid credits once, however often Stripe retries', async () => {
    expect(await buy()).toBe(200);
    expect(await buy()).toBe(200);
    expect(await user()).toMatchObject({ balance: 400, paidBalance: 400 });
    expect((await user())?.firstPaidAt).toBeTruthy();
  });

  it('asks new buyers for 3D Secure', async () => {
    expect(await cardCheckFor(uid)).toEqual({
      payment_method_options: { card: { request_three_d_secure: 'any' } },
    });
  });

  it('a chargeback takes the credits back, records debt and blocks spending and buying', async () => {
    await buy();
    await deductCredits(uid, 300);
    const dispute = { id: 'dp_1', payment_intent: pi, charge: 'ch_1' };
    expect(await send('charge.dispute.created', dispute)).toBe(200);
    expect(await send('charge.dispute.created', dispute)).toBe(200); // retry
    expect(await user()).toMatchObject({
      balance: 0,
      paidBalance: 0,
      creditDebt: 300,
      creditHold: true,
      creditHoldReason: 'dispute',
    });
    await expect(cardCheckFor(uid)).rejects.toThrow(/on hold/);
  });

  it('a fraud warning freezes the credits before the chargeback arrives', async () => {
    await buy();
    expect(
      await send('radar.early_fraud_warning.created', { id: 'issfr_1', payment_intent: pi })
    ).toBe(200);
    expect(await user()).toMatchObject({ balance: 400, creditHoldReason: 'fraud_warning' });
    await expect(deductCredits(uid, 1)).rejects.toThrow(/on hold/);
  });

  it('a refund of unspent credits does not freeze the account', async () => {
    await buy();
    expect(
      await send('charge.refunded', { id: 'ch_1', payment_intent: pi, amount_refunded: 400 })
    ).toBe(200);
    expect(await user()).toMatchObject({ balance: 0, paidBalance: 0 });
    expect((await user())?.creditHold).toBeUndefined();
  });
});
