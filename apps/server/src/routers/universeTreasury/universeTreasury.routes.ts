/**
 * Universe Treasury Router — community-funded credit pool per universe
 *
 * Flow:
 *   1. The universe admin calls `fundPool` after paying by card to add
 *      shared credits (uses the same packages as personal credit purchase).
 *   2. Active team members call `credits.spend` with `useUniversePool: true`
 *      to draw from the pool instead of their personal balance.
 *   3. The admin can view the pool balance and full transaction log.
 *
 * Firestore collections:
 *   universeCredits/{universeId}          — shared credit balance
 *   universeCreditTransactions/{autoId}   — full audit trail
 */
import { TRPCError } from '@trpc/server';
import {
  protectedProcedure,
  publicProcedure,
  requirePermission,
  sessionProcedure,
  router,
} from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { DEFAULT_PACKAGES, GENERATION_COSTS } from '../credits/credits.routes';
import { verifyStripePayment } from '../credits/stripe.routes';
import { readPaymentIntentClaim, writePaymentIntentClaim } from '../../lib/stripe-payment-claim';
import { getMembership } from '../universeTeam/universeTeam.routes';
import { isUniverseAdmin } from '../../lib/universe-admin';
import { readableUniverse } from '../../lib/universe-access';

const universeCreditCol = () => {
  if (!db)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase is not configured' });
  return db.collection('universeCredits');
};
const universeCreditTxCol = () => {
  if (!db)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase is not configured' });
  return db.collection('universeCreditTransactions');
};

/** Read or initialise the universe credit pool document */
async function getPoolData(universeId: string) {
  const doc = await universeCreditCol().doc(universeId.toLowerCase()).get();
  if (!doc.exists) {
    return { balance: 0, totalPurchased: 0, totalSpent: 0 };
  }
  const d = doc.data()!;
  return {
    balance: (d.balance as number) || 0,
    totalPurchased: (d.totalPurchased as number) || 0,
    totalSpent: (d.totalSpent as number) || 0,
  };
}

// ── Router ────────────────────────────────────────────────────────────────

export const universeTreasuryRouter = router({
  // ── Pool balance (public) ─────────────────────────────────────────

  getPoolBalance: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .use(readableUniverse('universeId'))
    .query(async ({ input }) => {
      return getPoolData(input.universeId);
    }),

  // ── Pool packages ──────────────

  getPoolPackages: publicProcedure.query(async () => {
    return DEFAULT_PACKAGES;
  }),

  // ── Fund pool from treasury (admin only) ──────────────────────────
  //
  // The admin submits the Stripe payment intent. The server records the credits in the
  // universe's shared pool — not in any individual user balance.

  fundPool: sessionProcedure
    .input(
      z.object({
        universeId: z.string(),
        packageId: z.string(),
        paymentMethod: z.literal('card'),
        /** Stripe payment intent ID */
        paymentRef: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!(await isUniverseAdmin(input.universeId, ctx.user.uid))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can fund the universe credit pool',
        });
      }

      const pkg = DEFAULT_PACKAGES.find((p) => p.id === input.packageId);
      if (!pkg || !pkg.active)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Package not found or inactive' });

      // Verify the Stripe PaymentIntent before issuing any credits. Dedup is
      // enforced atomically inside the transaction below.
      const expectedCents = Math.round(pkg.fiatPriceUsd * 100);
      await verifyStripePayment(input.paymentRef, input.packageId, expectedCents, ctx.user.uid);

      const totalCredits = pkg.credits + pkg.bonusCredits;

      const universeId = input.universeId.toLowerCase();

      // Atomic: dedup + pool credit + tx record
      const paymentRef = input.paymentRef;
      const txDocId = `fund-${universeId}-${paymentRef}`;
      const cardClaim = {
        paymentIntentId: input.paymentRef,
        purpose: `treasury:fund:${universeId}`,
        callerUid: ctx.user.uid,
        replay: 'reject' as const,
      };
      const newBalance = await db.runTransaction(async (tx) => {
        const dedupRef = universeCreditTxCol().doc(txDocId);
        const poolRef = universeCreditCol().doc(universeId);
        const dedupDoc = await tx.get(dedupRef);
        await readPaymentIntentClaim(tx, cardClaim);
        const poolDoc = await tx.get(poolRef);
        if (dedupDoc.exists) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'This payment reference has already been used to fund a universe pool',
          });
        }

        const poolBalance = (poolDoc.data()?.balance as number) || 0;
        const poolPurchased = (poolDoc.data()?.totalPurchased as number) || 0;

        writePaymentIntentClaim(tx, cardClaim);

        tx.set(
          poolRef,
          {
            universeId,
            balance: poolBalance + totalCredits,
            totalPurchased: poolPurchased + totalCredits,
            lastFundedAt: new Date(),
            updatedAt: new Date(),
          },
          { merge: true }
        );

        tx.set(dedupRef, {
          id: txDocId,
          universeId,
          type: 'fund',
          fundedByUid: ctx.user.uid.toLowerCase(),
          packageId: input.packageId,
          packageName: pkg.name,
          paymentMethod: input.paymentMethod,
          paymentRef,
          credits: totalCredits,
          pricePaidUsd: pkg.fiatPriceUsd,
          marginPercent: 35,
          createdAt: new Date(),
        });

        return poolBalance + totalCredits;
      });

      return {
        ok: true,
        creditsAdded: totalCredits,
        newBalance,
      };
    }),

  // ── Spend from universe pool (team members only) ──────────────────
  //
  // Called server-side by credits.spend when useUniversePool=true.
  // Exposed here so it can also be called directly by generation routes.

  spendFromPool: sessionProcedure
    .input(
      z.object({
        universeId: z.string().max(200),
        generationType: z.string().max(50),
        // SEC-2: no longer trusted as the authoritative cost — accepted for
        // backward compatibility but ignored. The amount actually debited is
        // always looked up server-side from GENERATION_COSTS, since this
        // endpoint has no reservation tying it to real generation work and a
        // trusted client value let any active team member drain the pool.
        cost: z.number().min(1).max(100_000),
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
      })
    )
    .mutation(async ({ input, ctx }) => {
      const universeId = input.universeId.toLowerCase();
      const callerUid = ctx.user.uid.toLowerCase();
      // SEC-2: cost is always looked up server-side — `cost` is
      // intentionally ignored (see input schema comment above).
      const cost = GENERATION_COSTS[input.generationType] ?? 1;

      // Verify membership
      const membership = (await getMembership(universeId, callerUid)) as any;
      const isAdmin = await isUniverseAdmin(universeId, callerUid);
      if (!isAdmin && (!membership || membership.status !== 'active')) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'You are not an active team member of this universe',
        });
      }

      // Atomic: allowance check + pool deduction + tx record
      const remainingPoolBalance = await db.runTransaction(async (tx) => {
        const poolRef = universeCreditCol().doc(universeId);
        const poolDoc = await tx.get(poolRef);
        const poolBalance = (poolDoc.data()?.balance as number) || 0;
        const poolSpent = (poolDoc.data()?.totalSpent as number) || 0;

        if (poolBalance < cost) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Universe credit pool is too low. Need ${cost}, available ${poolBalance}. Ask the universe admin to top up the pool.`,
          });
        }

        // Enforce monthly allowance and track spending for non-admins (inside transaction).
        // Always track spend even when monthlyAllowance is 0 (unlimited) for audit purposes.
        if (!isAdmin) {
          const memberDocId = `${universeId}-${callerUid}`;
          const memberRef = db.collection('universeTeamMembers').doc(memberDocId);
          const memberSnap = await tx.get(memberRef);
          const memberData = memberSnap.data()!;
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
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: `Monthly credit allowance exceeded. Allowance: ${memberData.monthlyAllowance}, used: ${usedThisMonth}, requested: ${cost}`,
            });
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
            balance: poolBalance - cost,
            totalSpent: poolSpent + cost,
            updatedAt: new Date(),
          },
          { merge: true }
        );

        const spendRef = universeCreditTxCol().doc();
        tx.set(spendRef, {
          id: randomUUID(),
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
        remainingPoolBalance,
      };
    }),

  // ── Allocate credits from pool directly to a member's personal balance ──
  //
  // Alternative to pool-spending: admin can "pay out" credits to individual
  // team member accounts so they show up in the member's personal credit balance.

  allocateToMember: sessionProcedure
    .input(
      z.object({
        universeId: z.string(),
        memberUid: z.string(),
        credits: z.number().min(1),
        reason: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const universeId = input.universeId.toLowerCase();
      if (!(await isUniverseAdmin(universeId, ctx.user.uid))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can allocate credits to members',
        });
      }

      const memberUid = input.memberUid.toLowerCase();

      // Atomic: pool deduction + member credit + audit records
      const newPoolBalance = await db.runTransaction(async (tx) => {
        const poolRef = universeCreditCol().doc(universeId);
        const poolDoc = await tx.get(poolRef);
        const poolBalance = (poolDoc.data()?.balance as number) || 0;
        const poolSpent = (poolDoc.data()?.totalSpent as number) || 0;

        if (poolBalance < input.credits) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Universe credit pool has insufficient balance. Available: ${poolBalance}, requested: ${input.credits}`,
          });
        }

        const memberRef = db.collection('userCredits').doc(memberUid);
        const memberDoc = await tx.get(memberRef);
        const prev = memberDoc.data() ?? {};

        // Deduct from pool
        tx.set(
          poolRef,
          {
            balance: poolBalance - input.credits,
            totalSpent: poolSpent + input.credits,
            updatedAt: new Date(),
          },
          { merge: true }
        );

        // Credit the member's personal balance
        tx.set(
          memberRef,
          {
            uid: memberUid,
            balance: (prev.balance || 0) + input.credits,
            totalBonusReceived: (prev.totalBonusReceived || 0) + input.credits,
            totalPurchased: prev.totalPurchased || 0,
            totalSpent: prev.totalSpent || 0,
            totalLoarPurchases: prev.totalLoarPurchases || 0,
            totalFiatPurchases: prev.totalFiatPurchases || 0,
            updatedAt: new Date(),
            ...(!memberDoc.exists && { createdAt: new Date() }),
          },
          { merge: true }
        );

        // Audit log on the universe side
        const auditRef = universeCreditTxCol().doc();
        tx.set(auditRef, {
          id: randomUUID(),
          universeId,
          type: 'allocate',
          allocatedByUid: ctx.user.uid.toLowerCase(),
          allocatedToUid: memberUid,
          credits: -input.credits,
          reason: input.reason ?? null,
          createdAt: new Date(),
        });

        // Personal credit transaction for the member
        const personalTxRef = db.collection('creditTransactions').doc();
        tx.set(personalTxRef, {
          uid: memberUid,
          type: 'grant',
          source: 'universe_treasury',
          credits: input.credits,
          reason: input.reason ?? `Universe treasury allocation from ${universeId}`,
          universeId,
          allocatedByUid: ctx.user.uid.toLowerCase(),
          createdAt: new Date(),
        });

        return poolBalance - input.credits;
      });

      return {
        ok: true,
        creditsAllocated: input.credits,
        newPoolBalance,
      };
    }),

  // ── Transaction history for the universe pool ────────────────────

  getPoolHistory: protectedProcedure
    .use(requirePermission('universes.read'))
    .input(
      z.object({
        universeId: z.string(),
        limit: z.number().min(1).max(100).default(50),
      })
    )
    .query(async ({ input, ctx }) => {
      const universeId = input.universeId.toLowerCase();

      // Must be admin or active team member
      const callerUid = ctx.user.uid.toLowerCase();
      const callerIsAdmin = await isUniverseAdmin(universeId, callerUid);
      const membership = (await getMembership(universeId, callerUid)) as any;

      if (!callerIsAdmin && (!membership || membership.status !== 'active')) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only universe admins and team members can view pool history',
        });
      }

      const snapshot = await universeCreditTxCol()
        .where('universeId', '==', universeId)
        .orderBy('createdAt', 'desc')
        .limit(input.limit)
        .get();

      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),
});
