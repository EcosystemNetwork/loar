/**
 * Stripe Payment Routes — Create payment intents for credit purchases.
 *
 * Flow:
 *   1. Frontend calls `createPaymentIntent` with packageId
 *   2. Server creates a Stripe PaymentIntent, returns clientSecret
 *   3. Frontend confirms payment using Stripe Elements
 *   4. On success, frontend calls `credits.purchaseWithFiat` with the pi_xxx ID
 *
 * Requires STRIPE_SECRET_KEY env var. If not set, card payments are disabled.
 */
import { z } from 'zod';
import Stripe from 'stripe';
import { sessionProcedure, publicProcedure, router } from '../../lib/trpc';
import { assertFeatureEnabledOrForbidden } from '../../lib/feature-guards';
import { buildPackagesFromConfig } from './credits.routes';
import { db } from '../../lib/firebase';
import { assertNotHeld, isNewBuyer } from '../../services/credits/funds';

/**
 * Checks before taking a card payment. An account on hold cannot buy more.
 * New buyers must pass 3D Secure where their bank supports it: that blocks
 * most stolen cards and usually makes the bank, not LOAR, liable for fraud.
 */
export async function cardCheckFor(uid: string): Promise<{
  payment_method_options?: { card: { request_three_d_secure: 'any' } };
}> {
  const doc = (await db.collection('userCredits').doc(uid).get()).data();
  assertNotHeld(doc);
  return isNewBuyer(doc)
    ? { payment_method_options: { card: { request_three_d_secure: 'any' } } }
    : {};
}

/**
 * The quote the webhook grants against. Only this server (secret key) can
 * write PaymentIntent metadata, so it is trusted, and an admin margin change
 * between checkout and webhook cannot change what the buyer receives.
 */
function quoteMetadata(
  pkg: { credits: number; bonusCredits: number },
  amountCents: number
): Record<string, string> {
  return {
    expectedAmountCents: String(amountCents),
    credits: String(pkg.credits),
    bonusCredits: String(pkg.bonusCredits),
  };
}

const assertPurchasingOpen = () => assertFeatureEnabledOrForbidden('purchase');

/** Live pricing, the same source `credits.getPackages` shows on /pricing. */
async function findLivePackage(packageId: string) {
  const pkg = (await buildPackagesFromConfig()).find((p) => p.id === packageId);
  if (!pkg || !pkg.active) throw new Error(`Unknown credit package: ${packageId}`);
  return pkg;
}

let stripe: Stripe | null = null;

export function getStripe() {
  if (stripe) return stripe;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  stripe = new Stripe(key);
  return stripe;
}

export const stripeRouter = router({
  /** Check if Stripe is configured */
  isAvailable: publicProcedure.query(() => {
    return { available: !!process.env.STRIPE_SECRET_KEY };
  }),

  /** Create a PaymentIntent for a credit package purchase. Amount is derived
   * server-side from the package id — never trusted from the client. */
  createPaymentIntent: sessionProcedure
    .input(
      z.object({
        packageId: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const stripeClient = getStripe();
      if (!stripeClient) {
        throw new Error('Card payments are not yet available. Please use ETH or $LOAR.');
      }
      await assertPurchasingOpen();

      const pkg = await findLivePackage(input.packageId);
      const amountCents = Math.round(pkg.fiatPriceUsd * 100);
      if (amountCents < 50) {
        throw new Error('Package price is below Stripe minimum.');
      }

      const cardCheck = await cardCheckFor(ctx.user.uid);
      const intent = await stripeClient.paymentIntents.create({
        ...cardCheck,
        amount: amountCents,
        currency: 'usd',
        metadata: {
          packageId: input.packageId,
          userId: ctx.user.uid,
          userAddress: ctx.user.address ?? '',
          ...quoteMetadata(pkg, amountCents),
        },
        automatic_payment_methods: { enabled: true },
      });

      return {
        clientSecret: intent.client_secret,
        paymentIntentId: intent.id,
      };
    }),

  /**
   * Stripe Checkout (payment mode) for a credit pack. Redirect-based, so the
   * pricing page can sell packs while signed-out visitors only need to sign
   * in before this mutation. `payment_intent_data.metadata` is what the
   * webhook reads to grant credits.
   */
  createPackageCheckout: sessionProcedure
    .input(
      z.object({
        packageId: z.string(),
        successUrl: z.string().url(),
        cancelUrl: z.string().url(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const stripeClient = getStripe();
      if (!stripeClient) {
        throw new Error('Card payments are not yet available.');
      }
      await assertPurchasingOpen();

      const pkg = await findLivePackage(input.packageId);
      const amountCents = Math.round(pkg.fiatPriceUsd * 100);
      if (amountCents < 50) throw new Error('Package price is below Stripe minimum.');

      const cardCheck = await cardCheckFor(ctx.user.uid);
      const session = await stripeClient.checkout.sessions.create({
        ...cardCheck,
        mode: 'payment',
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'usd',
              unit_amount: amountCents,
              product_data: {
                name: `${pkg.name} — ${(pkg.credits + pkg.bonusCredits).toLocaleString()} credits`,
              },
            },
          },
        ],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        client_reference_id: ctx.user.uid,
        metadata: {
          packageId: pkg.id,
          userId: ctx.user.uid,
        },
        payment_intent_data: {
          metadata: {
            packageId: pkg.id,
            userId: ctx.user.uid,
            userAddress: ctx.user.address ?? '',
            ...quoteMetadata(pkg, amountCents),
          },
        },
      });

      return { url: session.url, sessionId: session.id };
    }),

  /** Verify a completed payment (webhook alternative for simple setup) */
  verifyPayment: sessionProcedure
    .input(z.object({ paymentIntentId: z.string() }))
    .query(async ({ input }) => {
      const stripeClient = getStripe();
      if (!stripeClient) throw new Error('Stripe not configured');

      const intent = await stripeClient.paymentIntents.retrieve(input.paymentIntentId);
      return {
        status: intent.status,
        amount: intent.amount,
        currency: intent.currency,
        packageId: intent.metadata?.packageId,
        succeeded: intent.status === 'succeeded',
      };
    }),
});

/**
 * Server-side Stripe PaymentIntent verification.
 * Confirms:
 *   1. Stripe is configured
 *   2. The PaymentIntent exists and status === 'succeeded'
 *   3. The metadata.packageId matches the requested package
 *   4. The amount matches the expected package price
 *
 * Throws on any mismatch so callers can reject the purchase.
 */
export async function verifyStripePayment(
  paymentIntentId: string,
  expectedPackageId: string,
  expectedAmountCents: number,
  expectedUserId?: string
): Promise<void> {
  const stripeClient = getStripe();
  if (!stripeClient) {
    throw new Error(
      'Card payments are not available. Stripe is not configured. Please use ETH or $LOAR.'
    );
  }

  if (!paymentIntentId.startsWith('pi_')) {
    throw new Error(
      'Invalid payment reference. Card payments require a Stripe PaymentIntent ID (pi_...).'
    );
  }

  // Expand `latest_charge` so we can verify the charge wasn't refunded or
  // disputed after the PI moved to `succeeded`. Without this, an attacker
  // could pay → refund/chargeback → still pass the `status === 'succeeded'`
  // check and keep the credits (see entitlements.routes.ts unlockWithStripe
  // for the sibling check this mirrors).
  const intent = await stripeClient.paymentIntents.retrieve(paymentIntentId, {
    expand: ['latest_charge'],
  });

  if (intent.status !== 'succeeded') {
    throw new Error(
      `Payment has not been completed. Current status: ${intent.status}. Please complete payment before purchasing credits.`
    );
  }

  if (intent.metadata?.packageId !== expectedPackageId) {
    throw new Error(
      'Payment metadata does not match the requested package. Do not reuse payment intents across packages.'
    );
  }

  if (intent.amount < expectedAmountCents) {
    throw new Error(
      `Payment amount ($${(intent.amount / 100).toFixed(2)}) is less than the package price ($${(expectedAmountCents / 100).toFixed(2)}).`
    );
  }

  // C4 fix: Verify the payment was created by the authenticated user
  if (expectedUserId && intent.metadata?.userId !== expectedUserId) {
    throw new Error(
      'Payment was not created by your account. You can only claim credits for your own payments.'
    );
  }

  // Refund / dispute defense — a succeeded PI whose underlying charge has
  // since been refunded (full or partial) or disputed must not grant credits.
  const latestCharge =
    intent.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  if (latestCharge) {
    if (latestCharge.refunded || (latestCharge.amount_refunded ?? 0) > 0) {
      throw new Error('This payment has been refunded and can no longer be redeemed for credits.');
    }
    if (latestCharge.disputed) {
      throw new Error('This payment has an open dispute and cannot be redeemed for credits.');
    }
  }
}
