/**
 * Story Bounties Router
 *
 * Manages bounty lifecycle off-chain (Firestore) with on-chain $LOAR settlement.
 * Creators post bounties → community submits → creator awards → $LOAR released.
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, protectedProcedure, publicProcedure } from '../../lib/trpc';
import { db, firebaseAvailable } from '../../lib/firebase';
import { canReadUniverse } from '../../lib/universe-access';
import { canPublishCanon } from '../../lib/safe-admin';
import { isUniverseExcluded, normalizeUniverseId } from '../../lib/universe-id';
import { getExcludedUniverseIds } from '../universes/universes.handlers';
import { resolveActingUid, recordAgentCommission } from '../../services/agentAuth';
import {
  MAX_BOUNTY_REWARD_LOAR,
  escrowUniverseIds,
  verifyBountyEscrow,
  verifyBountySettlement,
} from '../../services/bounty-settlement';

/** Firestore gRPC ALREADY_EXISTS — a deterministic side-effect doc was written earlier. */
const ALREADY_EXISTS = 6;
async function createOnce(ref: FirebaseFirestore.DocumentReference, data: object): Promise<void> {
  try {
    await ref.create(data);
  } catch (err) {
    if ((err as { code?: number })?.code === ALREADY_EXISTS) return;
    throw err;
  }
}

const getBountiesCol = () => (firebaseAvailable ? db.collection('bounties') : null);
const getBountySubmissionsCol = () =>
  firebaseAvailable ? db.collection('bountySubmissions') : null;

/**
 * Map a bounty `contentType` to the marketplace `submissionTypeEnum`.
 * Marketplace canon submissions accept only CHARACTER/PLOT_ARC/LOCATION/LORE_RULE —
 * bounty types are broader (video/art/music/voiceover/etc), so we collapse them
 * onto the closest canon type. PLOT_ARC is the catch-all for narrative work.
 */
function bountyContentTypeToCanonType(
  contentType: string | undefined
): 'CHARACTER' | 'PLOT_ARC' | 'LOCATION' | 'LORE_RULE' {
  switch (contentType) {
    case 'character':
      return 'CHARACTER';
    case 'lore':
      return 'LORE_RULE';
    default:
      return 'PLOT_ARC';
  }
}

export const bountiesRouter = router({
  // ── List bounties (public) ─────────────────────────────────
  list: publicProcedure
    .input(
      z.object({
        universeId: z.string().optional(),
        status: z.enum(['open', 'claimed', 'cancelled', 'expired']).optional(),
        contentType: z.string().optional(),
        limit: z.number().min(1).max(100).default(20),
      })
    )
    .query(async ({ input, ctx }) => {
      const col = getBountiesCol();
      if (!col) return [];
      if (input.universeId && !(await canReadUniverse(input.universeId, ctx.user))) return [];

      // Keep at most one indexed equality (universeId or status) + createdAt in
      // Firestore; filter the remaining fields in memory over a capped window.
      // contentType has no composite index, and stacking status+universeId+
      // contentType would each need their own — avoid them (DB at index ceiling).
      const BOUNTIES_READ_CAP = 500;
      let query: FirebaseFirestore.Query = col;
      if (input.universeId) query = query.where('universeId', '==', input.universeId);
      else if (input.status) query = query.where('status', '==', input.status);
      query = query.orderBy('createdAt', 'desc').limit(BOUNTIES_READ_CAP);

      const snap = await query.get();
      let docs = snap.docs.map((d) => ({ id: d.id, ...d.data() })) as Record<string, unknown>[];

      // Filters not used to drive the indexed query are applied in memory.
      if (input.universeId && input.status) docs = docs.filter((d) => d.status === input.status);
      if (input.contentType) docs = docs.filter((d) => d.contentType === input.contentType);

      if (!input.universeId) {
        const excluded = await getExcludedUniverseIds({ viewerAddress: ctx.user?.address });
        docs = docs.filter(
          (d) => !d.universeId || !isUniverseExcluded(excluded, `${d.universeId}`)
        );
      }

      return docs.slice(0, input.limit);
    }),

  // ── Get single bounty ──────────────────────────────────────
  get: publicProcedure.input(z.object({ bountyId: z.string() })).query(async ({ input, ctx }) => {
    const col = getBountiesCol();
    if (!col) return null;
    const doc = await col.doc(input.bountyId).get();
    if (!doc.exists) return null;
    const universeId = doc.data()?.universeId;
    if (universeId && !(await canReadUniverse(universeId, ctx.user))) return null;
    return { id: doc.id, ...doc.data() };
  }),

  // ── Create bounty ──────────────────────────────────────────
  create: protectedProcedure
    .input(
      z.object({
        universeId: z.string().optional(), // null = platform-wide
        reward: z.number().min(10).max(MAX_BOUNTY_REWARD_LOAR), // $LOAR amount
        title: z.string().min(5).max(200),
        description: z.string().min(20).max(5000),
        contentType: z.enum([
          'video',
          'story',
          'character',
          'art',
          'music',
          'voiceover',
          'lore',
          'other',
        ]),
        deadlineDays: z.number().min(1).max(365),
        txHash: z.string().optional(), // on-chain tx hash for $LOAR lock
        chainId: z.number().int().positive().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const col = getBountiesCol();
      if (!col)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Bounties not available' });

      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'bounties');

      // A tx hash is only recorded once it proves the reward is escrowed in
      // StoryBounties by the caller's wallet. Unverified bounties stay
      // off-chain only and never trigger canon/licensing/commission writes.
      let escrow: Awaited<ReturnType<typeof verifyBountyEscrow>> | null = null;
      if (input.txHash) {
        if (!ctx.user.address)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'A wallet is required to escrow' });
        const universe = input.universeId
          ? await db
              .collection('cinematicUniverses')
              .doc(normalizeUniverseId(input.universeId))
              .get()
          : null;
        try {
          escrow = await verifyBountyEscrow({
            txHash: input.txHash,
            chainId: input.chainId,
            callerUid: ctx.user.uid,
            posterAddress: ctx.user.address,
            rewardLoar: input.reward,
            universeIds: escrowUniverseIds(input.universeId, universe?.data()?.onChainUniverseId),
          });
        } catch (err) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: err instanceof Error ? err.message : 'Escrow verification failed',
          });
        }
      }

      const now = new Date();
      const deadline = new Date(now.getTime() + input.deadlineDays * 86400 * 1000);

      const bounty = {
        poster: ctx.user.address,
        posterUid: actingUid,
        universeId: input.universeId || null,
        reward: input.reward,
        title: input.title,
        description: input.description,
        contentType: input.contentType,
        deadline: deadline.toISOString(),
        status: 'open',
        claimedBy: null,
        submissionCount: 0,
        txHash: escrow ? input.txHash!.toLowerCase() : null,
        escrowVerified: !!escrow,
        onChainBountyId: escrow?.onChainBountyId ?? null,
        onChainRewardWei: escrow?.rewardWei ?? null,
        chainId: escrow?.chainId ?? null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };

      const ref = await col.add(bounty);
      return { id: ref.id, ...bounty };
    }),

  // ── Submit to bounty ───────────────────────────────────────
  submit: protectedProcedure
    .input(
      z.object({
        bountyId: z.string(),
        contentUrl: z.string().url(), // IPFS/storage URL of submission
        contentHash: z.string().optional(),
        description: z.string().max(2000),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const bountiesCol = getBountiesCol();
      const subsCol = getBountySubmissionsCol();
      if (!bountiesCol || !subsCol)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Service not available' });

      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'bounties');

      const bountyDoc = await bountiesCol.doc(input.bountyId).get();
      if (!bountyDoc.exists)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Bounty not found' });
      const bounty = bountyDoc.data()!;
      if (bounty.status !== 'open')
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Bounty is not open' });
      if (new Date(bounty.deadline) < new Date())
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Bounty expired' });

      const now = new Date();
      const submission = {
        bountyId: input.bountyId,
        submitter: ctx.user.address,
        submitterUid: actingUid,
        contentUrl: input.contentUrl,
        contentHash: input.contentHash || null,
        description: input.description,
        status: 'pending', // pending | accepted | rejected
        createdAt: now.toISOString(),
      };

      const ref = await subsCol.add(submission);
      await bountiesCol.doc(input.bountyId).update({
        submissionCount: (bounty.submissionCount || 0) + 1,
        updatedAt: now.toISOString(),
      });

      return { id: ref.id, ...submission };
    }),

  // ── List submissions for a bounty ──────────────────────────
  submissions: publicProcedure
    .input(z.object({ bountyId: z.string() }))
    .query(async ({ input, ctx }) => {
      const col = getBountySubmissionsCol();
      const bounty = await getBountiesCol()?.doc(input.bountyId).get();
      if (!col || !bounty?.exists) return [];
      const universeId = bounty.data()?.universeId;
      if (universeId && !(await canReadUniverse(universeId, ctx.user))) return [];
      const snap = await col
        .where('bountyId', '==', input.bountyId)
        .orderBy('createdAt', 'desc')
        .get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  // ── Award bounty ───────────────────────────────────────────
  award: protectedProcedure
    .input(
      z.object({
        bountyId: z.string(),
        submissionId: z.string(),
        txHash: z.string().optional(), // on-chain awardBounty tx
        autoCanonize: z.boolean().default(true),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const bountiesCol = getBountiesCol();
      const subsCol = getBountySubmissionsCol();
      if (!bountiesCol || !subsCol)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Service not available' });

      const { actingUid, agentContract } = await resolveActingUid(
        ctx.user.uid,
        input.onBehalfOfUid,
        'bounties'
      );

      const bountyRef = bountiesCol.doc(input.bountyId);
      const subRef = subsCol.doc(input.submissionId);

      /** Every precondition, re-run inside the transaction against fresh reads. */
      const assertAwardable = (
        bountySnap: FirebaseFirestore.DocumentSnapshot,
        subSnap: FirebaseFirestore.DocumentSnapshot
      ) => {
        if (!bountySnap.exists)
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Bounty not found' });
        const bounty = bountySnap.data()!;
        if (bounty.posterUid !== actingUid)
          throw new TRPCError({ code: 'FORBIDDEN', message: 'Only poster can award' });
        if (bounty.status !== 'open')
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Bounty not open' });
        if (!subSnap.exists)
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Submission not found' });
        const submission = subSnap.data()!;
        // bounties.submissions is public, so submission ids are known to every
        // poster: bind the submission to THIS bounty and to a fresh state.
        if (submission.bountyId !== input.bountyId)
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Submission does not belong to this bounty',
          });
        if (submission.status !== 'pending')
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Submission is not pending' });
        return { bounty, submission };
      };

      // Cheap pre-check so an invalid request never burns the award tx hash.
      const pre = assertAwardable(await bountyRef.get(), await subRef.get());

      // Settlement: only escrow-verified bounties can produce value side
      // effects, and only once the payout to this submitter is proven on-chain.
      let settlement: Awaited<ReturnType<typeof verifyBountySettlement>> | null = null;
      if (pre.bounty.escrowVerified && pre.bounty.onChainBountyId != null) {
        if (!input.txHash)
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'This bounty is escrowed on-chain; submit the awardBounty transaction hash',
          });
        if (!pre.submission.submitter)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Submitter has no wallet address' });
        try {
          settlement = await verifyBountySettlement({
            txHash: input.txHash,
            chainId: pre.bounty.chainId ?? undefined,
            callerUid: ctx.user.uid,
            bountyId: input.bountyId,
            onChainBountyId: String(pre.bounty.onChainBountyId),
            winnerAddress: pre.submission.submitter,
          });
        } catch (err) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: err instanceof Error ? err.message : 'Settlement verification failed',
          });
        }
      }
      const awardTxHash = settlement ? input.txHash!.toLowerCase() : null;

      const now = new Date();
      const { bounty, submission } = await db.runTransaction(async (t) => {
        const [bSnap, sSnap] = await Promise.all([t.get(bountyRef), t.get(subRef)]);
        const fresh = assertAwardable(bSnap, sSnap);
        t.update(bountyRef, {
          status: 'claimed',
          claimedBy: fresh.submission.submitter,
          winningSubmissionId: input.submissionId,
          awardTxHash,
          settlementVerified: !!settlement,
          updatedAt: now.toISOString(),
        });
        t.update(subRef, { status: 'accepted', acceptedAt: now.toISOString() });
        return fresh;
      });

      if (!settlement) {
        // Off-chain-only award: winner recorded, no canon / licensing / revenue
        // / commission writes without a verified on-chain payout.
        return {
          success: true,
          settlementVerified: false,
          canonSubmissionId: null,
          contentRegistrationId: null,
          contentDealId: null,
        };
      }

      // Downstream writes use deterministic ids + create(), so a retry or a
      // concurrent duplicate can never write a second canon/deal/revenue row.
      const effectId = `bounty-${input.bountyId}`;
      const rewardWei = settlement.grossRewardWei;

      // Auto-canonize: owner-paid work skips the public vote and lands in canon
      // directly. Anyone can fund a bounty for any universe, so paying for one is
      // not enough: the poster must hold canon rights there. Other winners still
      // get paid and can go through the normal submission and vote.
      let canonSubmissionId: string | null = null;
      if (
        input.autoCanonize &&
        bounty.universeId &&
        (await canPublishCanon(bounty.universeId, bounty.posterUid))
      ) {
        try {
          const canonRef = db.collection('canonSubmissions').doc(effectId);
          await createOnce(canonRef, {
            universeId: bounty.universeId,
            universeToken: bounty.universeToken || null,
            submissionType: bountyContentTypeToCanonType(bounty.contentType),
            title: bounty.title,
            description: bounty.description,
            contentHash: submission.contentHash || null,
            metadataURI: submission.contentUrl,
            mediaUrl: submission.contentUrl,
            onChainSubmissionId: null,
            creatorUid: submission.submitterUid,
            creatorAddress: submission.submitter,
            status: 'ACCEPTED',
            votesFor: 0,
            votesAgainst: 0,
            voterCount: 0,
            votingDeadline: now,
            acceptedAt: now,
            originatedFrom: `bounty:${input.bountyId}`,
            createdAt: now,
            updatedAt: now,
          });
          canonSubmissionId = canonRef.id;
          await subRef.update({ canonSubmissionId });

          await createOnce(db.collection('contentAuditLog').doc(`${effectId}-canonized`), {
            action: 'bounty.awarded.canonized',
            bountyId: input.bountyId,
            submissionId: input.submissionId,
            canonSubmissionId,
            universeId: bounty.universeId,
            posterUid: bounty.posterUid,
            submitterUid: submission.submitterUid,
            actingUid,
            rewardLoarWei: rewardWei,
            txHash: awardTxHash,
            createdAt: now,
          }).catch((err) => console.error('Audit log write failed:', err));
        } catch (err) {
          // Don't fail the award just because canonization failed; log and continue.
          console.error('Auto-canonize on bounty award failed:', err);
        }
      }

      // B3: ContentLicensing record for the bounty-awarded work. The licensor
      // is the creator, the licensee is the bounty poster, royaltyBps=0 (paid
      // in $LOAR upfront). Amounts come from the verified BountyClaimed event.
      let contentRegistrationId: string | null = null;
      let contentDealId: string | null = null;
      if (submission.contentHash) {
        try {
          const regRef = db.collection('contentRegistrations').doc(effectId);
          await createOnce(regRef, {
            contentHash: submission.contentHash,
            contentId: null, // bounty submissions don't have a content doc id yet
            universeId: bounty.universeId,
            buyPrice: rewardWei,
            rentPricePerDay: '0',
            licenseFee: rewardWei,
            licenseRoyaltyBps: 0,
            title: bounty.title,
            description: bounty.description,
            mediaType: bounty.contentType || null,
            txHash: awardTxHash,
            creatorUid: submission.submitterUid,
            creatorAddress: submission.submitter || null,
            splitEntityHash: null,
            active: true,
            totalSales: 1,
            totalRevenue: rewardWei,
            originatedFrom: `bounty:${input.bountyId}`,
            createdAt: now,
            updatedAt: now,
          });
          contentRegistrationId = regRef.id;

          const dealRef = db.collection('contentDeals').doc(effectId);
          await createOnce(dealRef, {
            contentHash: submission.contentHash,
            registrationId: regRef.id,
            dealType: 'LICENSE' as const,
            pricePaid: rewardWei,
            durationDays: null,
            txHash: awardTxHash,
            buyerUid: bounty.posterUid,
            buyerAddress: bounty.poster || null,
            sellerUid: submission.submitterUid,
            universeId: bounty.universeId,
            startTime: now,
            endTime: null, // never expires — full bounty-paid license
            status: 'ACTIVE' as const,
            originatedFrom: `bounty:${input.bountyId}`,
            createdAt: now,
          });
          contentDealId = dealRef.id;

          await subRef.update({ contentRegistrationId, contentDealId });
        } catch (err) {
          console.error('[bounties.award] ContentLicensing record failed:', err);
        }
      }

      // Talent-agent commission, once per bounty: the marker doc is created
      // first so a retry can't append a second ledger entry.
      if (agentContract) {
        try {
          await db
            .collection('agentCommissionSources')
            .doc(effectId)
            .create({ agentContractId: agentContract.id, createdAt: now });
          recordAgentCommission({
            agentContractId: agentContract.id,
            agentUid: ctx.user.uid,
            creatorUid: actingUid,
            sourceType: 'collab',
            sourceId: `bounty:${input.bountyId}`,
            grossAmountWei: rewardWei,
            commissionBps: agentContract.commissionBps,
            txHash: awardTxHash ?? undefined,
          }).catch(() => {});
        } catch (err) {
          if ((err as { code?: number })?.code !== ALREADY_EXISTS)
            console.error('[bounties.award] commission marker failed:', err);
        }
      }

      return {
        success: true,
        settlementVerified: true,
        canonSubmissionId,
        contentRegistrationId,
        contentDealId,
      };
    }),

  // ── Cancel bounty ──────────────────────────────────────────
  cancel: protectedProcedure
    .input(
      z.object({
        bountyId: z.string(),
        txHash: z.string().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const col = getBountiesCol();
      if (!col)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Service not available' });

      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'bounties');

      const doc = await col.doc(input.bountyId).get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Bounty not found' });
      const bounty = doc.data()!;
      if (bounty.posterUid !== actingUid)
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Only poster can cancel' });
      if (bounty.status !== 'open')
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Bounty not open' });

      await col.doc(input.bountyId).update({
        status: 'cancelled',
        cancelTxHash: input.txHash || null,
        updatedAt: new Date().toISOString(),
      });

      return { success: true };
    }),

  // ── My bounties (poster) ───────────────────────────────────
  myBounties: protectedProcedure.query(async ({ ctx }) => {
    const col = getBountiesCol();
    if (!col) return [];
    const snap = await col
      .where('poster', '==', ctx.user.address)
      .orderBy('createdAt', 'desc')
      .get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }),

  // ── My submissions ─────────────────────────────────────────
  mySubmissions: protectedProcedure.query(async ({ ctx }) => {
    const col = getBountySubmissionsCol();
    if (!col) return [];
    const snap = await col
      .where('submitter', '==', ctx.user.address)
      .orderBy('createdAt', 'desc')
      .get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }),

  // ── Stats ──────────────────────────────────────────────────
  stats: publicProcedure.query(async () => {
    const col = getBountiesCol();
    if (!col) return { total: 0, open: 0, totalReward: 0 };

    const allSnap = await col.get();
    let open = 0;
    let totalReward = 0;
    allSnap.docs.forEach((d) => {
      const data = d.data();
      totalReward += data.reward || 0;
      if (data.status === 'open') open++;
    });

    return { total: allSnap.size, open, totalReward };
  }),
});
