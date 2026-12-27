/**
 * Ads Router — Programmatic product placement and sponsorship management
 */
import {
  adminProcedure,
  isAdminAddress,
  protectedProcedure,
  publicProcedure,
  router,
} from '../../lib/trpc';
import { TRPCError } from '@trpc/server';
import { db } from '../../lib/firebase';
import { isUniverseAdmin } from '../../lib/safe-admin';
import { assertUniverseReadable } from '../../lib/universe-access';
import { resolveActingUid } from '../../services/agentAuth';
import { assertContentHashOperable } from '../../lib/content-status';
import { verifyTxPayment } from '../../services/tx-verify';
import { flushImpressionsOnce } from '../../services/impressionBatcher';
import { z } from 'zod';

const adSlotsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('adSlots');
};
const sponsorshipsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('sponsorships');
};
const adBidsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('adBids');
};

const placementTypeEnum = z.enum(['BILLBOARD', 'PRODUCT', 'SPONSORED_CHARACTER', 'AUDIO_MENTION']);

export const adsRouter = router({
  // ---- Slot Management ----

  createSlot: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        placementType: placementTypeEnum,
        minBid: z.string(), // wei
        episodes: z.number().min(1),
        description: z.string(),
        constraints: z.string().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { onBehalfOfUid, ...slotInput } = input;
      const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'ads');

      // Verify caller owns or administers the universe
      const callerAddress = ctx.user.address || ctx.user.uid;
      const isAdmin = await isUniverseAdmin(slotInput.universeId, callerAddress);
      if (!isAdmin) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can create ad slots',
        });
      }

      const slot = {
        ...slotInput,
        creatorUid: actingUid,
        currentBid: '0',
        currentBidder: null as string | null,
        active: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const ref = await adSlotsCol().add(slot);
      return { id: ref.id, ...slot };
    }),

  // ---- Bidding ----

  placeBid: protectedProcedure
    .input(
      z.object({
        slotId: z.string(),
        amount: z.string(), // wei
        txHash: z.string(),
        brandName: z.string(),
        creativeUrl: z.string().optional(),
        chainId: z.number().int().positive().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');

      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'ads');

      const treasury = process.env.TREASURY_ADDRESS;
      if (!treasury) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'TREASURY_ADDRESS is not configured',
        });
      }
      if (!ctx.user.address) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Wallet address is required to place a paid bid',
        });
      }

      const slotPreview = await adSlotsCol().doc(input.slotId).get();
      if (!slotPreview.exists)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Slot not found' });
      const preview = slotPreview.data()!;
      if (!preview.active)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Slot is not active' });
      if (preview.creatorUid === actingUid) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot bid on your own slot' });
      }
      if (BigInt(input.amount) <= BigInt(preview.currentBid || '0')) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Bid too low' });
      }
      if (BigInt(input.amount) < BigInt(preview.minBid)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Below minimum bid' });
      }

      const verified = await verifyTxPayment(input.txHash, {
        expectedFrom: ctx.user.address,
        expectedTo: treasury,
        minValueWei: input.amount,
        chainId: input.chainId,
      });

      return db.runTransaction(async (tx) => {
        const slotRef = adSlotsCol().doc(input.slotId);
        const slotDoc = await tx.get(slotRef);
        if (!slotDoc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Slot not found' });
        const slot = slotDoc.data()!;
        if (!slot.active)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Slot is not active' });

        // Prevent creator from bidding on their own slot
        if (slot.creatorUid === actingUid) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Cannot bid on your own slot',
          });
        }

        if (BigInt(input.amount) <= BigInt(slot.currentBid || '0')) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Bid too low' });
        }
        if (BigInt(input.amount) < BigInt(slot.minBid)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Below minimum bid' });
        }

        const claimRef = db!.collection('usedTransactionHashes').doc(verified.claimDocId);
        const claimSnap = await tx.get(claimRef);
        if (claimSnap.exists) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'This payment transaction has already been used',
          });
        }
        tx.set(claimRef, {
          purpose: `ads:bid:${input.slotId}`,
          callerUid: actingUid,
          chainId: verified.resolvedChainId,
          claimedAt: new Date(),
        });

        // Record bid
        const bidRef = adBidsCol().doc();
        tx.set(bidRef, {
          slotId: input.slotId,
          bidderUid: actingUid,
          bidderAddress: ctx.user.address || null,
          amount: input.amount,
          brandName: input.brandName,
          creativeUrl: input.creativeUrl || null,
          creativeStatus: input.creativeUrl ? 'pending' : null,
          txHash: input.txHash,
          createdAt: new Date(),
        });

        tx.update(slotRef, {
          currentBid: input.amount,
          currentBidder: actingUid,
          updatedAt: new Date(),
        });

        return { ok: true };
      });
    }),

  acceptBid: protectedProcedure
    .input(
      z.object({
        slotId: z.string(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');

      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'ads');

      return db.runTransaction(async (tx) => {
        const slotRef = adSlotsCol().doc(input.slotId);
        const slotDoc = await tx.get(slotRef);
        if (!slotDoc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Slot not found' });
        const slot = slotDoc.data()!;
        if (slot.creatorUid !== actingUid)
          throw new TRPCError({ code: 'FORBIDDEN', message: 'Not authorized' });
        if (!slot.currentBidder) throw new TRPCError({ code: 'BAD_REQUEST', message: 'No bids' });

        const sponsorship = {
          slotId: input.slotId,
          universeId: slot.universeId,
          sponsorUid: slot.currentBidder,
          placementType: slot.placementType,
          totalPaid: slot.currentBid,
          impressions: 0,
          episodesRemaining: slot.episodes,
          active: true,
          startedAt: new Date(),
          createdAt: new Date(),
        };

        const sponsorRef = sponsorshipsCol().doc();
        tx.set(sponsorRef, sponsorship);

        // Deactivate the slot — it's been filled
        tx.update(slotRef, {
          active: false,
          currentBid: '0',
          currentBidder: null,
          updatedAt: new Date(),
        });

        return { id: sponsorRef.id, ...sponsorship };
      });
    }),

  // ---- Creative moderation ----

  /** Sponsor uploads or updates the creative asset for an active sponsorship.
   *  Resets `creativeStatus` to `pending` and requires the content hash to be
   *  operable (not flagged/removed) before it can be served.
   *
   *  If no `content` record exists for the hash, we auto-create one so later
   *  flag/takedown operations have a target. Without this, brand creative
   *  pinned to fresh IPFS hashes would slip past `assertContentHashOperable`
   *  (which is a no-op on unknown hashes by design). */
  submitCreative: protectedProcedure
    .input(
      z.object({
        sponsorshipId: z.string(),
        creativeUrl: z.string().url(),
        creativeContentHash: z.string(),
        rightsDeclaration: z.enum(['original', 'licensed', 'fan']),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');
      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'ads');

      if (input.rightsDeclaration === 'fan') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            'Brand creative must be original or licensed — fan classification is not eligible for paid placement',
        });
      }

      // Gate against existing moderation state for the content hash
      await assertContentHashOperable(input.creativeContentHash);

      const ref = sponsorshipsCol().doc(input.sponsorshipId);
      const doc = await ref.get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Sponsorship not found' });
      const sponsorship = doc.data()!;
      if (sponsorship.sponsorUid !== actingUid) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the sponsor can submit creative',
        });
      }

      // Ensure a content record exists for the creative hash so moderation
      // can act on it later. If a doc already exists for the hash, we leave
      // it alone (a prior submission of the same asset may already carry
      // status). If it does not, create a minimal record.
      const existingContent = await db
        .collection('content')
        .where('contentHash', '==', input.creativeContentHash)
        .limit(1)
        .get();

      let contentDocId: string;
      if (existingContent.empty) {
        const contentRef = db.collection('content').doc();
        await contentRef.set({
          id: contentRef.id,
          contentHash: input.creativeContentHash,
          mediaUrl: input.creativeUrl,
          title: `Ad creative for sponsorship ${input.sponsorshipId}`,
          description: 'Auto-recorded from ads.submitCreative',
          classification: input.rightsDeclaration,
          creatorUid: actingUid,
          creatorAddress: ctx.user.address || null,
          contentStatus: 'active',
          source: 'ad_creative',
          sponsorshipId: input.sponsorshipId,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        contentDocId = contentRef.id;
      } else {
        contentDocId = existingContent.docs[0].id;
      }

      await ref.update({
        creativeUrl: input.creativeUrl,
        creativeContentHash: input.creativeContentHash,
        creativeContentId: contentDocId,
        rightsDeclaration: input.rightsDeclaration,
        creativeStatus: 'pending',
        creativeSubmittedAt: new Date(),
        updatedAt: new Date(),
      });

      return { ok: true, creativeStatus: 'pending' as const, contentId: contentDocId };
    }),

  /** Universe owner flags creative on a live sponsorship — pauses serving until admin review. */
  flagCreative: protectedProcedure
    .input(
      z.object({
        sponsorshipId: z.string(),
        reason: z.string().min(5).max(500),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'ads');

      const ref = sponsorshipsCol().doc(input.sponsorshipId);
      const doc = await ref.get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Sponsorship not found' });
      const sponsorship = doc.data()!;

      // Universe owner / admin only
      const callerAddress = ctx.user.address || ctx.user.uid;
      const isAdmin = await isUniverseAdmin(sponsorship.universeId, callerAddress);
      if (!isAdmin) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can flag creative',
        });
      }

      await ref.update({
        creativeStatus: 'flagged',
        flaggedAt: new Date(),
        flaggedBy: actingUid,
        flaggedReason: input.reason,
        active: false,
        updatedAt: new Date(),
      });

      return { ok: true };
    }),

  /** Admin: approve a pending or flagged creative — re-activates serving. */
  approveCreative: adminProcedure
    .input(
      z.object({
        sponsorshipId: z.string(),
        note: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const ref = sponsorshipsCol().doc(input.sponsorshipId);
      const doc = await ref.get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Sponsorship not found' });

      const now = new Date();
      await ref.update({
        creativeStatus: 'approved',
        creativeApprovedAt: now,
        creativeApprovedBy: ctx.user.uid,
        creativeApprovalNote: input.note ?? null,
        active: true,
        updatedAt: now,
      });

      return { ok: true, creativeStatus: 'approved' as const };
    }),

  /** Admin: reject creative — keeps the sponsorship paused with a rejection reason
   *  the sponsor can see in their dashboard. */
  rejectCreative: adminProcedure
    .input(
      z.object({
        sponsorshipId: z.string(),
        reason: z.string().min(5).max(500),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const ref = sponsorshipsCol().doc(input.sponsorshipId);
      const doc = await ref.get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Sponsorship not found' });

      const now = new Date();
      await ref.update({
        creativeStatus: 'rejected',
        creativeRejectedAt: now,
        creativeRejectedBy: ctx.user.uid,
        creativeRejectionReason: input.reason,
        active: false,
        updatedAt: now,
      });

      return { ok: true, creativeStatus: 'rejected' as const };
    }),

  /** Admin queue: list sponsorships needing moderation review.
   *  Default: pending + flagged. */
  listForModeration: adminProcedure
    .input(
      z
        .object({
          status: z.enum(['pending', 'flagged', 'approved', 'rejected', 'all']).default('pending'),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .default({ status: 'pending', limit: 50 })
    )
    .query(async ({ input }) => {
      let q: FirebaseFirestore.Query = sponsorshipsCol();
      if (input.status !== 'all') {
        q = q.where('creativeStatus', '==', input.status);
      }
      q = q.orderBy('updatedAt', 'desc').limit(input.limit);
      const snap = await q.get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  /** Admin/cron: flush accumulated off-chain impression deltas on-chain
   *  via AdPlacement.recordImpressionsBatch. Returns a small summary so
   *  the cron operator can alert on stuck rows (pendingOnChainId > 0). */
  flushImpressionsOnChain: adminProcedure.mutation(async () => {
    return flushImpressionsOnce();
  }),

  // ---- Impressions ----

  recordImpression: protectedProcedure
    .input(z.object({ sponsorshipId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');

      return db.runTransaction(async (tx) => {
        const ref = sponsorshipsCol().doc(input.sponsorshipId);
        const doc = await tx.get(ref);
        if (!doc.exists)
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Sponsorship not found' });

        const data = doc.data()!;

        // Each impression uses up one paid episode. The slot creator has already
        // been paid, so letting them record impressions lets them end the
        // sponsorship without running it.
        if (data.sponsorUid !== ctx.user.uid && !isAdminAddress(ctx.user.address)) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Not authorized to record impressions for this sponsorship',
          });
        }

        // Also stops a write here from re-activating flagged or rejected creative.
        if (!data.active || (data.episodesRemaining || 0) <= 0) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Sponsorship is not active' });
        }

        const newImpressions = (data.impressions || 0) + 1;
        const newRemaining = (data.episodesRemaining || 0) - 1;

        tx.update(ref, {
          impressions: newImpressions,
          episodesRemaining: Math.max(0, newRemaining),
          active: newRemaining > 0, // fixed: was > 1 (off-by-one)
        });

        return { ok: true, impressions: newImpressions };
      });
    }),

  // ---- Queries ----

  getSlot: publicProcedure.input(z.object({ slotId: z.string() })).query(async ({ input, ctx }) => {
    const doc = await adSlotsCol().doc(input.slotId).get();
    if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Slot not found' });
    await assertUniverseReadable(doc.data()!.universeId, ctx.user);
    return { id: doc.id, ...doc.data() } as Record<string, any>;
  }),

  getSlotsByUniverse: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertUniverseReadable(input.universeId, ctx.user);
      const snapshot = await adSlotsCol()
        .where('universeId', '==', input.universeId)
        .where('active', '==', true)
        .get();

      return snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }) as Record<string, any>)
        .sort(
          (a, b) =>
            (b.createdAt?.toMillis?.() ?? new Date(b.createdAt).getTime()) -
            (a.createdAt?.toMillis?.() ?? new Date(a.createdAt).getTime())
        );
    }),

  getSponsorships: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertUniverseReadable(input.universeId, ctx.user);
      const snapshot = await sponsorshipsCol()
        .where('universeId', '==', input.universeId)
        .where('active', '==', true)
        .get();

      return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  mySponsorships: protectedProcedure.query(async ({ ctx }) => {
    const snapshot = await sponsorshipsCol()
      .where('sponsorUid', '==', ctx.user.uid)
      .limit(100)
      .get();
    return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
  }),

  getBids: publicProcedure.input(z.object({ slotId: z.string() })).query(async ({ input, ctx }) => {
    const slot = await adSlotsCol().doc(input.slotId).get();
    if (!slot.exists) return [];
    await assertUniverseReadable(slot.data()!.universeId, ctx.user);
    const snapshot = await adBidsCol().where('slotId', '==', input.slotId).get();

    return snapshot.docs
      .map((d) => ({ id: d.id, ...d.data() }) as any)
      .sort((a: any, b: any) => {
        const at = a.createdAt?.toMillis?.() ?? new Date(a.createdAt).getTime();
        const bt = b.createdAt?.toMillis?.() ?? new Date(b.createdAt).getTime();
        return bt - at;
      })
      .slice(0, 100);
  }),
});
