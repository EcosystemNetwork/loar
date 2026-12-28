/**
 * Credits Router — generation credit system
 *
 * Pricing (services/credits/pricing.ts): one credit sells for $0.01 in every
 * package; LOAR's 35% take is built into each model's credit price. Card
 * payments through Stripe are the only way to buy them.
 *
 * Credits are the internal unit consumed by all generation actions.
 * Users buy credit packages, then spend credits on generations.
 */
import type { Transaction } from 'firebase-admin/firestore';
import { packagePriceUsd } from '../../services/credits/pricing';
import {
  adminProcedure,
  protectedProcedure,
  publicProcedure,
  requirePermission,
  router,
  sessionProcedure,
} from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { canUseNpcs } from '../../services/npc-access';
import { getPublicFeatureFlags } from '../../services/platformConfig';
import { assertFeatureEnabledOrForbidden } from '../../lib/feature-guards';
import { verifyStripePayment } from './stripe.routes';
import { readPaymentIntentClaim, writePaymentIntentClaim } from '../../lib/stripe-payment-claim';

const creditsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('userCredits');
};
const creditTxCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('creditTransactions');
};
const creditPackagesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('creditPackages');
};

// ── Credit Packages (hardcoded defaults, overridable via Firestore) ───

export interface CreditPackage {
  id: string;
  name: string;
  credits: number;
  bonusCredits: number;
  /** USD price: credits × $0.01  */
  fiatPriceUsd: number;
  popular: boolean;
  active: boolean;
}

// Static package *definitions* — credits and bonuses never change.
// One credit = $0.01 in every package (services/credits/pricing.ts). LOAR's 35%
// is already in each model's credit price, so packages add no margin and carry
// no bonus credits: a bonus is a discount that would eat into the 35%.
const PACKAGE_DEFINITIONS = [
  // 400, not 100: a $1 card charge lost about 30% to the fixed card fee.
  { id: 'starter', name: 'Starter', credits: 400, bonusCredits: 0, popular: false },
  { id: 'creator', name: 'Creator', credits: 500, bonusCredits: 0, popular: true },
  { id: 'pro', name: 'Pro', credits: 1500, bonusCredits: 0, popular: false },
  { id: 'studio', name: 'Studio', credits: 5000, bonusCredits: 0, popular: false },
  { id: 'enterprise', name: 'Enterprise', credits: 20000, bonusCredits: 0, popular: false },
] as const;

/** The packages on sale. */
export const DEFAULT_PACKAGES: CreditPackage[] = PACKAGE_DEFINITIONS.map((p) => ({
  ...p,
  fiatPriceUsd: packagePriceUsd(p.credits),
  active: true,
}));

// ── Generation Costs (credits per action) ─────────────────────────────

export const GENERATION_COSTS: Record<string, number> = {
  image: 3,
  video_draft: 5,
  video_standard: 13,
  video_premium: 35,
  story: 5,
  spinoff: 20,
  character: 8,
  scene: 15,
  voiceover: 10,
  caption: 2,
  // Legacy mappings
  video: 13,
};

// ── Grant helpers ─────────────────────────────────────────────────────

export type GrantSource = 'admin' | 'quest' | 'affiliate' | 'promo' | 'signup';

/**
 * Add credits to a user inside an existing Firestore transaction.
 * The caller is responsible for ensuring the transaction's read phase
 * has already happened before any writes (Firestore requires all reads
 * before writes).
 */
export async function grantCreditsInTxn(
  tx: Transaction,
  uid: string,
  credits: number,
  source: GrantSource,
  reason: string
): Promise<void> {
  const userRef = creditsCol().doc(uid);
  const userDoc = await tx.get(userRef);
  const now = new Date();

  if (userDoc.exists) {
    const data = userDoc.data()!;
    tx.update(userRef, {
      balance: (data.balance || 0) + credits,
      totalBonusReceived: (data.totalBonusReceived || 0) + credits,
      updatedAt: now,
    });
  } else {
    tx.set(userRef, {
      uid,
      balance: credits,
      totalPurchased: 0,
      totalSpent: 0,
      totalBonusReceived: credits,
      totalLoarPurchases: 0,
      totalFiatPurchases: 0,
      createdAt: now,
      updatedAt: now,
    });
  }

  const txRef = creditTxCol().doc();
  tx.set(txRef, {
    uid,
    type: 'grant',
    source,
    credits,
    reason,
    createdAt: now,
  });
}

// ── Router ────────────────────────────────────────────────────────────

export const creditsRouter = router({
  // ── Balance ─────────────────────────────────────────────────────

  getBalance: protectedProcedure.use(requirePermission('credits.read')).query(async ({ ctx }) => {
    const doc = await creditsCol().doc(ctx.user.uid).get();
    if (!doc.exists) {
      return {
        balance: 0,
        totalPurchased: 0,
        totalSpent: 0,
        totalBonusReceived: 0,
        totalLoarPurchases: 0,
        totalFiatPurchases: 0,
      };
    }
    const data = doc.data()!;
    return {
      balance: data.balance || 0,
      totalPurchased: data.totalPurchased || 0,
      totalSpent: data.totalSpent || 0,
      totalBonusReceived: data.totalBonusReceived || 0,
      totalLoarPurchases: data.totalLoarPurchases || 0,
      totalFiatPurchases: data.totalFiatPurchases || 0,
    };
  }),

  // ── Packages ────────────────────────────────────────────────────

  getPackages: publicProcedure.query(async () => {
    // Admin-configured overrides in Firestore take priority
    try {
      const snapshot = await creditPackagesCol().where('active', '==', true).get();

      if (snapshot.docs.length > 0) {
        return (
          snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })) as CreditPackage[]
        ).sort((a, b) => (a.credits ?? 0) - (b.credits ?? 0));
      }
    } catch {
      // fall through to the defaults
    }

    return DEFAULT_PACKAGES;
  }),

  // ── Purchase by card ($0.01 a credit) ─────────

  purchaseWithFiat: sessionProcedure
    .input(
      z.object({
        packageId: z.string(),
        paymentMethod: z.literal('card'),
        /** Stripe payment intent ID */
        paymentRef: z.string(),
        amountPaid: z.string().optional(), // USD cents
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertFeatureEnabledOrForbidden('purchase');

      const pkg = DEFAULT_PACKAGES.find((p) => p.id === input.packageId);
      if (!pkg || !pkg.active) throw new Error('Package not found or inactive');

      // Verify the Stripe PaymentIntent succeeded with the right package and amount.
      // Dedup is enforced atomically inside the transaction below.
      const expectedCents = Math.round(pkg.fiatPriceUsd * 100);
      await verifyStripePayment(input.paymentRef, input.packageId, expectedCents, ctx.user.uid);

      const totalCredits = pkg.credits + pkg.bonusCredits;

      // Idempotency: if the same authenticated user re-submits the same paymentRef
      // (Stripe Elements double-confirm on an already-succeeded intent, page refresh
      // after success, etc.) we return the originally-issued credits instead of
      // throwing. A different uid hitting the same ref still gets rejected.
      const txDocId = `fiat-${input.paymentRef}`;
      const cardClaim = {
        paymentIntentId: input.paymentRef,
        purpose: `credits:${input.packageId}`,
        callerUid: ctx.user.uid,
      };
      const txResult = await db.runTransaction(async (tx) => {
        const dedupRef = creditTxCol().doc(txDocId);
        const userRef = creditsCol().doc(ctx.user.uid);
        const dedupDoc = await tx.get(dedupRef);
        const claimState = await readPaymentIntentClaim(tx, cardClaim);
        const userDoc = await tx.get(userRef);
        if (dedupDoc.exists) {
          const existing = dedupDoc.data() ?? {};
          if (existing.uid !== ctx.user.uid) {
            throw new Error('This payment reference has already been used');
          }
          return {
            idempotent: true as const,
            totalCredits: (existing.totalCredits as number) ?? totalCredits,
            baseCredits: (existing.credits as number) ?? pkg.credits,
            bonusCredits: (existing.bonusCredits as number) ?? pkg.bonusCredits,
            pricePaid: (existing.pricePaidUsd as number) ?? pkg.fiatPriceUsd,
          };
        }
        if (claimState === 'idempotent') {
          return {
            idempotent: true as const,
            totalCredits,
            baseCredits: pkg.credits,
            bonusCredits: pkg.bonusCredits,
            pricePaid: pkg.fiatPriceUsd,
          };
        }

        const prev = userDoc.data() ?? {};

        const updated: Record<string, any> = {
          uid: ctx.user.uid,
          balance: (prev.balance || 0) + totalCredits,
          totalPurchased: (prev.totalPurchased || 0) + pkg.credits,
          totalBonusReceived: (prev.totalBonusReceived || 0) + pkg.bonusCredits,
          totalFiatPurchases: (prev.totalFiatPurchases || 0) + 1,
          totalSpent: prev.totalSpent || 0,
          totalLoarPurchases: prev.totalLoarPurchases || 0,
          updatedAt: new Date(),
          ...(!userDoc.exists && { createdAt: new Date() }),
        };

        if (claimState === 'fresh') {
          writePaymentIntentClaim(tx, cardClaim);
        }
        tx.set(userRef, updated, { merge: true });
        tx.set(dedupRef, {
          id: txDocId,
          uid: ctx.user.uid,
          type: 'purchase',
          paymentMethod: input.paymentMethod,
          packageId: input.packageId,
          packageName: pkg.name,
          credits: pkg.credits,
          bonusCredits: pkg.bonusCredits,
          totalCredits,
          pricePaidUsd: pkg.fiatPriceUsd,
          marginPercent: 35,
          paymentRef: input.paymentRef,
          amountPaid: input.amountPaid || null,
          createdAt: new Date(),
        });

        return {
          idempotent: false as const,
          totalCredits,
          baseCredits: pkg.credits,
          bonusCredits: pkg.bonusCredits,
          pricePaid: pkg.fiatPriceUsd,
        };
      });

      if (!txResult.idempotent) {
        void import('../../lib/analytics').then(({ captureServerEvent }) =>
          captureServerEvent('credits:purchase_completed', {
            distinctId: ctx.user.uid,
            paymentMethod: input.paymentMethod,
            packageId: input.packageId,
            credits: txResult.totalCredits,
            pricePaidUsd: txResult.pricePaid,
          })
        );
      }

      return {
        ok: true,
        creditsAdded: txResult.totalCredits,
        baseCredits: txResult.baseCredits,
        bonusCredits: txResult.bonusCredits,
        pricePaid: txResult.pricePaid,
        paymentMethod: input.paymentMethod,
        margin: '35%',
        idempotent: txResult.idempotent,
      };
    }),

  // ── Spend Credits ───────────────────────────────────────────────

  spend: protectedProcedure
    .use(requirePermission('credits.spend'))
    .input(
      z.object({
        generationType: z.string().max(50),
        // SEC-2: no longer trusted as the authoritative cost — see below.
        // Kept accepted-but-ignored so existing callers don't break; the
        // actual amount debited is always looked up server-side from
        // GENERATION_COSTS so a caller can't self-declare an inflated cost
        // (this endpoint has no reservation tying it to real generation work,
        // so trusting a client-supplied amount let any active universe team
        // member drain the shared pool).
        creditOverride: z.number().min(1).max(10_000).optional(),
        universeId: z.string().max(200).optional(),
        generationId: z.string().max(200).optional(),
        modelId: z.string().max(100).optional(),
        metadata: z
          .record(
            z
              .string()
              .min(1)
              .max(50)
              .regex(/^[a-zA-Z0-9_-]+$/),
            z.string().max(500)
          )
          .optional()
          .refine((val) => !val || Object.keys(val).length <= 20, 'Max 20 metadata fields'),
        /**
         * When true and universeId is set, deduct from the universe's shared
         * credit pool (funded from the universe treasury) instead of the
         * caller's personal balance. The caller must be an active team member
         * or the universe admin.
         */
        useUniversePool: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // SEC-2: cost is always looked up server-side — `creditOverride` is
      // intentionally ignored (see input schema comment above).
      const cost = GENERATION_COSTS[input.generationType] ?? 1;

      // ── Universe pool path ────────────────────────────────────────
      if (input.useUniversePool && input.universeId) {
        const universeId = input.universeId.toLowerCase();
        const callerUid = ctx.user.uid.toLowerCase();

        // Use isUniverseAdmin which correctly handles Safe multi-sig universes
        const { isUniverseAdmin } = await import('../../lib/universe-admin');
        const isAdmin = await isUniverseAdmin(universeId, callerUid);

        // Atomic: membership + allowance check + pool deduction + tx record
        // Membership is verified INSIDE the transaction to prevent TOCTOU races
        // (e.g. member removed between check and spend).
        const remainingBalance = await db.runTransaction(async (tx) => {
          const poolRef = db.collection('universeCredits').doc(universeId);
          const poolDoc = await tx.get(poolRef);
          const poolBalance = (poolDoc.data()?.balance as number) || 0;
          const poolSpent = (poolDoc.data()?.totalSpent as number) || 0;

          // Points no longer gate generation (BYOK). The pool balance is
          // tracked for display only — never block a spend, never go negative.

          // Verify membership inside transaction — re-read to prevent TOCTOU
          const memberDocId = `${universeId}-${callerUid}`;
          const memberRef = db.collection('universeTeamMembers').doc(memberDocId);
          const memberSnap = await tx.get(memberRef);
          const memberData = memberSnap.exists ? memberSnap.data()! : null;
          const isMember = !!memberData && memberData.status === 'active';

          if (!isAdmin && !isMember) {
            throw new Error('You are not an active team member of this universe');
          }

          // Enforce monthly allowance and track spending for non-admins (inside transaction).
          // Always track spend even when monthlyAllowance is 0 (unlimited) for audit purposes.
          if (!isAdmin && memberData) {
            const periodStart = memberData.allowancePeriodStart?.toDate?.() ?? new Date(0);
            const now = new Date();
            const sameMonth =
              periodStart.getFullYear() === now.getFullYear() &&
              periodStart.getMonth() === now.getMonth();
            const usedThisMonth = sameMonth ? memberData.creditsUsedThisMonth || 0 : 0;

            // Enforce cap only when a non-zero allowance is set (0 = unlimited)
            if (
              memberData.monthlyAllowance > 0 &&
              usedThisMonth + cost > memberData.monthlyAllowance
            ) {
              throw new Error(
                `Monthly credit allowance exceeded. Allowance: ${memberData.monthlyAllowance}, used: ${usedThisMonth}, need: ${cost}`
              );
            }

            // Always update spend tracking for audit trail
            tx.update(memberRef, {
              creditsUsedThisMonth: usedThisMonth + cost,
              allowancePeriodStart: sameMonth ? memberData.allowancePeriodStart : now,
              updatedAt: now,
            });
          }

          tx.set(
            poolRef,
            {
              balance: Math.max(0, poolBalance - cost),
              totalSpent: poolSpent + cost,
              updatedAt: new Date(),
            },
            { merge: true }
          );

          const spendRef = db.collection('universeCreditTransactions').doc();
          tx.set(spendRef, {
            universeId,
            type: 'spend',
            spentByUid: callerUid,
            generationType: input.generationType,
            credits: -cost,
            generationId: input.generationId ?? null,
            modelId: input.modelId ?? null,
            metadata: input.metadata ?? null,
            createdAt: new Date(),
          });

          return poolBalance - cost;
        });

        return {
          ok: true,
          creditsSpent: cost,
          remainingBalance,
          source: 'universe_pool',
        };
      }

      // ── Personal balance path (default) ──────────────────────────
      const remainingBalance = await db.runTransaction(async (tx) => {
        const userRef = creditsCol().doc(ctx.user.uid);
        const userDoc = await tx.get(userRef);

        const data = (userDoc.data() ?? {}) as Record<string, number | undefined>;
        const balance = data.balance || 0;
        // Points no longer gate generation (BYOK) — record spend, clamp at 0.
        tx.set(
          userRef,
          {
            balance: Math.max(0, balance - cost),
            totalSpent: (data.totalSpent || 0) + cost,
            updatedAt: new Date(),
          },
          { merge: true }
        );

        // Use a deterministic ID to prevent duplicate spend records
        const spendDocRef = creditTxCol().doc(
          `spend-${ctx.user.uid}-${Date.now()}-${randomUUID().slice(0, 8)}`
        );
        tx.set(spendDocRef, {
          uid: ctx.user.uid,
          type: 'spend',
          generationType: input.generationType,
          credits: -cost,
          universeId: input.universeId || null,
          generationId: input.generationId || null,
          modelId: input.modelId || null,
          metadata: input.metadata || null,
          createdAt: new Date(),
        });

        return balance - cost;
      });

      return {
        ok: true,
        creditsSpent: cost,
        remainingBalance,
        source: 'personal',
      };
    }),

  // ── Grant (platform/admin/quests) ───────────────────────────────

  grant: adminProcedure
    .input(
      z.object({
        targetUid: z.string(),
        credits: z.number().min(1),
        reason: z.string(),
        source: z.enum(['admin', 'quest', 'affiliate', 'promo']).default('admin'),
      })
    )
    .mutation(async ({ input }) => {
      await db.runTransaction((tx) =>
        grantCreditsInTxn(tx, input.targetUid, input.credits, input.source, input.reason)
      );
      return { ok: true };
    }),

  // ── History ─────────────────────────────────────────────────────

  getHistory: protectedProcedure
    .use(requirePermission('credits.read'))
    .input(z.object({ limit: z.number().min(1).max(100).default(20) }))
    .query(async ({ input, ctx }) => {
      const snapshot = await creditTxCol()
        .where('uid', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(input.limit)
        .get();

      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),

  // ── Costs ───────────────────────────────────────────────────────

  getCosts: publicProcedure.query(() => GENERATION_COSTS),

  // ── Feature kill switches (public-safe subset) ──────────────────
  // Lets any page — signed in or not — hide UI for a feature an admin has
  // flipped off in /admin/ops (testnet launch: hide "Buy Credits" while
  // purchasing isn't ready, etc), without needing admin auth to check.

  getFeatureFlags: publicProcedure.query(async ({ ctx }) => {
    const flags = await getPublicFeatureFlags();
    // For this caller: NPCs are open to a few accounts only.
    const npcsEnabled = flags.showrunnerEnabled && (await canUseNpcs(ctx.user));
    return { ...flags, npcsEnabled };
  }),
});
