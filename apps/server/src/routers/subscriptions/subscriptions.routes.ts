/**
 * Subscriptions Router — Universe subscription management
 * Subscribe, manage tiers, check access, handle renewals
 */
import { protectedProcedure, publicProcedure, router, sessionProcedure } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { resolveActingUid, recordAgentCommission } from '../../services/agentAuth';
import { claimTxHash, getSuccessfulTx } from '../../services/tx-verify';
import { assertSubscriptionPayment, tierPriceToWei } from '../../lib/subscription-payment';
import { resolvePaymentChainId } from '../../lib/payment-chains';
import { z } from 'zod';

const subscriptionsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('subscriptions');
};
const subTiersCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('subscriptionTiers');
};
const subRevenueCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('subscriptionRevenue');
};

const tierEnum = z.enum(['FREE', 'BASIC', 'PREMIUM', 'VIP']);

export const subscriptionsRouter = router({
  // ---- Tier Config ----

  configureTier: sessionProcedure
    .input(
      z.object({
        universeId: z.string(),
        tier: tierEnum,
        pricePerMonth: z.string(), // wei
        earlyAccess: z.boolean().default(false),
        votingBoost: z.boolean().default(false),
        premiumContent: z.boolean().default(false),
        behindTheScenes: z.boolean().default(false),
        creditBonus: z.number().default(0),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { onBehalfOfUid, ...tierInput } = input;
      const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'subscriptions');

      // Verify caller is universe admin
      const universeDoc = await db
        .collection('cinematicUniverses')
        .doc(tierInput.universeId.toLowerCase())
        .get();
      if (!universeDoc.exists) throw new Error('Universe not found');
      const universeData = universeDoc.data()!;
      if (universeData.creator?.toLowerCase() !== actingUid.toLowerCase()) {
        throw new Error('Only the universe admin can configure subscription tiers');
      }

      const tierId = `${tierInput.universeId}-${tierInput.tier}`;
      const tierData = {
        ...tierInput,
        creatorUid: actingUid,
        active: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      await subTiersCol().doc(tierId).set(tierData, { merge: true });
      return { id: tierId, ...tierData };
    }),

  getTiers: publicProcedure.input(z.object({ universeId: z.string() })).query(async ({ input }) => {
    const snapshot = await subTiersCol()
      .where('universeId', '==', input.universeId)
      .where('active', '==', true)
      .get();

    return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }),

  // ---- Subscribe ----

  subscribe: sessionProcedure
    .input(
      z.object({
        universeId: z.string(),
        tier: tierEnum,
        months: z.number().min(1).max(12),
        txHash: z.string(),
        amount: z.string(), // ignored for paid tiers; the receipt value is used
        chainId: z.number().int().positive().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { actingUid, agentContract } = await resolveActingUid(
        ctx.user.uid,
        input.onBehalfOfUid,
        'subscriptions'
      );

      const tierId = `${input.universeId}-${input.tier}`;
      const tierDoc = await subTiersCol().doc(tierId).get();
      const pricePerMonthWei = tierPriceToWei(
        tierDoc.exists ? String(tierDoc.data()?.pricePerMonth ?? '0') : '0'
      );
      if (input.tier !== 'FREE' && !tierDoc.exists) {
        throw new Error('Subscription tier is not configured');
      }
      const chainId = input.tier === 'FREE' ? undefined : resolvePaymentChainId(input.chainId);

      let receiptStatus: string | null = null;
      let txTo: string | null = null;
      let txFrom: string | null = null;
      let txValueWei: bigint | null = null;
      if (input.tier !== 'FREE') {
        const verified = await getSuccessfulTx(input.txHash, chainId);
        receiptStatus = verified.receipt?.status ?? null;
        txTo = verified.tx?.to ?? null;
        txFrom = verified.tx?.from ?? null;
        txValueWei = verified.tx?.value ?? 0n;
      }

      const { grossWei } = assertSubscriptionPayment({
        tier: input.tier,
        months: input.months,
        pricePerMonthWei,
        txHash: input.txHash,
        amount: input.amount,
        receiptStatus,
        txTo,
        txFrom,
        txValueWei,
        treasury: process.env.TREASURY_ADDRESS,
        payer: ctx.user.address,
      });
      const gross = grossWei.toString();

      if (input.tier !== 'FREE') {
        await claimTxHash({
          txHash: input.txHash,
          purpose: `subscription:${input.universeId}:${input.tier}`,
          callerUid: actingUid,
          chainId,
          replay: 'reject',
        });
      }

      const subId = `${actingUid}-${input.universeId}`;
      const subRef = subscriptionsCol().doc(subId);
      const existing = await subRef.get();

      let startTime = new Date();
      if (existing.exists) {
        const data = existing.data()!;
        const currentExpiry = data.expiresAt?.toDate?.() || new Date(0);
        if (currentExpiry > new Date()) {
          startTime = currentExpiry; // extend from current expiry
        }
      }

      const expiresAt = new Date(startTime.getTime() + input.months * 30 * 24 * 60 * 60 * 1000);

      const subData = {
        uid: actingUid,
        universeId: input.universeId,
        tier: input.tier,
        startedAt: existing.exists ? existing.data()?.startedAt : new Date(),
        expiresAt,
        autoRenew: true,
        txHash: input.txHash,
        amount: gross,
        updatedAt: new Date(),
      };

      await subRef.set(subData, { merge: true });

      // Track revenue
      await subRevenueCol().add({
        universeId: input.universeId,
        subscriberUid: actingUid,
        tier: input.tier,
        amount: gross,
        months: input.months,
        txHash: input.txHash,
        createdAt: new Date(),
      });

      // Pay the talent agent their commission slice (if the subscribe was
      // initiated by an agent acting for the subscriber).
      if (agentContract && grossWei > 0n) {
        recordAgentCommission({
          agentContractId: agentContract.id,
          agentUid: ctx.user.uid,
          creatorUid: actingUid,
          sourceType: 'subscription',
          sourceId: subId,
          grossAmountWei: gross,
          commissionBps: agentContract.commissionBps,
          txHash: input.txHash,
        }).catch(() => {});
      }

      return { id: subId, ...subData };
    }),

  // ---- Cancel ----

  cancel: sessionProcedure
    .input(
      z.object({
        universeId: z.string(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { actingUid } = await resolveActingUid(
        ctx.user.uid,
        input.onBehalfOfUid,
        'subscriptions'
      );

      const subId = `${actingUid}-${input.universeId}`;
      const ref = subscriptionsCol().doc(subId);
      const doc = await ref.get();
      if (!doc.exists) throw new Error('No subscription found');

      await ref.update({ autoRenew: false, updatedAt: new Date() });
      return { ok: true };
    }),

  // ---- Check Access ----

  hasAccess: publicProcedure
    .input(
      z.object({
        uid: z.string(),
        universeId: z.string(),
        minTier: tierEnum.default('BASIC'),
      })
    )
    .query(async ({ input }) => {
      const subId = `${input.uid}-${input.universeId}`;
      const doc = await subscriptionsCol().doc(subId).get();

      if (!doc.exists) return { hasAccess: false, tier: null, expiresAt: null };

      const data = doc.data()!;
      const expiresAt = data.expiresAt?.toDate?.() || new Date(0);
      const tierRanks: Record<string, number> = { FREE: 0, BASIC: 1, PREMIUM: 2, VIP: 3 };
      const active = expiresAt > new Date();
      const tierSufficient = tierRanks[data.tier] >= tierRanks[input.minTier];

      return {
        hasAccess: active && tierSufficient,
        tier: data.tier,
        expiresAt: expiresAt.toISOString(),
        autoRenew: data.autoRenew,
      };
    }),

  // ---- My Subscriptions ----

  mySubscriptions: protectedProcedure.query(async ({ ctx }) => {
    const snapshot = await subscriptionsCol().where('uid', '==', ctx.user.uid).get();

    return snapshot.docs.map((doc) => {
      const data = doc.data() as {
        uid: string;
        universeId: string;
        tier: string;
        price?: number;
        autoRenew: boolean;
        expiresAt?: { toDate?: () => Date };
        startedAt?: { toDate?: () => Date };
      };
      return {
        id: doc.id,
        ...data,
        active: (data.expiresAt?.toDate?.() ?? new Date(0)) > new Date(),
        expiresAt: data.expiresAt?.toDate?.()?.toISOString?.() || null,
        startedAt: data.startedAt?.toDate?.()?.toISOString?.() || null,
      };
    });
  }),

  // ---- Universe Stats ----

  getUniverseStats: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input }) => {
      const [tiers, subs] = await Promise.all([
        subTiersCol().where('universeId', '==', input.universeId).where('active', '==', true).get(),
        subscriptionsCol().where('universeId', '==', input.universeId).get(),
      ]);

      const now = new Date();
      const activeSubs = subs.docs.filter((d) => d.data().expiresAt?.toDate?.() > now);
      const tierCounts: Record<string, number> = {};
      activeSubs.forEach((d) => {
        const tier = d.data().tier;
        tierCounts[tier] = (tierCounts[tier] || 0) + 1;
      });

      return {
        totalSubscribers: activeSubs.length,
        tierCounts,
        availableTiers: tiers.docs.map((d) => ({ id: d.id, ...d.data() })),
      };
    }),
});
