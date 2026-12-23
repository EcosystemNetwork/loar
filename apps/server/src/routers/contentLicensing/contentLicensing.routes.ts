/**
 * Content Licensing Router — Firestore mirror of on-chain ContentLicensing.sol
 *
 * Manages content registrations (list for buy/rent/license) and deal records.
 * The actual payment routing happens on-chain through SplitRouter + PaymentRouter.
 * This router provides discoverability, search, and off-chain metadata.
 */
import { protectedProcedure, publicProcedure, router } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { computeEntityHash } from '../../services/split-orchestrator';
import { recordRevenueEvent } from '../../services/revenue-recorder';
import { verifyAndClaimTx } from '../../services/tx-verify';
import { isUniverseAdmin } from '../../lib/safe-admin';
import { resolveActingUid, recordAgentCommission } from '../../services/agentAuth';
import { assertContentOperable } from '../../lib/content-status';

const registrationsCol = () => {
  if (!db)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase not configured' });
  return db.collection('contentRegistrations');
};
const dealsCol = () => {
  if (!db)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase not configured' });
  return db.collection('contentDeals');
};

const dealTypeEnum = z.enum(['BUY', 'RENT', 'LICENSE']);
type DealType = z.infer<typeof dealTypeEnum>;

const MAX_RENT_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

function toWei(value: unknown): bigint {
  try {
    const n = BigInt(String(value ?? '0'));
    return n > 0n ? n : 0n;
  } catch {
    return 0n;
  }
}

/**
 * What a deal costs and how long it runs, decided by the server — never by
 * the buyer. Either the seller's list price for the deal type, or the price
 * agreed in an APPROVED license request (counterPrice wins over the buyer's
 * proposal). A list price of 0 means the seller does not offer that deal type.
 *
 * Throws TRPCError when the deal is not available on those terms.
 */
export function quoteDeal(args: {
  registration: Record<string, unknown>;
  dealType: DealType;
  durationDays?: number;
  request?: Record<string, unknown> | null;
}): { priceWei: bigint; durationDays: number | null } {
  const { registration: reg, dealType, request } = args;
  if (request) {
    const agreed = toWei(request.counterPrice ?? request.proposedPrice);
    if (agreed <= 0n) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'The approved request has no price' });
    }
    const days = typeof request.durationDays === 'number' ? request.durationDays : null;
    return { priceWei: agreed, durationDays: dealType === 'BUY' ? null : days };
  }
  if (dealType === 'BUY') {
    const price = toWei(reg.buyPrice);
    if (price <= 0n) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'This content is not for sale' });
    }
    return { priceWei: price, durationDays: null };
  }
  if (dealType === 'LICENSE') {
    const price = toWei(reg.licenseFee);
    if (price <= 0n) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'This content has no list license fee. Use requestLicense to negotiate one.',
      });
    }
    // The fee is flat, so the length is the seller's, not the buyer's.
    const days =
      typeof reg.licenseDurationDays === 'number' && reg.licenseDurationDays > 0
        ? reg.licenseDurationDays
        : null;
    return { priceWei: price, durationDays: days };
  }
  // RENT: priced per day, so the buyer picks the days and pays for each one.
  const perDay = toWei(reg.rentPricePerDay);
  if (perDay <= 0n) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'This content is not for rent' });
  }
  const days = args.durationDays;
  if (!days || !Number.isInteger(days) || days < 1 || days > MAX_RENT_DAYS) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `A rental needs durationDays between 1 and ${MAX_RENT_DAYS}`,
    });
  }
  return { priceWei: perDay * BigInt(days), durationDays: days };
}

export const contentLicensingRouter = router({
  /** Register content for sale/rent/license */
  register: protectedProcedure
    .input(
      z.object({
        contentHash: z.string(),
        contentId: z.string(),
        universeId: z.string(),
        buyPrice: z.string().default('0'),
        rentPricePerDay: z.string().default('0'),
        licenseFee: z.string().default('0'),
        licenseRoyaltyBps: z.number().int().min(0).max(5000).default(0),
        /** How long a list-price LICENSE runs. Omitted: no end date. */
        licenseDurationDays: z.number().int().min(1).max(3650).optional(),
        title: z.string().min(1).max(200),
        description: z.string().max(2000).default(''),
        thumbnailUrl: z.string().optional(),
        mediaType: z.string().optional(),
        txHash: z.string().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { onBehalfOfUid, ...registerInput } = input;
      const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'contentLicensing');

      // Verify caller is the universe admin
      const callerAddress = ctx.user.address || ctx.user.uid;
      if (!(await isUniverseAdmin(registerInput.universeId, callerAddress))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can register content for licensing',
        });
      }

      // SRV-2: moderation gate must fire before we persist a price. Flagged /
      // removed / under-review content cannot accept new commercial deals —
      // otherwise a creator can race the moderation team by listing right
      // before a takedown lands.
      await assertContentOperable(registerInput.contentId);

      const contentDoc = await db.collection('content').doc(registerInput.contentId).get();
      if (!contentDoc.exists) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Content not found' });
      }
      const content = contentDoc.data()!;
      const contentUniverse = String(content.universeId ?? '');
      if (
        !contentUniverse ||
        contentUniverse.toLowerCase() !== registerInput.universeId.toLowerCase()
      ) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Content does not belong to the supplied universe',
        });
      }
      const ownsContent =
        String(content.creatorUid ?? '').toLowerCase() === actingUid.toLowerCase() ||
        String(content.creatorUid ?? '').toLowerCase() === callerAddress.toLowerCase();
      const sourceUniverse = contentUniverse;
      const authorizedForSource =
        ownsContent || (await isUniverseAdmin(sourceUniverse, callerAddress));
      if (!authorizedForSource) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Caller does not own this content and is not authorized for its universe',
        });
      }

      // Verify content is not fan-classified (non-commercial content cannot be licensed)
      if (content.classification === 'fan') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            'Non-commercial (fan) content cannot be registered for licensing. Change content classification to "original" or "licensed" first.',
        });
      }

      const entityHash = computeEntityHash(registerInput.contentId);

      const registration = {
        ...registerInput,
        creatorUid: actingUid,
        creatorAddress: ctx.user.address || null,
        splitEntityHash: entityHash,
        active: true,
        totalSales: 0,
        totalRevenue: '0',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const ref = await registrationsCol().add(registration);
      return { id: ref.id, ...registration };
    }),

  /** Update pricing for registered content */
  updatePricing: protectedProcedure
    .input(
      z.object({
        registrationId: z.string(),
        buyPrice: z.string().optional(),
        rentPricePerDay: z.string().optional(),
        licenseFee: z.string().optional(),
        licenseRoyaltyBps: z.number().int().min(0).max(5000).optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { onBehalfOfUid, registrationId, ...updates } = input;
      const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'contentLicensing');

      const ref = registrationsCol().doc(registrationId);
      const doc = await ref.get();
      if (!doc.exists)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Registration not found' });
      if (doc.data()?.creatorUid !== actingUid) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the content creator' });
      }

      await ref.update({ ...updates, updatedAt: new Date() });
      return { ok: true };
    }),

  /** Deactivate content from the marketplace */
  deactivate: protectedProcedure
    .input(
      z.object({
        registrationId: z.string(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { actingUid } = await resolveActingUid(
        ctx.user.uid,
        input.onBehalfOfUid,
        'contentLicensing'
      );

      const ref = registrationsCol().doc(input.registrationId);
      const doc = await ref.get();
      if (!doc.exists)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Registration not found' });
      if (doc.data()?.creatorUid !== actingUid) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the content creator' });
      }

      await ref.update({ active: false, updatedAt: new Date() });
      return { ok: true };
    }),

  /** Record a deal after on-chain TX confirmation */
  recordDeal: protectedProcedure
    .input(
      z.object({
        contentHash: z.string(),
        registrationId: z.string(),
        dealType: dealTypeEnum,
        /** What the buyer says they paid. Must cover the server's price. */
        pricePaid: z.string().regex(/^\d{1,40}$/, 'pricePaid must be a whole number of wei'),
        /** Rentals only: how many days. Ignored for BUY and LICENSE. */
        durationDays: z.number().int().optional(),
        /** Pay the price agreed in an APPROVED license request instead of the list price. */
        requestId: z.string().optional(),
        txHash: z.string(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // For recordDeal, "acting" = the BUYER. Agents can buy on a buyer's
      // behalf and earn commission on the buyer's purchase.
      const { actingUid, agentContract } = await resolveActingUid(
        ctx.user.uid,
        input.onBehalfOfUid,
        'contentLicensing'
      );

      const regDoc = await registrationsCol().doc(input.registrationId).get();
      if (!regDoc.exists)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Registration not found' });
      const regData = regDoc.data()!;
      if (!regData.active) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Content is no longer available' });
      }
      if (regData.contentHash && regData.contentHash !== input.contentHash) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'contentHash does not match this registration',
        });
      }
      if (regData.contentId) {
        await assertContentOperable(regData.contentId);
      }

      // A negotiated deal: the request must be this buyer's, for this
      // registration and deal type, and approved by the seller.
      let requestRef: FirebaseFirestore.DocumentReference | null = null;
      let request: Record<string, unknown> | null = null;
      if (input.requestId) {
        requestRef = db.collection('licenseRequests').doc(input.requestId);
        const reqDoc = await requestRef.get();
        request = reqDoc.exists ? (reqDoc.data() ?? null) : null;
        if (
          !request ||
          request.buyerUid !== actingUid ||
          request.registrationId !== input.registrationId ||
          request.dealType !== input.dealType
        ) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'License request not found' });
        }
        if (request.status !== 'APPROVED') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `License request is ${String(request.status).toLowerCase()}, not approved`,
          });
        }
      }

      // The price comes from the listing or the approved request — never from
      // the buyer. Previously the tx was checked against input.pricePaid, so
      // any 1-wei transfer bought any license.
      const quote = quoteDeal({
        registration: regData,
        dealType: input.dealType,
        durationDays: input.durationDays,
        request,
      });
      if (toWei(input.pricePaid) < quote.priceWei) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `This deal costs ${quote.priceWei.toString()} wei`,
        });
      }
      const price = quote.priceWei.toString();

      // Bind tx to buyer → registration creator with the server's price.
      if (!regData.creatorAddress) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Registration is missing creator address',
        });
      }
      if (!ctx.user.address) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'Connected wallet required to record deal',
        });
      }
      await verifyAndClaimTx(
        input.txHash,
        `content-deal:${input.registrationId}:${input.dealType}`,
        ctx.user.uid,
        {
          expectedFrom: ctx.user.address,
          expectedTo: regData.creatorAddress,
          minValueWei: price,
        }
      );

      const now = new Date();
      const deal = {
        contentHash: input.contentHash,
        registrationId: input.registrationId,
        dealType: input.dealType,
        // The verified price, not the buyer's claim.
        pricePaid: price,
        durationDays: quote.durationDays,
        requestId: input.requestId ?? null,
        txHash: input.txHash,
        buyerUid: actingUid,
        buyerAddress: ctx.user.address || null,
        sellerUid: regDoc.data()?.creatorUid || null,
        universeId: regDoc.data()?.universeId || null,
        startTime: now,
        endTime: quote.durationDays ? new Date(now.getTime() + quote.durationDays * DAY_MS) : null,
        status: 'ACTIVE' as const,
        createdAt: now,
      };

      const ref = await dealsCol().add(deal);

      // A negotiated price is good for one deal.
      if (requestRef) {
        await requestRef.update({ status: 'COMPLETED', dealId: ref.id, updatedAt: now });
      }

      // Update registration stats
      await registrationsCol()
        .doc(input.registrationId)
        .update({
          totalSales: (regData.totalSales || 0) + 1,
          totalRevenue: (BigInt(regData.totalRevenue || '0') + BigInt(price)).toString(),
          updatedAt: now,
        });

      // Auto-record revenue for the content creator
      recordRevenueEvent({
        creatorUid: regData.creatorUid,
        creatorAddress: regData.creatorAddress,
        source: 'licensing',
        amountWei: price,
        universeId: regData.universeId,
        metadata: { dealType: input.dealType, registrationId: input.registrationId },
      }).catch((err) => console.error('[contentLicensing] revenue recording failed:', err));

      // Talent agent commission — paid out of the buyer's spend when an
      // agent transacted on the buyer's behalf.
      if (agentContract) {
        const sourceTypeForCommission =
          input.dealType === 'LICENSE'
            ? 'license'
            : input.dealType === 'BUY'
              ? 'license'
              : 'license';
        recordAgentCommission({
          agentContractId: agentContract.id,
          agentUid: ctx.user.uid,
          creatorUid: actingUid,
          sourceType: sourceTypeForCommission as 'license',
          sourceId: ref.id,
          grossAmountWei: price,
          commissionBps: agentContract.commissionBps,
          txHash: input.txHash,
        }).catch(() => {});
      }

      return { id: ref.id, ...deal };
    }),

  /** Get registration + deals for a specific content piece */
  getByContent: publicProcedure
    .input(z.object({ contentHash: z.string() }))
    .query(async ({ input }) => {
      const regSnapshot = await registrationsCol()
        .where('contentHash', '==', input.contentHash)
        .where('active', '==', true)
        .limit(1)
        .get();

      if (regSnapshot.empty) return null;

      const registration = { id: regSnapshot.docs[0].id, ...regSnapshot.docs[0].data() };

      const dealsSnapshot = await dealsCol()
        .where('contentHash', '==', input.contentHash)
        .orderBy('createdAt', 'desc')
        .limit(20)
        .get();

      const deals = dealsSnapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

      return { registration, deals };
    }),

  /** List all licensable content in a universe */
  getByUniverse: publicProcedure
    .input(
      z.object({
        universeId: z.string(),
        dealType: dealTypeEnum.optional(),
        sortBy: z.enum(['newest', 'price_asc', 'price_desc', 'popular']).default('newest'),
        limit: z.number().int().min(1).max(50).default(20),
        cursor: z.string().optional(),
      })
    )
    .query(async ({ input }) => {
      // Firestore requires the first orderBy to match any inequality filter.
      // We can't combine `where(buyPrice != '0').orderBy(createdAt)` without a
      // composite index per (price-field, sort-field) pair AND reordering the
      // sort, so we apply the dealType filter client-side and overfetch to
      // keep the page full.
      let query: FirebaseFirestore.Query = registrationsCol()
        .where('universeId', '==', input.universeId)
        .where('active', '==', true);

      if (input.sortBy === 'popular') {
        query = query.orderBy('totalSales', 'desc');
      } else {
        query = query.orderBy('createdAt', 'desc');
      }

      const fetchSize = input.dealType ? Math.min(input.limit * 4, 100) : input.limit;
      const snapshot = await query.limit(fetchSize).get();
      let docs: Array<{ id: string; [k: string]: any }> = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Record<string, any>),
      }));

      if (input.dealType === 'BUY') {
        docs = docs.filter((d) => d.buyPrice && String(d.buyPrice) !== '0');
      } else if (input.dealType === 'RENT') {
        docs = docs.filter((d) => d.rentPricePerDay && String(d.rentPricePerDay) !== '0');
      } else if (input.dealType === 'LICENSE') {
        docs = docs.filter((d) => d.licenseFee && String(d.licenseFee) !== '0');
      }

      return docs.slice(0, input.limit);
    }),

  /** Get all content registered by the current user */
  getByCreator: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(50).default(20) }))
    .query(async ({ input, ctx }) => {
      const snapshot = await registrationsCol()
        .where('creatorUid', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(input.limit)
        .get();

      return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  /** Get deals where the current user is the buyer */
  myDeals: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(50).default(20) }))
    .query(async ({ input, ctx }) => {
      const snapshot = await dealsCol()
        .where('buyerUid', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(input.limit)
        .get();

      return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  // ---- Buyer-initiated license requests ----

  /** Buyer requests a license from a content creator */
  requestLicense: protectedProcedure
    .input(
      z.object({
        registrationId: z.string(),
        dealType: dealTypeEnum,
        proposedPrice: z.string(),
        durationDays: z.number().int().optional(),
        message: z.string().max(2000).default(''),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { actingUid } = await resolveActingUid(
        ctx.user.uid,
        input.onBehalfOfUid,
        'contentLicensing'
      );

      const regDoc = await registrationsCol().doc(input.registrationId).get();
      if (!regDoc.exists)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Registration not found' });

      const regData = regDoc.data()!;
      if (!regData.active)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Content is no longer available' });

      // SRV-2: also gate license requests on the content moderation status,
      // in case the registration was made before a flag/takedown landed.
      if (regData.contentId) {
        await assertContentOperable(regData.contentId);
      }

      // Can't request your own content
      if (regData.creatorUid === actingUid)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Cannot request license for your own content',
        });

      const request = {
        registrationId: input.registrationId,
        contentHash: regData.contentHash,
        contentId: regData.contentId,
        universeId: regData.universeId,
        dealType: input.dealType,
        proposedPrice: input.proposedPrice,
        durationDays: input.durationDays ?? null,
        message: input.message,
        buyerUid: actingUid,
        buyerAddress: ctx.user.address || null,
        sellerUid: regData.creatorUid,
        status: 'PENDING' as const, // PENDING | APPROVED | REJECTED | COMPLETED
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const ref = await db.collection('licenseRequests').add(request);
      return { id: ref.id, ...request };
    }),

  /** Seller approves or rejects a license request */
  respondToRequest: protectedProcedure
    .input(
      z.object({
        requestId: z.string(),
        action: z.enum(['APPROVED', 'REJECTED']),
        counterPrice: z.string().optional(),
        message: z.string().max(2000).default(''),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { actingUid } = await resolveActingUid(
        ctx.user.uid,
        input.onBehalfOfUid,
        'contentLicensing'
      );

      const reqRef = db.collection('licenseRequests').doc(input.requestId);
      const reqDoc = await reqRef.get();
      if (!reqDoc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Request not found' });

      const reqData = reqDoc.data()!;
      if (reqData.sellerUid !== actingUid)
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the content owner' });
      if (reqData.status !== 'PENDING')
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Request is no longer pending' });

      await reqRef.update({
        status: input.action,
        counterPrice: input.counterPrice ?? null,
        responseMessage: input.message,
        respondedAt: new Date(),
        updatedAt: new Date(),
      });

      return { ok: true, status: input.action };
    }),

  /** Get license requests for my content (as seller) */
  myIncomingRequests: protectedProcedure
    .input(
      z.object({
        status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'COMPLETED', 'ALL']).default('PENDING'),
        limit: z.number().int().min(1).max(50).default(20),
      })
    )
    .query(async ({ ctx, input }) => {
      let query: FirebaseFirestore.Query = db
        .collection('licenseRequests')
        .where('sellerUid', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(input.limit);

      if (input.status !== 'ALL') {
        query = db
          .collection('licenseRequests')
          .where('sellerUid', '==', ctx.user.uid)
          .where('status', '==', input.status)
          .orderBy('createdAt', 'desc')
          .limit(input.limit);
      }

      const snap = await query.get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  /** Get license requests I've made (as buyer) */
  myOutgoingRequests: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(50).default(20) }))
    .query(async ({ ctx, input }) => {
      const snap = await db
        .collection('licenseRequests')
        .where('buyerUid', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(input.limit)
        .get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  // ---- Rental access check with expiry enforcement ----

  /** Check if a user has active access to rented content */
  checkAccess: publicProcedure
    .input(
      z.object({
        contentHash: z.string(),
        buyerUid: z.string(),
      })
    )
    .query(async ({ input }) => {
      const snap = await dealsCol()
        .where('contentHash', '==', input.contentHash)
        .where('buyerUid', '==', input.buyerUid)
        .where('status', '==', 'ACTIVE')
        .orderBy('createdAt', 'desc')
        .limit(1)
        .get();

      if (snap.empty) return { hasAccess: false, reason: 'no_deal' };

      const deal = snap.docs[0].data();

      // BUY deals never expire
      if (deal.dealType === 'BUY') return { hasAccess: true, dealType: 'BUY' };

      // RENT/LICENSE deals expire based on endTime
      if (deal.endTime) {
        const endTime = deal.endTime.toDate ? deal.endTime.toDate() : new Date(deal.endTime);
        if (endTime < new Date()) {
          // Auto-expire: mark deal as EXPIRED
          await dealsCol().doc(snap.docs[0].id).update({ status: 'EXPIRED' });
          return { hasAccess: false, reason: 'expired', expiredAt: endTime.toISOString() };
        }
      }

      return { hasAccess: true, dealType: deal.dealType };
    }),
});
