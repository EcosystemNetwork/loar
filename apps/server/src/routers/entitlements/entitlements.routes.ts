/**
 * BYOK Fee-Waiver Entitlement Routes
 *
 * Once unlocked, generations made with a user-supplied provider key
 * (`provider-keys` BYOK) skip the platform credit charge. Two acquisition
 * paths, both for signed-in users:
 *
 *   - `unlockWithStripe`     — confirms a Stripe PaymentIntent ($25 USD by
 *                              default; auto_payment_methods enables card,
 *                              Apple Pay, Google Pay, Link, bank debits…
 *                              everything Stripe Checkout supports server-
 *                              side).
 *   - `createStripeIntent`   — server-priced PaymentIntent creation; the
 *                              client never gets to set the amount.
 *   - `redeemCode`           — admin-minted code, single- or multi-use.
 *
 * Admin sub-router exposes `mintCode`, `listCodes`, `revokeCode`.
 *
 * Unlock is account-wide, non-transferable, non-refundable. The UI shows
 * a confirm dialog stating that before payment.
 */
import { z } from 'zod';
import { adminProcedure, protectedProcedure, publicProcedure, router } from '../../lib/trpc';
import { firebaseAvailable } from '../../lib/firebase';
import { getStripe } from '../credits/stripe.routes';
import {
  EntitlementAlreadyActiveError,
  getEntitlement,
  grantFeeWaiver,
  isByokFeeWaived,
  listCodes,
  mintCode,
  redeemCode,
  revokeCode,
} from '../../services/entitlements';

// ── Pricing ────────────────────────────────────────────────────────────

/** Unlock price in USD cents. Server-controlled; never trusted from client. */
function getUnlockPriceCents(): number {
  const raw = process.env.BYOK_UNLOCK_USD_PRICE_CENTS;
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 50) return Math.floor(n);
  }
  return 2500; // $25 default
}

// ── Router ─────────────────────────────────────────────────────────────

export const entitlementsRouter = router({
  /** Public price + acceptance config — UI uses this to render the unlock card. */
  config: publicProcedure.query(async () => {
    const cents = getUnlockPriceCents();
    return {
      priceUsd: cents / 100,
      priceCents: cents,
      paymentMethods: {
        stripe: Boolean(process.env.STRIPE_SECRET_KEY),
        code: true,
      },
    };
  }),

  /** Auth-only status — caller's current entitlement state. */
  status: protectedProcedure.query(async ({ ctx }) => {
    const entitlement = firebaseAvailable ? await getEntitlement(ctx.user.uid) : null;
    return {
      byokFeeWaived: Boolean(entitlement?.byokFeeWaived),
      unlockedAt: entitlement?.unlockedAt?.toISOString() ?? null,
      unlockedVia: entitlement?.unlockedVia ?? null,
    };
  }),

  // ── Stripe ────────────────────────────────────────────────────────

  /** Create a Stripe PaymentIntent for the unlock. amount is server-derived. */
  createStripeIntent: protectedProcedure.mutation(async ({ ctx }) => {
    const stripe = getStripe();
    if (!stripe) throw new Error('Card payments are not configured on this server.');

    // Reject the request early if already unlocked — saves the user a charge.
    if (await isByokFeeWaived(ctx.user.uid)) {
      throw new EntitlementAlreadyActiveError(ctx.user.uid);
    }

    const amount = getUnlockPriceCents();
    const intent = await stripe.paymentIntents.create({
      amount,
      currency: 'usd',
      metadata: {
        kind: 'byok_unlock',
        userId: ctx.user.uid,
        userAddress: ctx.user.address ?? '',
        expectedAmountCents: String(amount),
      },
      automatic_payment_methods: { enabled: true },
      description: 'LOAR — BYOK fee waiver (one-time)',
    });

    return {
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
      amountCents: amount,
    };
  }),

  /**
   * Confirm a Stripe PaymentIntent and grant the waiver. Idempotent —
   * re-submitting the same `pi_xxx` for an already-unlocked account
   * returns `{ alreadyActive: true }`.
   *
   * Webhook (`/api/stripe/webhook`) is the primary settlement path; this
   * tRPC call is the fast-path for the browser to flip UI state without
   * waiting on Stripe's webhook RTT.
   */
  unlockWithStripe: protectedProcedure
    .input(z.object({ paymentIntentId: z.string().startsWith('pi_') }))
    .mutation(async ({ ctx, input }) => {
      const stripe = getStripe();
      if (!stripe) throw new Error('Card payments are not configured on this server.');

      // Expand `latest_charge` so we can verify the charge wasn't refunded or
      // disputed after the PI moved to `succeeded`. Without this, an attacker
      // could pay → refund → still pass the `status === 'succeeded'` check.
      const intent = await stripe.paymentIntents.retrieve(input.paymentIntentId, {
        expand: ['latest_charge'],
      });
      if (intent.status !== 'succeeded') {
        throw new Error(`Payment status is ${intent.status}, not 'succeeded'.`);
      }
      if (intent.currency !== 'usd') {
        // createStripeIntent always uses USD; reject any other currency so an
        // off-currency PI cannot satisfy the cents-denominated price check.
        throw new Error(`PaymentIntent currency is ${intent.currency}, not 'usd'.`);
      }
      if (intent.metadata?.kind !== 'byok_unlock') {
        throw new Error('PaymentIntent is not a BYOK unlock payment.');
      }
      if (intent.metadata?.userId !== ctx.user.uid) {
        throw new Error('PaymentIntent was not created by your account.');
      }
      const expectedCents = getUnlockPriceCents();
      if ((intent.amount ?? 0) < expectedCents) {
        throw new Error(
          `Payment amount ($${((intent.amount ?? 0) / 100).toFixed(2)}) is below the unlock price ($${(
            expectedCents / 100
          ).toFixed(2)}).`
        );
      }
      // Refund / dispute defense — a succeeded PI whose underlying charge has
      // been refunded (full or partial) or disputed must not grant the waiver.
      const latestCharge =
        intent.latest_charge && typeof intent.latest_charge === 'object'
          ? intent.latest_charge
          : null;
      if (latestCharge) {
        if (latestCharge.refunded || (latestCharge.amount_refunded ?? 0) > 0) {
          throw new Error('PaymentIntent has been refunded.');
        }
        if (latestCharge.disputed) {
          throw new Error('PaymentIntent has an open dispute.');
        }
      }

      try {
        await grantFeeWaiver({
          uid: ctx.user.uid,
          unlockedVia: 'stripe',
          sourceRef: input.paymentIntentId,
          amountPaid: String(intent.amount ?? expectedCents),
        });
      } catch (err) {
        if (err instanceof EntitlementAlreadyActiveError) {
          return { ok: true, alreadyActive: true as const };
        }
        throw err;
      }
      return { ok: true, alreadyActive: false as const };
    }),

  // ── Redeem code ───────────────────────────────────────────────────

  redeemCode: protectedProcedure
    .input(z.object({ code: z.string().min(4).max(40) }))
    .mutation(async ({ ctx, input }) => {
      await redeemCode({ uid: ctx.user.uid, code: input.code });
      return { ok: true };
    }),

  // ── Admin ─────────────────────────────────────────────────────────

  admin: router({
    mintCode: adminProcedure
      .input(
        z.object({
          code: z.string().min(4).max(40).optional(),
          note: z.string().max(280).optional(),
          maxRedemptions: z.number().int().min(1).max(10_000).optional(),
          expiresAt: z
            .string()
            .datetime()
            .optional()
            .transform((v) => (v ? new Date(v) : null)),
        })
      )
      .mutation(async ({ ctx, input }) => {
        return mintCode({
          code: input.code,
          note: input.note,
          maxRedemptions: input.maxRedemptions ?? 1,
          expiresAt: input.expiresAt ?? null,
          createdBy: ctx.user.uid,
        });
      }),

    listCodes: adminProcedure
      .input(z.object({ limit: z.number().int().min(1).max(500).optional() }).optional())
      .query(async ({ input }) => listCodes(input?.limit ?? 100)),

    revokeCode: adminProcedure.input(z.object({ code: z.string() })).mutation(async ({ input }) => {
      await revokeCode(input.code);
      return { ok: true };
    }),

    /** Admin override — grant the waiver without payment (giveaways, comp). */
    grant: adminProcedure
      .input(z.object({ uid: z.string().min(1), note: z.string().max(280).optional() }))
      .mutation(async ({ ctx, input }) => {
        try {
          await grantFeeWaiver({
            uid: input.uid,
            unlockedVia: 'code',
            sourceRef: `admin:${ctx.user.uid}:${input.note ?? ''}`.slice(0, 200),
          });
        } catch (err) {
          if (err instanceof EntitlementAlreadyActiveError) {
            return { ok: true, alreadyActive: true as const };
          }
          throw err;
        }
        return { ok: true, alreadyActive: false as const };
      }),
  }),
});
