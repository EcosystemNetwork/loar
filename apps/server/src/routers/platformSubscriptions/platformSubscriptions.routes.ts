/**
 * Platform Subscription Router — Stripe-based monthly plans with credit refreshes.
 *
 * Tiers: Starter, Plus, Ultra (popular), Business
 * Each tier includes monthly credits that refresh on billing cycle.
 * One-time credit top-ups remain available alongside subscriptions.
 *
 * Flow:
 *   1. User picks a tier on /pricing
 *   2. createCheckoutSession → Stripe Checkout (subscription mode)
 *   3. Stripe webhook invoice.paid → credit refresh
 *   4. createPortalSession → Stripe Billing Portal for management
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { publicProcedure, sessionProcedure, router } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { cardCheckFor, getStripe } from '../credits/stripe.routes';
import { getPlatformConfig } from '../../services/platformConfig';
import { resolvePurchaseEnabled } from '../../lib/purchase-flag';
import { createPublicClient, http, parseUnits, type Hash } from 'viem';
import { mainnet, sepolia } from 'viem/chains';
import { resolvePaymentChainId } from '../../lib/payment-chains';
import { claimTxHash } from '../../services/tx-verify';
import { addPaidPatch } from '../../services/credits/funds';
import { readPaymentIntentClaim, writePaymentIntentClaim } from '../../lib/stripe-payment-claim';

// ── $LOAR pricing ────────────────────────────────────────────────────
// Each $LOAR = $0.0025 (0.25 cents)
const LOAR_PRICE_USD = 0.0025;

const LOAR_TOKEN_ADDRESS = (process.env.LOAR_TOKEN_ADDRESS ?? '') as `0x${string}`;
const TREASURY_ADDRESS = (process.env.TREASURY_ADDRESS ?? '') as `0x${string}`;
const TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' as const;

const LOAR_SUBSCRIPTION_MIN_CONFIRMATIONS = 6n;

function getChainClient(chainId?: number) {
  const id = resolvePaymentChainId(chainId);
  if (id === mainnet.id) {
    return createPublicClient({
      chain: mainnet,
      transport: http(process.env.RPC_URL_MAINNET ?? ''),
    });
  }
  if (id !== sepolia.id) {
    throw new Error(`No payment RPC client for chain ${id}.`);
  }
  return createPublicClient({
    chain: sepolia,
    transport: http(process.env.RPC_URL ?? process.env.PONDER_RPC_URL_2 ?? ''),
  });
}

/** Annual price is the discounted per-month rate, so a year is that rate times 12. */
export function platformSubscriptionLoarQuote(
  tier: Pick<SubscriptionTier, 'monthlyPriceUsd' | 'annualPriceUsd' | 'monthlyCredits'>,
  billing: 'monthly' | 'annual'
): { periodMonths: number; priceUsd: number; expectedLoarTokens: number; credits: number } {
  const periodMonths = billing === 'annual' ? 12 : 1;
  const priceUsd =
    (billing === 'annual' ? tier.annualPriceUsd : tier.monthlyPriceUsd) * periodMonths;
  return {
    periodMonths,
    priceUsd,
    expectedLoarTokens: usdToLoarTokens(priceUsd),
    credits: tier.monthlyCredits * periodMonths,
  };
}

/** Calculate $LOAR tokens needed for a USD price */
function usdToLoarTokens(usd: number): number {
  return Math.ceil(usd / LOAR_PRICE_USD);
}

// ── Tier definitions ─────────────────────────────────────────────────

export interface SubscriptionTierFeatures {
  maxVideoQuality: 'standard' | 'premium';
  maxConcurrentJobs: number;
  priorityQueue: boolean;
  privateContent: boolean;
  apiAccess: boolean;
  maxStorageGb: number;
  teamSeats: number;
  commercialLicense: boolean;
  customModels: boolean;
  dedicatedSupport: boolean;
}

export interface SubscriptionTier {
  id: string;
  name: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number; // per month when billed annually
  monthlyCredits: number;
  popular?: boolean;
  features: SubscriptionTierFeatures;
  featureList: string[]; // UI display bullets
}

// Credits are sized so every plan costs about $0.010 a credit monthly
// ($0.008 annually), below one-time packs (~$0.0108). A credit costs us about
// $0.0074 at the provider (creditCost = provider USD x 1.35 / $0.01), so a
// fully used annual plan still covers provider cost and card fees.
// Prices themselves live in Stripe (STRIPE_PRICE_*); change only credits here.
const PLATFORM_TIERS: SubscriptionTier[] = [
  {
    id: 'starter',
    name: 'Starter',
    monthlyPriceUsd: 15,
    annualPriceUsd: 12,
    monthlyCredits: 1500,
    features: {
      maxVideoQuality: 'standard',
      maxConcurrentJobs: 1,
      priorityQueue: false,
      privateContent: false,
      apiAccess: false,
      maxStorageGb: 5,
      teamSeats: 0,
      commercialLicense: false,
      customModels: false,
      dedicatedSupport: false,
    },
    featureList: [
      '1,500 credits/month',
      'Unlimited universes',
      '720p video generation',
      '1 concurrent job',
      '5 GB storage',
      'Community support',
    ],
  },
  {
    id: 'plus',
    name: 'Plus',
    monthlyPriceUsd: 40,
    annualPriceUsd: 32,
    monthlyCredits: 4000,
    features: {
      maxVideoQuality: 'premium',
      maxConcurrentJobs: 3,
      priorityQueue: false,
      privateContent: true,
      apiAccess: false,
      maxStorageGb: 25,
      teamSeats: 0,
      commercialLicense: false,
      customModels: false,
      dedicatedSupport: false,
    },
    featureList: [
      '4,000 credits/month',
      'Unlimited universes',
      '4K video generation',
      '3 concurrent jobs',
      '25 GB storage',
      'Private content',
      'All AI models',
    ],
  },
  {
    id: 'ultra',
    name: 'Ultra',
    monthlyPriceUsd: 80,
    annualPriceUsd: 64,
    monthlyCredits: 8000,
    popular: true,
    features: {
      maxVideoQuality: 'premium',
      maxConcurrentJobs: 5,
      priorityQueue: true,
      privateContent: true,
      apiAccess: true,
      maxStorageGb: 100,
      teamSeats: 0,
      commercialLicense: true,
      customModels: true,
      dedicatedSupport: false,
    },
    featureList: [
      '8,000 credits/month',
      'Unlimited universes',
      '4K video generation',
      '5 concurrent jobs',
      'Priority queue',
      '100 GB storage',
      'API access',
      'Commercial license',
      'Custom model training',
    ],
  },
  {
    id: 'business',
    name: 'Business',
    monthlyPriceUsd: 150,
    annualPriceUsd: 120,
    monthlyCredits: 15000,
    features: {
      maxVideoQuality: 'premium',
      maxConcurrentJobs: 10,
      priorityQueue: true,
      privateContent: true,
      apiAccess: true,
      maxStorageGb: 500,
      teamSeats: 5,
      commercialLicense: true,
      customModels: true,
      dedicatedSupport: true,
    },
    featureList: [
      '15,000 credits/month',
      'Unlimited universes',
      '4K video generation',
      '10 concurrent jobs',
      'Priority queue',
      '500 GB storage',
      'API access',
      'Commercial license',
      'Custom model training',
      '5 team seats',
      'Dedicated support',
    ],
  },
];

// ── Stripe Price ID mapping ──────────────────────────────────────────

function getStripePriceId(tierId: string, billing: 'monthly' | 'annual'): string | null {
  const prefix = billing === 'annual' ? 'STRIPE_PRICE_ANNUAL_' : 'STRIPE_PRICE_';
  return process.env[`${prefix}${tierId.toUpperCase()}`] ?? null;
}

// ── Firestore helpers ────────────────────────────────────────────────

/** Stripe statuses that still renew (or may, once a retry succeeds). */
function isLiveStripeStatus(status: string | undefined): boolean {
  return (
    status === 'active' || status === 'trialing' || status === 'past_due' || status === 'unpaid'
  );
}

const subscriptionsCol = () => db.collection('platformSubscriptions');

async function getUserSubscription(uid: string) {
  const doc = await subscriptionsCol().doc(uid.toLowerCase()).get();
  if (!doc.exists) return null;
  return doc.data() as {
    uid: string;
    tierId: string;
    stripeSubscriptionId: string;
    stripeCustomerId: string;
    status: string;
    currentPeriodStart: any;
    currentPeriodEnd: any;
    cancelAtPeriodEnd: boolean;
    creditsRefreshedAt: any;
    createdAt: any;
    updatedAt: any;
  };
}

// ── Router ───────────────────────────────────────────────────────────

export const platformSubscriptionsRouter = router({
  /** Get all subscription tiers with pricing (USD + $LOAR) */
  getTiers: publicProcedure.query(async () => {
    return PLATFORM_TIERS.map((tier) => ({
      ...tier,
      loarPriceUsd: LOAR_PRICE_USD,
      // $LOAR token amounts needed
      monthlyLoarTokens: usdToLoarTokens(tier.monthlyPriceUsd),
      annualLoarTokens: usdToLoarTokens(tier.annualPriceUsd),
    }));
  }),

  /** Get the current user's active subscription */
  getMySubscription: sessionProcedure.query(async ({ ctx }) => {
    const sub = await getUserSubscription(ctx.user.uid);
    if (!sub) return null;

    const tier = PLATFORM_TIERS.find((t) => t.id === sub.tierId);
    return {
      ...sub,
      tier: tier ?? null,
      currentPeriodStart:
        sub.currentPeriodStart?.toDate?.()?.toISOString?.() ?? sub.currentPeriodStart,
      currentPeriodEnd: sub.currentPeriodEnd?.toDate?.()?.toISOString?.() ?? sub.currentPeriodEnd,
      creditsRefreshedAt:
        sub.creditsRefreshedAt?.toDate?.()?.toISOString?.() ?? sub.creditsRefreshedAt,
    };
  }),

  /** Create a Stripe Checkout Session for a subscription */
  createCheckoutSession: sessionProcedure
    .input(
      z.object({
        tierId: z.enum(['starter', 'plus', 'ultra', 'business']),
        billing: z.enum(['monthly', 'annual']).default('monthly'),
        successUrl: z.string().url(),
        cancelUrl: z.string().url(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const stripeClient = getStripe();
      if (!stripeClient) {
        throw new Error('Stripe is not configured. Card payments unavailable.');
      }
      const cfg = await getPlatformConfig();
      if (
        !resolvePurchaseEnabled({
          stored: cfg.purchaseEnabled,
          stripeConfigured: true,
          envOverride: process.env.PURCHASE_ENABLED,
        })
      ) {
        throw new Error('Purchasing is temporarily unavailable.');
      }

      const priceId = getStripePriceId(input.tierId, input.billing);
      if (!priceId) {
        throw new Error(
          `Stripe price not configured for ${input.tierId}/${input.billing}. Set STRIPE_PRICE_${input.billing === 'annual' ? 'ANNUAL_' : ''}${input.tierId.toUpperCase()} env var.`
        );
      }

      // Check for existing subscription
      const existing = await getUserSubscription(ctx.user.uid);
      // A second Checkout would start a second recurring subscription that
      // also renews and grants credits. Plan changes go through the portal.
      if (existing?.stripeSubscriptionId && isLiveStripeStatus(existing.status)) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'You already have a card subscription. Use Manage billing to change plans.',
        });
      }
      const customerOptions: Record<string, any> = {};

      if (existing?.stripeCustomerId) {
        customerOptions.customer = existing.stripeCustomerId;
      } else {
        customerOptions.customer_email = ctx.user.email || undefined;
      }

      const cardCheck = await cardCheckFor(ctx.user.uid);
      const session = await stripeClient.checkout.sessions.create({
        mode: 'subscription',
        ...cardCheck,
        line_items: [{ price: priceId, quantity: 1 }],
        ...customerOptions,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        metadata: {
          userId: ctx.user.uid,
          tierId: input.tierId,
          billing: input.billing,
        },
        subscription_data: {
          metadata: {
            userId: ctx.user.uid,
            tierId: input.tierId,
            billing: input.billing,
          },
        },
      });

      return { url: session.url, sessionId: session.id };
    }),

  /** Create a Stripe Billing Portal session for subscription management */
  createPortalSession: sessionProcedure
    .input(z.object({ returnUrl: z.string().url() }))
    .mutation(async ({ input, ctx }) => {
      const stripeClient = getStripe();
      if (!stripeClient) throw new Error('Stripe is not configured.');

      const sub = await getUserSubscription(ctx.user.uid);
      if (!sub?.stripeCustomerId) {
        throw new Error('No active subscription found.');
      }

      const session = await stripeClient.billingPortal.sessions.create({
        customer: sub.stripeCustomerId,
        return_url: input.returnUrl,
      });

      return { url: session.url };
    }),

  /** Cancel subscription at period end */
  cancelSubscription: sessionProcedure.mutation(async ({ ctx }) => {
    const sub = await getUserSubscription(ctx.user.uid);
    if (!sub) throw new Error('No active subscription found.');

    // Stripe-managed subs
    if (sub.stripeSubscriptionId) {
      const stripeClient = getStripe();
      if (stripeClient) {
        await stripeClient.subscriptions.update(sub.stripeSubscriptionId, {
          cancel_at_period_end: true,
        });
      }
    }

    await subscriptionsCol().doc(ctx.user.uid.toLowerCase()).update({
      cancelAtPeriodEnd: true,
      updatedAt: new Date(),
    });

    return { ok: true };
  }),

  /**
   * Subscribe with $LOAR tokens — on-chain payment.
   *
   * User transfers $LOAR to treasury, then calls this with the txHash.
   * Server verifies the transfer, creates a 30-day subscription, and issues credits.
   *
   * Each $LOAR = $0.0025 (0.25 cents).
   */
  subscribeWithLoar: sessionProcedure
    .input(
      z.object({
        tierId: z.enum(['starter', 'plus', 'ultra', 'business']),
        billing: z.enum(['monthly', 'annual']).default('monthly'),
        txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/, 'Invalid transaction hash'),
        loarAmount: z.string(), // $LOAR tokens transferred (wei/18-decimal string)
        chainId: z.number().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const tier = PLATFORM_TIERS.find((t) => t.id === input.tierId);
      if (!tier) throw new Error('Invalid tier');

      const quote = platformSubscriptionLoarQuote(tier, input.billing);
      const expectedWei = parseUnits(quote.expectedLoarTokens.toString(), 18);
      const chainId = resolvePaymentChainId(input.chainId);
      const txHash = input.txHash.toLowerCase();
      if (!ctx.user.address) {
        throw new Error('A wallet address is required to pay with $LOAR.');
      }

      // Verify on-chain $LOAR transfer
      if (!LOAR_TOKEN_ADDRESS || LOAR_TOKEN_ADDRESS === '0x') {
        throw new Error('LOAR_TOKEN_ADDRESS is not configured');
      }
      if (!TREASURY_ADDRESS || TREASURY_ADDRESS === '0x') {
        throw new Error('TREASURY_ADDRESS is not configured');
      }

      const client = getChainClient(chainId);

      let receipt: Awaited<ReturnType<typeof client.getTransactionReceipt>>;
      try {
        receipt = await client.getTransactionReceipt({ hash: txHash as Hash });
      } catch {
        throw new Error('Transaction not found on-chain. Wait for confirmation and try again.');
      }

      if (receipt.status !== 'success') {
        throw new Error('Transaction was reverted on-chain.');
      }

      let latestBlock: bigint;
      try {
        latestBlock = await client.getBlockNumber();
      } catch {
        throw new Error(
          'Could not confirm transaction finality (RPC error reading latest block). Please retry shortly.'
        );
      }
      const confirmations = latestBlock - receipt.blockNumber;
      if (confirmations < LOAR_SUBSCRIPTION_MIN_CONFIRMATIONS) {
        throw new Error(
          `Transaction has only ${confirmations} confirmation(s); need ≥ ${LOAR_SUBSCRIPTION_MIN_CONFIRMATIONS}. Retry shortly.`
        );
      }

      // Find $LOAR Transfer event from this user to the treasury.
      const transferLog = receipt.logs.find((log) => {
        if (
          log.address.toLowerCase() !== LOAR_TOKEN_ADDRESS.toLowerCase() ||
          log.topics[0] !== TRANSFER_TOPIC ||
          !log.topics[1] ||
          !log.topics[2]
        ) {
          return false;
        }
        const from = `0x${log.topics[1].slice(26)}`.toLowerCase();
        const to = `0x${log.topics[2].slice(26)}`.toLowerCase();
        return from === ctx.user.address!.toLowerCase() && to === TREASURY_ADDRESS.toLowerCase();
      });

      if (!transferLog) {
        throw new Error(
          'No $LOAR transfer from your wallet to the treasury found in this transaction.'
        );
      }

      const transferredWei = BigInt(transferLog.data);
      const minRequired = (expectedWei * 99n) / 100n; // 1% tolerance
      if (transferredWei < minRequired) {
        throw new Error(
          `Insufficient $LOAR. Expected ${quote.expectedLoarTokens} LOAR, got ${(transferredWei / 10n ** 18n).toString()}.`
        );
      }

      await claimTxHash({
        txHash,
        purpose: `platform-sub:${input.tierId}:${input.billing}`,
        callerUid: ctx.user.uid,
        chainId,
        replay: 'reject',
      });

      const dedupKey = `sub-loar-${chainId}-${txHash}`;
      const existingTx = await db.collection('creditTransactions').doc(dedupKey).get();
      if (existingTx.exists) {
        throw new Error('This transaction has already been used.');
      }

      // Calculate subscription period
      const now = new Date();
      const periodMonths = quote.periodMonths;
      const periodEnd = new Date(now);
      periodEnd.setMonth(periodEnd.getMonth() + periodMonths);

      const uid = ctx.user.uid.toLowerCase();

      // Create subscription + issue credits atomically
      await db.runTransaction(async (tx) => {
        const txDocRef = db.collection('creditTransactions').doc(dedupKey);
        const txDoc = await tx.get(txDocRef);
        if (txDoc.exists) return; // Double-check dedup

        // Write subscription record
        const subRef = subscriptionsCol().doc(uid);
        tx.set(subRef, {
          uid,
          tierId: input.tierId,
          stripeSubscriptionId: null, // $LOAR-paid, no Stripe
          stripeCustomerId: null,
          status: 'active',
          paymentMethod: 'loar',
          billing: input.billing,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: false,
          creditsRefreshedAt: now,
          loarPaid: input.loarAmount,
          txHash,
          createdAt: now,
          updatedAt: now,
        });

        // Issue credits
        const creditsRef = db.collection('userCredits').doc(uid);
        const creditsDoc = await tx.get(creditsRef);
        const current = creditsDoc.data();

        // For annual, issue all 12 months up front
        const totalCredits = quote.credits;

        tx.set(
          creditsRef,
          {
            ...addPaidPatch(current, totalCredits),
            totalPurchased: (current?.totalPurchased ?? 0) + totalCredits,
            updatedAt: now,
            ...(creditsDoc.exists ? {} : { createdAt: now, totalSpent: 0, totalBonusReceived: 0 }),
          },
          { merge: true }
        );

        tx.set(txDocRef, {
          uid,
          type: 'subscription_purchase',
          tierId: input.tierId,
          tierName: tier.name,
          billing: input.billing,
          credits: totalCredits,
          bonusCredits: 0,
          totalCredits,
          paymentMethod: 'loar',
          loarTokensPaid: input.loarAmount,
          pricePaidUsd: quote.priceUsd,
          txHash,
          createdAt: now,
        });
      });

      return {
        ok: true,
        tierId: input.tierId,
        tierName: tier.name,
        billing: input.billing,
        creditsIssued: quote.credits,
        periodEnd: periodEnd.toISOString(),
        loarPaid: quote.expectedLoarTokens,
      };
    }),
});

// ── Webhook helpers (called from stripe-webhook.ts) ──────────────────

// Stripe API 2025-04-30+ moved current_period_start/end onto subscription items.
// Older webhooks may still carry them on the subscription itself, so probe both.
export function getSubscriptionPeriod(sub: any): { start?: number; end?: number } {
  const item = Array.isArray(sub?.items?.data) ? sub.items.data[0] : undefined;
  return {
    start: item?.current_period_start ?? sub?.current_period_start ?? undefined,
    end: item?.current_period_end ?? sub?.current_period_end ?? undefined,
  };
}

// ── Internal: issue credits ──────────────────────────────────────────

async function issueSubscriptionCredits(userId: string, tier: SubscriptionTier, dedupKey: string) {
  const uid = userId.toLowerCase();
  const creditsRef = db.collection('userCredits').doc(uid);
  const txRef = db.collection('creditTransactions').doc(dedupKey);

  await db.runTransaction(async (tx) => {
    const txDoc = await tx.get(txRef);
    if (txDoc.exists) return; // Already processed

    const creditsDoc = await tx.get(creditsRef);
    const current = creditsDoc.data();

    const now = new Date();
    tx.set(
      creditsRef,
      {
        ...addPaidPatch(current, tier.monthlyCredits),
        totalPurchased: (current?.totalPurchased ?? 0) + tier.monthlyCredits,
        updatedAt: now,
        ...(creditsDoc.exists ? {} : { createdAt: now, totalSpent: 0, totalBonusReceived: 0 }),
      },
      { merge: true }
    );

    tx.set(txRef, {
      uid,
      type: 'subscription_refresh',
      tierId: tier.id,
      tierName: tier.name,
      credits: tier.monthlyCredits,
      bonusCredits: 0,
      totalCredits: tier.monthlyCredits,
      paymentMethod: 'subscription',
      createdAt: now,
    });
  });
}

/**
 * Record a Stripe subscription and grant its credits. Called from
 * `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
 * and renewal `invoice.paid` events. `session.id` is the dedup key, so a
 * retried webhook does not double-grant. Renewal callers pass
 * `inv-${invoiceId}` as the id.
 *
 * A session whose payment has not cleared (`payment_status: 'unpaid'`, e.g.
 * a delayed bank debit) returns 'pending' and grants nothing; Stripe sends
 * `checkout.session.async_payment_succeeded` once it clears.
 */
export async function fulfillStripeSubscriptionCheckout(session: {
  id?: string | null;
  mode?: string | null;
  payment_status?: string | null;
  customer?: string | { id?: string | null } | null;
  subscription?: string | { id?: string | null } | null;
  metadata?: Record<string, string> | null;
  /** Unix seconds from the Stripe subscription, when the caller has it. */
  periodStart?: number;
  periodEnd?: number;
  paymentIntentId?: string | null;
  invoiceId?: string | null;
  chargeId?: string | null;
}): Promise<'ignored' | 'pending' | 'fulfilled' | 'duplicate'> {
  if (session.mode && session.mode !== 'subscription') return 'ignored';
  if (
    session.payment_status &&
    session.payment_status !== 'paid' &&
    session.payment_status !== 'no_payment_required'
  ) {
    return 'pending';
  }
  const userId = session.metadata?.userId;
  const tierId = session.metadata?.tierId;
  if (!session.id || !userId || !tierId) return 'ignored';
  const tier = PLATFORM_TIERS.find((t) => t.id === tierId);
  if (!tier) return 'ignored';
  const billing = session.metadata?.billing === 'annual' ? 'annual' : 'monthly';
  const quote = platformSubscriptionLoarQuote(tier, billing);
  const customerId =
    typeof session.customer === 'string' ? session.customer : (session.customer?.id ?? null);
  const subscriptionId =
    typeof session.subscription === 'string'
      ? session.subscription
      : (session.subscription?.id ?? null);
  const now = new Date();
  const periodStart = session.periodStart ? new Date(session.periodStart * 1000) : now;
  let periodEnd: Date;
  if (session.periodEnd) {
    periodEnd = new Date(session.periodEnd * 1000);
  } else {
    periodEnd = new Date(periodStart);
    periodEnd.setMonth(periodEnd.getMonth() + quote.periodMonths);
  }
  const uid = userId.toLowerCase();
  const dedupKey = `sub-stripe-${session.id}`;

  let duplicate = false;
  await db.runTransaction(async (tx) => {
    // Firestore transactions need every read before the first write.
    const txRef = db.collection('creditTransactions').doc(dedupKey);
    const subRef = subscriptionsCol().doc(uid);
    const creditsRef = db.collection('userCredits').doc(uid);
    const paymentIntentId =
      typeof session.paymentIntentId === 'string' && session.paymentIntentId.startsWith('pi_')
        ? session.paymentIntentId
        : null;
    const subClaim = paymentIntentId
      ? {
          paymentIntentId,
          purpose: `subscription:${session.id}`,
          callerUid: uid,
        }
      : null;
    const [existing, subDoc, creditsDoc] = await Promise.all([
      tx.get(txRef),
      tx.get(subRef),
      tx.get(creditsRef),
    ]);
    const claimState = subClaim ? await readPaymentIntentClaim(tx, subClaim) : 'fresh';
    if (existing.exists || claimState === 'idempotent') {
      duplicate = true;
      return;
    }
    tx.set(
      subRef,
      {
        uid,
        tierId,
        stripeSubscriptionId: subscriptionId,
        stripeCustomerId: customerId,
        status: 'active',
        paymentMethod: 'stripe',
        billing,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        creditsRefreshedAt: now,
        updatedAt: now,
        // A renewal keeps the cancel-at-period-end choice and original start.
        ...(subDoc.exists && subDoc.data()?.stripeSubscriptionId === subscriptionId
          ? {}
          : { cancelAtPeriodEnd: false, createdAt: now }),
      },
      { merge: true }
    );
    const current = creditsDoc.data();
    tx.set(
      creditsRef,
      {
        ...addPaidPatch(current, quote.credits),
        totalPurchased: (current?.totalPurchased ?? 0) + quote.credits,
        updatedAt: now,
        ...(creditsDoc.exists ? {} : { createdAt: now, totalSpent: 0, totalBonusReceived: 0 }),
      },
      { merge: true }
    );
    if (subClaim && claimState === 'fresh') {
      writePaymentIntentClaim(tx, subClaim);
    }
    tx.set(txRef, {
      uid,
      type: 'subscription_purchase',
      tierId,
      tierName: tier.name,
      billing,
      credits: quote.credits,
      bonusCredits: 0,
      totalCredits: quote.credits,
      paymentMethod: 'stripe',
      pricePaidUsd: quote.priceUsd,
      stripeSessionId: session.id,
      stripeSubscriptionId: subscriptionId,
      stripePaymentIntentId: paymentIntentId,
      stripeInvoiceId:
        session.invoiceId ?? (session.id?.startsWith('inv-') ? session.id.slice(4) : null),
      stripeChargeId: session.chargeId ?? null,
      createdAt: now,
    });
  });
  return duplicate ? 'duplicate' : 'fulfilled';
}

/** Tier for a Stripe price id, from the STRIPE_PRICE_* env vars. */
export function tierForStripePrice(
  priceId: string | null | undefined
): { tierId: string; billing: 'monthly' | 'annual' } | null {
  if (!priceId) return null;
  for (const tier of PLATFORM_TIERS) {
    for (const billing of ['monthly', 'annual'] as const) {
      if (getStripePriceId(tier.id, billing) === priceId) return { tierId: tier.id, billing };
    }
  }
  return null;
}

/**
 * Mirror a Stripe subscription's state onto the Firestore record, from
 * `customer.subscription.updated` / `.deleted`. Covers cancellations and plan
 * changes made in the Billing Portal. Only touches the record if it still
 * points at this subscription, so an old subscription's events cannot
 * overwrite a newer one.
 */
export async function syncStripeSubscription(
  sub: {
    id: string;
    status: string;
    cancel_at_period_end?: boolean | null;
    metadata?: Record<string, string> | null;
    items?: { data?: Array<{ price?: { id?: string | null } | null }> };
  },
  deleted = false
): Promise<'ignored' | 'synced'> {
  const userId = sub.metadata?.userId;
  if (!userId) return 'ignored';
  const ref = subscriptionsCol().doc(userId.toLowerCase());
  const doc = await ref.get();
  if (!doc.exists || doc.data()?.stripeSubscriptionId !== sub.id) return 'ignored';

  const status = deleted ? 'canceled' : sub.status === 'trialing' ? 'active' : sub.status;
  const period = getSubscriptionPeriod(sub);
  const plan = tierForStripePrice(sub.items?.data?.[0]?.price?.id);
  await ref.update({
    status,
    cancelAtPeriodEnd: !!sub.cancel_at_period_end,
    ...(period.end ? { currentPeriodEnd: new Date(period.end * 1000) } : {}),
    ...(period.start ? { currentPeriodStart: new Date(period.start * 1000) } : {}),
    ...(plan ? { tierId: plan.tierId, billing: plan.billing } : {}),
    updatedAt: new Date(),
  });
  return 'synced';
}
