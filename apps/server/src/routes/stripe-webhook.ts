/**
 * Stripe Webhook Handler
 *
 * Handles `payment_intent.succeeded` events to issue credits even when
 * the user closes their browser mid-checkout, and `charge.refunded` /
 * `charge.dispute.created` events to claw those credits back. Also handles
 * `identity.verification_session.*` events for Phase 4 likeness-marketplace
 * KYC + liveness verification (see `services/stripe-identity.ts`).
 *
 * Flow:
 *   1. Stripe sends POST /api/stripe/webhook with signed payload
 *   2. Server verifies signature using STRIPE_WEBHOOK_SECRET
 *   3. On payment_intent.succeeded: look up metadata (packageId, userId)
 *      and issue credits (dedup'd against personal + universe-pool purchases)
 *   4. On charge.refunded / charge.dispute.created: find the matching
 *      personal or universe-pool purchase by payment intent ID and debit
 *      the credits that were granted for it (SEC-1 — closes the "pay, claim
 *      credits, then refund/chargeback" gap now that `verifyStripePayment`
 *      only rejects payments *already* refunded/disputed at claim time).
 *   5. On identity.verification_session.verified: mark the matching
 *      likeness/voice consent revision `verified: true` and activate any
 *      listings that were withheld pending verification. On
 *      requires_input / canceled: mark it `failed` so the seller can retry.
 *
 * Requires: STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET env vars. The
 * `identity.verification_session.*` events must be added to this endpoint's
 * event subscription in the Stripe Dashboard, and so must
 * `radar.early_fraud_warning.created` — same endpoint, same secret,
 * no new env var.
 */
import { Hono } from 'hono';
import { db } from '../lib/firebase';
import { getStripe } from '../routers/credits/stripe.routes';
import { DEFAULT_PACKAGES } from '../routers/credits/credits.routes';
import {
  fulfillStripeSubscriptionCheckout,
  getSubscriptionPeriod,
  syncStripeSubscription,
  tierForStripePrice,
} from '../routers/platformSubscriptions/platformSubscriptions.routes';
import { readVerificationSessionMetadata } from '../services/stripe-identity';
import { gpuStore } from '../services/gpu-agent';
import { captureServerEvent } from '../lib/analytics';
import { sendSlackAlert } from '../lib/slack';
import { addPaidPatch, clawbackPatch, holdPatch } from '../services/credits/funds';
import { readPaymentIntentClaim, writePaymentIntentClaim } from '../lib/stripe-payment-claim';
import {
  subscriptionGrantCredits,
  subscriptionGrantMatchesPayment,
} from '../lib/subscription-clawback';

export const stripeWebhookRoutes = new Hono();

type PackageQuote = { credits: number; bonusCredits: number; fiatPriceUsd: number };

/**
 * Subscription id on an invoice. API 2025-03-31+ moved it to
 * `parent.subscription_details.subscription`; older webhook versions carry
 * a top-level `subscription`.
 */
export function invoiceSubscriptionId(invoice: any): string | null {
  const ref = invoice?.parent?.subscription_details?.subscription ?? invoice?.subscription ?? null;
  if (!ref) return null;
  return typeof ref === 'string' ? ref : (ref.id ?? null);
}

/** Package terms recorded on the PaymentIntent by quoteMetadata, else the static package. */
export function quotedPackage<T extends PackageQuote>(
  base: T,
  metadata: Record<string, string | undefined>
): T {
  const cents = Number(metadata.expectedAmountCents);
  const credits = Number(metadata.credits);
  const bonus = Number(metadata.bonusCredits);
  if (!Number.isInteger(cents) || cents <= 0 || !Number.isInteger(credits) || credits <= 0) {
    return base;
  }
  return {
    ...base,
    fiatPriceUsd: cents / 100,
    credits,
    bonusCredits: Number.isInteger(bonus) && bonus >= 0 ? bonus : 0,
  };
}

/** Tell operators an account's credits were frozen. Never fails the webhook. */
async function alertHold(
  held: { uid: string; shortfall: number } | null,
  eventType: string,
  paymentIntentId: string
): Promise<void> {
  if (!held) return;
  console.error(
    `[Stripe Webhook] Credits on hold for ${held.uid}: ${eventType} on ${paymentIntentId}, ` +
      `${held.shortfall} credits already spent.`
  );
  try {
    await sendSlackAlert({
      title: 'Credits on hold',
      body: `\`${held.uid}\` was frozen after ${eventType}. Release with credits.setHold.`,
      severity: 'warn',
      fields: [
        { label: 'payment', value: paymentIntentId },
        { label: 'already spent', value: String(held.shortfall) },
      ],
    });
  } catch (err) {
    console.error('[Stripe Webhook] hold alert failed:', err);
  }
}

stripeWebhookRoutes.post('/webhook', async (c) => {
  const stripeClient = getStripe();
  if (!stripeClient) {
    return c.json({ error: 'Stripe not configured' }, 503);
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return c.json({ error: 'Webhook secret not configured' }, 503);
  }

  const sig = c.req.header('stripe-signature');
  if (!sig) {
    return c.json({ error: 'Missing stripe-signature header' }, 400);
  }

  // Stripe requires the raw body for signature verification
  const rawBody = await c.req.text();

  let event: any;
  try {
    event = stripeClient.webhooks.constructEvent(rawBody, sig, webhookSecret);
  } catch (err: any) {
    console.error('[Stripe Webhook] Signature verification failed:', err.message);
    return c.json({ error: 'Invalid signature' }, 400);
  }

  if (
    event.type === 'checkout.session.completed' ||
    event.type === 'checkout.session.async_payment_succeeded'
  ) {
    try {
      // Unpaid (delayed-method) sessions return 'pending' and are granted on
      // async_payment_succeeded instead.
      const session = event.data.object;
      const result = await fulfillStripeSubscriptionCheckout({
        ...session,
        paymentIntentId:
          typeof session.payment_intent === 'string'
            ? session.payment_intent
            : (session.payment_intent?.id ?? null),
        invoiceId:
          typeof session.invoice === 'string' ? session.invoice : (session.invoice?.id ?? null),
      });
      const meta = event.data.object?.metadata ?? {};
      if (result === 'fulfilled' && meta.userId) {
        // Funnel step 4 (plans). Renewals come through invoice.paid, not here.
        void captureServerEvent('subscription:started', {
          distinctId: String(meta.userId),
          tierId: meta.tierId ?? null,
          billing: meta.billing ?? 'monthly',
          amountUsd: (event.data.object?.amount_total ?? 0) / 100,
        });
      }
    } catch (err) {
      console.error('[Stripe Webhook] Failed to fulfill subscription checkout:', err);
      return c.json({ error: 'Failed to process' }, 500);
    }
  }

  if (event.type === 'invoice.paid') {
    const invoice = event.data.object;
    const subId = invoiceSubscriptionId(invoice);
    // The first invoice (subscription_create) is granted by the Checkout
    // session; plan-change proration invoices grant nothing.
    if (invoice.billing_reason === 'subscription_cycle' && subId) {
      try {
        const sub = await stripeClient.subscriptions.retrieve(subId);
        const period = getSubscriptionPeriod(sub);
        // Portal plan changes switch the price but not the metadata.
        const plan = tierForStripePrice(sub.items?.data?.[0]?.price?.id);
        await fulfillStripeSubscriptionCheckout({
          id: `inv-${invoice.id}`,
          mode: 'subscription',
          customer: typeof sub.customer === 'string' ? sub.customer : (sub.customer?.id ?? null),
          subscription: sub.id,
          metadata: {
            ...((sub.metadata ?? {}) as Record<string, string>),
            ...(plan ?? {}),
          },
          periodStart: period.start,
          periodEnd: period.end,
          paymentIntentId:
            typeof invoice.payment_intent === 'string'
              ? invoice.payment_intent
              : (invoice.payment_intent?.id ?? null),
          invoiceId: invoice.id ?? null,
          chargeId:
            typeof invoice.charge === 'string' ? invoice.charge : (invoice.charge?.id ?? null),
        });
      } catch (err) {
        console.error('[Stripe Webhook] Failed to fulfill subscription renewal:', err);
        return c.json({ error: 'Failed to process' }, 500);
      }
    }
  }

  if (
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted'
  ) {
    try {
      await syncStripeSubscription(
        event.data.object,
        event.type === 'customer.subscription.deleted'
      );
    } catch (err) {
      console.error('[Stripe Webhook] Failed to sync subscription:', err);
      return c.json({ error: 'Failed to process' }, 500);
    }
  }

  if (event.type === 'payment_intent.succeeded') {
    const intent = event.data.object;
    const { packageId, userId } = intent.metadata ?? {};

    if (intent.metadata?.kind === 'gpu_topup' && userId) {
      if (intent.currency !== 'usd' || !(intent.amount_received > 0)) {
        console.error(`[Stripe Webhook] Unexpected GPU top-up ${intent.id}`);
        return c.json({ error: 'unexpected payment' }, 400);
      }
      try {
        const credited = await gpuStore().money.creditTopup(
          intent.id,
          userId,
          intent.amount_received
        );
        return c.json({ received: true, alreadyProcessed: !credited });
      } catch (err) {
        console.error('[Stripe Webhook] Failed to credit GPU top-up:', err);
        return c.json({ error: 'Failed to process' }, 500); // Stripe retries
      }
    }

    if (!packageId || !userId) {
      // Not a credit purchase PaymentIntent — ignore
      return c.json({ received: true });
    }

    try {
      const basePkg = DEFAULT_PACKAGES.find((p) => p.id === packageId);
      if (!basePkg) {
        console.error(`[Stripe Webhook] Unknown package: ${packageId}`);
        return c.json({ received: true, error: 'Unknown package' });
      }
      // Grant the quote recorded on the intent at creation (live pricing at
      // checkout time). Intents created before that metadata existed fall back
      // to the static package.
      const pkg = quotedPackage(basePkg, intent.metadata ?? {});

      // Defense-in-depth: never grant credits if the actual paid amount is less
      // than the package price. createPaymentIntent derives amount server-side,
      // but if a legacy or tampered intent arrives we refuse to issue credits.
      const expectedCents = Math.round(pkg.fiatPriceUsd * 100);
      if (typeof intent.amount !== 'number' || intent.amount < expectedCents) {
        console.error(
          `[Stripe Webhook] Amount mismatch for ${intent.id}: paid=${intent.amount} expected>=${expectedCents} package=${packageId}`
        );
        // 400 — do not retry; this is a permanent mismatch
        return c.json({ error: 'amount mismatch' }, 400);
      }

      const totalCredits = pkg.credits + pkg.bonusCredits;

      // Atomic: dedup + balance update + tx record in one Firestore transaction
      const txDocId = `fiat-${intent.id}`;
      let alreadyProcessed = false;
      await db.runTransaction(async (tx) => {
        const dedupRef = db.collection('creditTransactions').doc(txDocId);
        const userRef = db.collection('userCredits').doc(userId);
        const cardClaim = {
          paymentIntentId: intent.id as string,
          purpose: `credits:${packageId}`,
          callerUid: userId,
        };
        const dedupDoc = await tx.get(dedupRef);
        const claimState = await readPaymentIntentClaim(tx, cardClaim);
        const userDoc = await tx.get(userRef);
        if (dedupDoc.exists || claimState === 'idempotent') {
          alreadyProcessed = true;
          return;
        }

        const prev = userDoc.data() ?? {};

        writePaymentIntentClaim(tx, cardClaim);
        tx.set(
          userRef,
          {
            uid: userId,
            ...addPaidPatch(prev, totalCredits),
            totalPurchased: (prev.totalPurchased || 0) + pkg.credits,
            totalBonusReceived: (prev.totalBonusReceived || 0) + pkg.bonusCredits,
            totalFiatPurchases: (prev.totalFiatPurchases || 0) + 1,
            totalSpent: prev.totalSpent || 0,
            totalLoarPurchases: prev.totalLoarPurchases || 0,
            updatedAt: new Date(),
            ...(!userDoc.exists && { createdAt: new Date() }),
          },
          { merge: true }
        );

        tx.set(dedupRef, {
          id: txDocId,
          uid: userId,
          type: 'purchase',
          paymentMethod: 'card',
          packageId,
          packageName: pkg.name,
          credits: pkg.credits,
          bonusCredits: pkg.bonusCredits,
          totalCredits,
          pricePaidUsd: pkg.fiatPriceUsd,
          marginPercent: 35,
          paymentRef: intent.id,
          amountPaid: intent.amount,
          source: 'stripe_webhook',
          createdAt: new Date(),
        });
      });

      if (alreadyProcessed) {
        return c.json({ received: true, alreadyProcessed: true });
      }

      console.log(`[Stripe Webhook] Issued ${totalCredits} credits to ${userId} for ${packageId}`);
      // Funnel step 4 (credit packs).
      // Same event and dedup id as credits.purchaseWithFiat, so one fires per payment.
      void captureServerEvent('credits:purchase_completed', {
        distinctId: userId,
        paymentMethod: 'card',
        packageId,
        credits: totalCredits,
        pricePaidUsd: pkg.fiatPriceUsd,
      });
    } catch (err) {
      console.error('[Stripe Webhook] Failed to issue credits:', err);
      // Return 500 so Stripe retries
      return c.json({ error: 'Failed to process' }, 500);
    }
  }

  // The card network says this charge is probably stolen-card fraud. It comes
  // days before the chargeback, so freeze what is left of the credits now.
  if (event.type === 'radar.early_fraud_warning.created') {
    const warning = event.data.object;
    const paymentIntentId: string | null =
      typeof warning.payment_intent === 'string'
        ? warning.payment_intent
        : (warning.payment_intent?.id ?? null);
    if (!paymentIntentId) return c.json({ received: true });
    try {
      const txCol = db.collection('creditTransactions');
      const pack = await txCol.doc(`fiat-${paymentIntentId}`).get();
      let uid = pack.data()?.uid as string | undefined;
      if (!uid) {
        const sub = await txCol
          .where('stripePaymentIntentId', '==', paymentIntentId)
          .limit(1)
          .get();
        uid = sub.docs[0]?.data()?.uid as string | undefined;
      }
      if (uid) {
        await db
          .collection('userCredits')
          .doc(uid)
          .set({ ...holdPatch('fraud_warning'), updatedAt: new Date() }, { merge: true });
        await alertHold({ uid, shortfall: 0 }, event.type, paymentIntentId);
      }
    } catch (err) {
      console.error('[Stripe Webhook] Failed to process fraud warning:', err);
      return c.json({ error: 'Failed to process' }, 500);
    }
  }

  if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
    // Both event payloads carry the originating PaymentIntent ID: `charge.refunded`'s
    // object is the Charge itself, `charge.dispute.created`'s object is a Dispute
    // that also exposes `payment_intent`.
    const obj = event.data.object;
    const paymentIntentId: string | undefined =
      typeof obj.payment_intent === 'string'
        ? obj.payment_intent
        : (obj.payment_intent?.id ?? obj.id);
    const invoiceId: string | undefined =
      typeof obj.invoice === 'string' ? obj.invoice : (obj.invoice?.id ?? undefined);
    const chargeId: string | undefined =
      typeof obj.charge === 'string'
        ? obj.charge
        : (obj.charge?.id ?? (event.type === 'charge.refunded' ? obj.id : undefined));

    if (!paymentIntentId) {
      return c.json({ received: true });
    }

    try {
      // Claw back whichever grant(s) this PaymentIntent funded. The balance is
      // clamped at 0. Credits already spent become `creditDebt` and put the
      // account on hold; a chargeback always does (services/credits/funds.ts).
      let clawedBack = false;
      const isDispute = event.type === 'charge.dispute.created';
      let held: { uid: string; shortfall: number } | null = null;

      // 0. Shared-GPU balance. A partial refund only takes back what was refunded.
      const gpuTopup = await gpuStore().money.clawbackTopup(
        paymentIntentId,
        event.type === 'charge.refunded' ? obj.amount_refunded : null
      );
      if (gpuTopup) return c.json({ received: true });
      if (obj.metadata?.kind === 'gpu_topup') {
        // The refund arrived before the payment was credited. Have Stripe retry.
        return c.json({ error: 'Top-up not credited yet' }, 500);
      }

      // 1. Personal credit purchase (purchaseWithFiat / this webhook's own
      //    payment_intent.succeeded branch both write to this same doc id).
      const personalTxRef = db.collection('creditTransactions').doc(`fiat-${paymentIntentId}`);
      await db.runTransaction(async (tx) => {
        const dedupDoc = await tx.get(personalTxRef);
        if (!dedupDoc.exists) return;
        const data = dedupDoc.data() ?? {};
        if (data.refunded) return; // already clawed back
        const totalCredits = (data.totalCredits as number) || 0;
        const uid = data.uid as string | undefined;
        if (!uid || totalCredits <= 0) return;

        const userRef = db.collection('userCredits').doc(uid);
        const userDoc = await tx.get(userRef);
        const {
          patch,
          clawedBack: taken,
          shortfall,
        } = clawbackPatch(userDoc.data(), totalCredits, isDispute);

        tx.set(userRef, { ...patch, updatedAt: new Date() }, { merge: true });
        tx.set(
          personalTxRef,
          {
            refunded: true,
            refundedAt: new Date(),
            refundEventType: event.type,
            creditsClawedBack: taken,
          },
          { merge: true }
        );
        clawedBack = true;
        if (isDispute || shortfall > 0) held = { uid, shortfall };
      });

      // 2. Universe shared-pool funding (fundPool writes fund-{universeId}-{paymentRef}).
      const poolTxSnap = await db
        .collection('universeCreditTransactions')
        .where('paymentRef', '==', paymentIntentId)
        .where('type', '==', 'fund')
        .limit(1)
        .get();
      if (!poolTxSnap.empty) {
        const poolTxRef = poolTxSnap.docs[0].ref;
        await db.runTransaction(async (tx) => {
          const dedupDoc = await tx.get(poolTxRef);
          if (!dedupDoc.exists) return;
          const data = dedupDoc.data() ?? {};
          if (data.refunded) return;
          const credits = (data.credits as number) || 0;
          const universeId = data.universeId as string | undefined;
          if (!universeId || credits <= 0) return;

          const poolRef = db.collection('universeCredits').doc(universeId);
          const poolDoc = await tx.get(poolRef);
          const prevBalance = (poolDoc.data()?.balance as number) || 0;
          const newBalance = Math.max(0, prevBalance - credits);

          tx.set(poolRef, { balance: newBalance, updatedAt: new Date() }, { merge: true });
          tx.set(
            poolTxRef,
            {
              refunded: true,
              refundedAt: new Date(),
              refundEventType: event.type,
              creditsClawedBack: prevBalance - newBalance,
            },
            { merge: true }
          );
          clawedBack = true;
          if (newBalance === 0 && prevBalance < credits) {
            console.error(
              `[Stripe Webhook] Refund clawback for ${paymentIntentId}: universe ${universeId} pool balance ` +
                `was insufficient to fully claw back ${credits} credits (only had ${prevBalance}). Flagged for manual review.`
            );
          }
        });
      }

      // 3. Subscription credit grants (Checkout / invoice.paid). These write
      //    `sub-stripe-*` rows with the invoice / charge / PaymentIntent ids.
      const subQueries = [
        db
          .collection('creditTransactions')
          .where('stripePaymentIntentId', '==', paymentIntentId)
          .limit(5)
          .get(),
      ];
      if (invoiceId) {
        subQueries.push(
          db
            .collection('creditTransactions')
            .where('stripeInvoiceId', '==', invoiceId)
            .limit(5)
            .get()
        );
      }
      if (chargeId) {
        subQueries.push(
          db.collection('creditTransactions').where('stripeChargeId', '==', chargeId).limit(5).get()
        );
      }
      const subSnaps = await Promise.all(subQueries);
      const seenSubDocs = new Set<string>();
      for (const snap of subSnaps) {
        for (const doc of snap.docs) {
          if (seenSubDocs.has(doc.id)) continue;
          seenSubDocs.add(doc.id);
          const preview = doc.data() ?? {};
          if (
            !subscriptionGrantMatchesPayment(preview, {
              paymentIntentId,
              invoiceId,
              chargeId,
            })
          ) {
            continue;
          }
          await db.runTransaction(async (tx) => {
            const grantDoc = await tx.get(doc.ref);
            if (!grantDoc.exists) return;
            const data = grantDoc.data() ?? {};
            if (data.refunded) return;
            if (
              !subscriptionGrantMatchesPayment(data, {
                paymentIntentId,
                invoiceId,
                chargeId,
              })
            ) {
              return;
            }
            const credits = subscriptionGrantCredits(data);
            const uid = data.uid as string | undefined;
            if (!uid || credits <= 0) return;

            const userRef = db.collection('userCredits').doc(uid);
            const userDoc = await tx.get(userRef);
            const {
              patch,
              clawedBack: taken,
              shortfall,
            } = clawbackPatch(userDoc.data(), credits, isDispute);

            tx.set(userRef, { ...patch, updatedAt: new Date() }, { merge: true });
            tx.set(
              doc.ref,
              {
                refunded: true,
                refundedAt: new Date(),
                refundEventType: event.type,
                creditsClawedBack: taken,
              },
              { merge: true }
            );
            clawedBack = true;
            if (isDispute || shortfall > 0) held = { uid, shortfall };
          });
        }
      }

      await alertHold(held, event.type, paymentIntentId);

      console.log(
        `[Stripe Webhook] Processed ${event.type} for ${paymentIntentId}: clawedBack=${clawedBack}`
      );
    } catch (err) {
      console.error(`[Stripe Webhook] Failed to process ${event.type} clawback:`, err);
      // Return 500 so Stripe retries
      return c.json({ error: 'Failed to process' }, 500);
    }
  }

  if (
    event.type === 'identity.verification_session.verified' ||
    event.type === 'identity.verification_session.requires_input' ||
    event.type === 'identity.verification_session.canceled'
  ) {
    const session = event.data.object;
    const meta = readVerificationSessionMetadata(session);
    if (!meta) {
      console.error(`[Stripe Webhook] ${event.type} missing entityId/consentId/uid metadata`);
      return c.json({ received: true });
    }
    const { entityId, consentId } = meta;

    try {
      const consentRef = db
        .collection('likenessConsents')
        .doc(entityId)
        .collection('revisions')
        .doc(consentId);
      const consentSnap = await consentRef.get();
      if (!consentSnap.exists) {
        console.error(`[Stripe Webhook] ${event.type}: consent ${entityId}/${consentId} not found`);
        return c.json({ received: true });
      }

      if (event.type === 'identity.verification_session.verified') {
        await consentRef.update({
          verified: true,
          verificationStatus: 'verified',
          updatedAt: new Date(),
        });

        // Activate any listings that were created but withheld pending
        // verification — mirrors revokeConsent's batch-deactivate.
        const pending = await db
          .collection('likenessListings')
          .where('entityId', '==', entityId)
          .where('pendingVerification', '==', true)
          .get();
        const batch = db.batch();
        for (const doc of pending.docs) {
          batch.update(doc.ref, {
            active: true,
            pendingVerification: false,
            verified: true,
            updatedAt: new Date(),
          });
        }
        await batch.commit();

        console.log(
          `[Stripe Webhook] Verified consent ${entityId}/${consentId}, activated ${pending.size} listing(s)`
        );
      } else {
        const lastError = (session as { last_error?: { reason?: string } | null }).last_error;
        await consentRef.update({
          verificationStatus: 'failed',
          updatedAt: new Date(),
        });
        console.log(
          `[Stripe Webhook] ${event.type} for ${entityId}/${consentId}: ${lastError?.reason ?? 'no reason given'}`
        );
      }
    } catch (err) {
      console.error(`[Stripe Webhook] Failed to process ${event.type}:`, err);
      // Return 500 so Stripe retries
      return c.json({ error: 'Failed to process' }, 500);
    }
  }

  return c.json({ received: true });
});
