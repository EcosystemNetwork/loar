/**
 * Listings Router — Unified marketplace aggregation layer
 *
 * Abstracts across all product types (episode, character, merch, license, etc.)
 * into a single listing model for mobile browse/buy/sell flows.
 */
import { protectedProcedure, publicProcedure, requirePermission, router } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { throwApiError } from '../../lib/errors';
import { resolveActingUid } from '../../services/agentAuth';
import { assertContentOperable, assertCanonReadyForMonetization } from '../../lib/content-status';
import { canManageEntity } from '../entities/entities.handlers';
import {
  assertSufficientCredits,
  parseCreditsListingCost,
} from '../../lib/listings-purchase-payment';
import { trackQuests } from '../../services/quest-tracker';
import { canReadUniverse, onlyReadable, readableUniverse } from '../../lib/universe-access';
import { debitPatch } from '../../services/credits/funds';

export const PRODUCT_TYPES = [
  'EPISODE_NFT',
  'CHARACTER_NFT',
  'ARTIFACT',
  'SUBSCRIPTION_TIER',
  'CANON_LICENSE',
  'MERCH',
  'SPONSORED_SLOT',
  'IP_LICENSE',
] as const;

/** What a listing can be priced in. '0' is free. */
const CURRENCIES = ['CREDITS'] as const;
const RIGHTS_LANES = ['fan', 'original', 'licensed'] as const;
const LISTING_STATUSES = ['DRAFT', 'ACTIVE', 'SOLD_OUT', 'DELISTED'] as const;

const listingsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('listings');
};

const ordersCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('orders');
};

function assertPurchasable(listing: FirebaseFirestore.DocumentData): void {
  if (listing.currency !== 'CREDITS' && Number(listing.price ?? 0) !== 0) {
    throwApiError('BAD_REQUEST', 'This listing cannot be bought right now');
  }
}

export const listingsRouter = router({
  /** Browse all active listings with filters and pagination */
  browse: publicProcedure
    .input(
      z.object({
        universeId: z.string().optional(),
        productType: z.enum(PRODUCT_TYPES).optional(),
        rightsLane: z.enum(RIGHTS_LANES).optional(),
        search: z.string().optional(),
        sortBy: z.enum(['newest', 'price_asc', 'price_desc', 'popular']).default('newest'),
        limit: z.number().min(1).max(50).default(20),
        cursor: z.string().optional(),
      })
    )
    .use(readableUniverse('universeId'))
    .query(async ({ input, ctx }) => {
      if (!db) return { listings: [], nextCursor: null };

      // Keep only an indexed equality+sort in Firestore (status[+universeId]+
      // createdAt). productType/rightsLane/search and the price/popular sorts are
      // applied in memory over a capped window — this avoids a composite index for
      // every filter/sort permutation (the DB is at its 200-index ceiling).
      const LISTINGS_READ_CAP = 500;
      let q: FirebaseFirestore.Query = listingsCol().where('status', '==', 'ACTIVE');
      if (input.universeId) q = q.where('universeId', '==', input.universeId);
      q = q.orderBy('createdAt', 'desc').limit(LISTINGS_READ_CAP);

      const snap = await q.get();
      let docs = await onlyReadable(
        snap.docs.map((d) => ({ id: d.id, ...d.data() })) as Record<string, unknown>[],
        (d) => d.universeId as string | null,
        ctx.user
      );

      if (input.productType) docs = docs.filter((d) => d.productType === input.productType);
      if (input.rightsLane) docs = docs.filter((d) => d.rightsLane === input.rightsLane);
      if (input.search) {
        const s = input.search.toLowerCase();
        docs = docs.filter(
          (d) =>
            String(d.title ?? '')
              .toLowerCase()
              .includes(s) ||
            String(d.description ?? '')
              .toLowerCase()
              .includes(s)
        );
      }

      // Sort in memory — price/popular have no composite index; newest already
      // arrives in createdAt-desc order from Firestore.
      const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0));
      if (input.sortBy === 'price_asc') docs.sort((a, b) => num(a.priceNum) - num(b.priceNum));
      else if (input.sortBy === 'price_desc')
        docs.sort((a, b) => num(b.priceNum) - num(a.priceNum));
      else if (input.sortBy === 'popular') docs.sort((a, b) => num(b.sold) - num(a.sold));

      // Offset cursor over the in-memory result window (cursor is a numeric offset
      // string; transparent to callers that just echo nextCursor back).
      const offset = input.cursor ? Math.max(0, parseInt(input.cursor, 10) || 0) : 0;
      const results = docs.slice(offset, offset + input.limit);
      const nextOffset = offset + input.limit;
      const nextCursor = nextOffset < docs.length ? String(nextOffset) : null;

      return { listings: results, nextCursor };
    }),

  /** Get a single listing by ID */
  get: publicProcedure.input(z.object({ listingId: z.string() })).query(async ({ input, ctx }) => {
    if (!db) throwApiError('INTERNAL_SERVER_ERROR', 'Firebase not configured');
    const doc = await listingsCol().doc(input.listingId).get();
    if (!doc.exists) throwApiError('NOT_FOUND', 'Listing not found');
    const universeId = doc.data()!.universeId;
    if (universeId && !(await canReadUniverse(universeId, ctx.user))) {
      throwApiError('NOT_FOUND', 'Listing not found');
    }
    return { id: doc.id, ...doc.data() };
  }),

  /** Create a new listing (DRAFT or ACTIVE) */
  create: protectedProcedure
    .use(requirePermission('marketplace.list'))
    .input(
      z.object({
        productType: z.enum(PRODUCT_TYPES),
        assetRef: z.string().nullable().default(null),
        universeId: z.string().nullable().default(null),
        title: z.string().min(1).max(200),
        description: z.string().max(2000).default(''),
        mediaUrl: z.string().url().nullable().default(null),
        thumbnailUrl: z.string().url().nullable().default(null),
        price: z.string().default('0'),
        currency: z.enum(CURRENCIES).default('CREDITS'),
        supply: z.number().min(0).default(0),
        rightsLane: z.enum(RIGHTS_LANES).default('original'),
        royaltyBps: z.number().min(0).max(10000).default(500),
        publishImmediately: z.boolean().default(false),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throwApiError('INTERNAL_SERVER_ERROR', 'Firebase not configured');

      const { onBehalfOfUid, ...listingInput } = input;
      const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'listings');

      if (listingInput.assetRef) {
        // Wiki entities can be listed by whoever manages them — the creator or
        // an admin of the entity's universe — and by nobody else. They aren't
        // `content` docs, so the content-status guards below don't apply.
        const entityDoc = await db.collection('entities').doc(listingInput.assetRef).get();
        if (entityDoc.exists) {
          const entity = entityDoc.data() as { creator?: string; universeAddress?: string | null };
          if (!(await canManageEntity(entity, ctx.user.address))) {
            throwApiError('FORBIDDEN', 'Only the entity creator or a universe manager can list it');
          }
        } else {
          const contentDoc = await db.collection('content').doc(listingInput.assetRef).get();
          if (!contentDoc.exists) throwApiError('NOT_FOUND', 'Listing asset not found');
          const content = contentDoc.data() as {
            creatorUid?: string;
            universeId?: string | null;
          };
          const ownsContent =
            !!content.creatorUid &&
            content.creatorUid.toLowerCase() === String(actingUid).toLowerCase();
          const managesUniverse =
            !!content.universeId &&
            !!ctx.user.address &&
            (await canManageEntity(
              { creator: null, universeAddress: content.universeId },
              ctx.user.address
            ));
          if (!ownsContent && !managesUniverse) {
            throwApiError(
              'FORBIDDEN',
              'Only the content creator or a universe manager can list it'
            );
          }
          // Block listing of moderated content
          await assertContentOperable(listingInput.assetRef);
          await assertCanonReadyForMonetization(listingInput.assetRef);
        }
      } else if ((parseFloat(listingInput.price) || 0) > 0) {
        throwApiError('BAD_REQUEST', 'A paid listing must reference content or an entity you own');
      }

      const now = new Date();
      const listing = {
        ...listingInput,
        sellerUid: actingUid,
        sellerAddress: ctx.user.address ?? null,
        sold: 0,
        priceNum: parseFloat(listingInput.price) || 0,
        status: listingInput.publishImmediately ? 'ACTIVE' : 'DRAFT',
        createdAt: now,
        updatedAt: now,
      };

      const ref = await listingsCol().add(listing);
      trackQuests(ctx.user.uid, [{ questId: 'first_listing' }]);
      return { id: ref.id, ...listing };
    }),

  /** Seller: get my own listings */
  myListings: protectedProcedure
    .input(
      z.object({
        status: z.enum([...LISTING_STATUSES, 'ALL']).default('ALL'),
      })
    )
    .query(async ({ ctx, input }) => {
      if (!db) return [];
      let q: FirebaseFirestore.Query = listingsCol()
        .where('sellerUid', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc');
      if (input.status !== 'ALL') q = q.where('status', '==', input.status);
      const snap = await q.get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  /** Update a listing (seller only) */
  update: protectedProcedure
    .input(
      z.object({
        listingId: z.string(),
        title: z.string().min(1).max(200).optional(),
        description: z.string().max(2000).optional(),
        mediaUrl: z.string().url().nullable().optional(),
        thumbnailUrl: z.string().url().nullable().optional(),
        price: z.string().optional(),
        currency: z.enum(CURRENCIES).optional(),
        supply: z.number().min(0).optional(),
        rightsLane: z.enum(RIGHTS_LANES).optional(),
        royaltyBps: z.number().min(0).max(10000).optional(),
        status: z.enum(LISTING_STATUSES).optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throwApiError('INTERNAL_SERVER_ERROR', 'Firebase not configured');
      const { listingId, onBehalfOfUid, ...changes } = input;
      const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'listings');

      const ref = listingsCol().doc(listingId);
      const doc = await ref.get();
      if (!doc.exists) throwApiError('NOT_FOUND', 'Listing not found');
      if (doc.data()?.sellerUid !== actingUid) throwApiError('FORBIDDEN', 'Not your listing');

      const updates: Record<string, unknown> = { ...changes, updatedAt: new Date() };
      if (changes.price !== undefined) updates.priceNum = parseFloat(changes.price) || 0;

      await ref.update(updates);
      return { ok: true };
    }),

  /** Delist a listing (seller only) */
  delist: protectedProcedure
    .input(
      z.object({
        listingId: z.string(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throwApiError('INTERNAL_SERVER_ERROR', 'Firebase not configured');
      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'listings');
      const ref = listingsCol().doc(input.listingId);
      const doc = await ref.get();
      if (!doc.exists) throwApiError('NOT_FOUND', 'Listing not found');
      if (doc.data()?.sellerUid !== actingUid) throwApiError('FORBIDDEN', 'Not your listing');
      await ref.update({ status: 'DELISTED', updatedAt: new Date() });
      return { ok: true };
    }),

  /** Unified purchase — records order, increments sold counter */
  purchase: protectedProcedure
    .input(
      z.object({
        listingId: z.string(),
        quantity: z.number().min(1).default(1),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throwApiError('INTERNAL_SERVER_ERROR', 'Firebase not configured');

      // Checkout cannot pay the seller or grant the buyer the asset, and no
      // payment provider is connected. Refuse before any credits move.
      throwApiError(
        'BAD_REQUEST',
        'Marketplace purchases are unavailable until checkout can pay the seller and deliver the item'
      );

      const listingRef = listingsCol().doc(input.listingId);
      const listingDoc = await listingRef.get();
      if (!listingDoc.exists) throwApiError('NOT_FOUND', 'Listing not found');

      const listing = listingDoc.data()!;
      if (listing.status !== 'ACTIVE') throwApiError('BAD_REQUEST', 'Listing is not active');
      if (listing.rightsLane === 'fan') {
        throwApiError('BAD_REQUEST', 'Non-commercial (fan) content cannot be purchased');
      }
      if (listing.supply > 0 && listing.sold + input.quantity > listing.supply) {
        throwApiError('BAD_REQUEST', 'Insufficient supply');
      }

      // Older listings may still be priced in a currency there is no checkout
      // for. Only free ones and credit-priced ones can be claimed.
      assertPurchasable(listing);

      // Atomic: re-validate listing state + create order + update sold counter
      // in a single transaction to prevent price manipulation and quantity oversell.
      const now = new Date();
      const result = await db
        .runTransaction(async (tx) => {
          const freshListingDoc = await tx.get(listingRef);
          if (!freshListingDoc.exists) throw new Error('Listing not found');
          const freshListing = freshListingDoc.data()!;

          // Re-validate inside transaction (listing may have changed since initial read)
          if (freshListing.status !== 'ACTIVE') throw new Error('Listing is no longer active');
          if (
            freshListing.supply > 0 &&
            (freshListing.sold ?? 0) + input.quantity > freshListing.supply
          ) {
            throw new Error('Insufficient supply');
          }

          assertPurchasable(freshListing);

          if (freshListing.currency === 'CREDITS') {
            const creditsCost = parseCreditsListingCost(freshListing.price, input.quantity);
            if (creditsCost > 0) {
              const creditsRef = db.collection('userCredits').doc(ctx.user.uid);
              const creditsDoc = await tx.get(creditsRef);
              const balance = creditsDoc.exists ? Number(creditsDoc.data()?.balance ?? 0) : 0;
              assertSufficientCredits(balance, creditsCost);
              tx.set(
                creditsRef,
                {
                  uid: ctx.user.uid,
                  ...debitPatch(creditsDoc.data(), creditsCost),
                  totalSpent: Number(creditsDoc.data()?.totalSpent ?? 0) + creditsCost,
                  updatedAt: now,
                },
                { merge: true }
              );
            }
          }

          const order = {
            listingId: input.listingId,
            buyerUid: ctx.user.uid,
            buyerAddress: ctx.user.address ?? null,
            sellerUid: freshListing.sellerUid,
            productType: freshListing.productType,
            universeId: freshListing.universeId,
            title: freshListing.title,
            thumbnailUrl: freshListing.thumbnailUrl ?? null,
            price: freshListing.price,
            currency: freshListing.currency,
            quantity: input.quantity,
            status: 'COMPLETED',
            createdAt: now,
          };

          const orderRef = ordersCol().doc();
          tx.set(orderRef, order);

          const newSold = (freshListing.sold ?? 0) + input.quantity;
          const newStatus =
            freshListing.supply > 0 && newSold >= freshListing.supply
              ? 'SOLD_OUT'
              : freshListing.status;
          tx.update(listingRef, { sold: newSold, status: newStatus, updatedAt: now });

          return { orderId: orderRef.id, ...order };
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : 'Purchase failed';
          if (
            message.includes('Insufficient credits') ||
            message.includes('CREDITS listing price') ||
            message.includes('Insufficient supply') ||
            message.includes('no longer active')
          ) {
            throwApiError('BAD_REQUEST', message);
          }
          throw err;
        });

      return result;
    }),

  /** Get a single order (buyer or seller only) */
  getOrder: protectedProcedure
    .input(z.object({ orderId: z.string() }))
    .query(async ({ input, ctx }) => {
      if (!db) throwApiError('INTERNAL_SERVER_ERROR', 'Firebase not configured');
      const doc = await ordersCol().doc(input.orderId).get();
      if (!doc.exists) throwApiError('NOT_FOUND', 'Order not found');
      const order = doc.data()!;
      if (order.buyerUid !== ctx.user.uid && order.sellerUid !== ctx.user.uid) {
        throwApiError('FORBIDDEN', 'Access denied');
      }
      return { id: doc.id, ...order };
    }),

  /** Seller earnings and activity summary */
  sellerStats: protectedProcedure.query(async ({ ctx }) => {
    if (!db) {
      return {
        totalEarnings: '0',
        totalSold: 0,
        activeListings: 0,
        draftListings: 0,
        recentOrders: [] as unknown[],
      };
    }

    const [listingsSnap, ordersSnap] = await Promise.all([
      listingsCol().where('sellerUid', '==', ctx.user.uid).get(),
      ordersCol()
        .where('sellerUid', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(20)
        .get(),
    ]);

    const listings = listingsSnap.docs.map((d) => d.data());
    const orders = ordersSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

    const activeListings = listings.filter((l) => l.status === 'ACTIVE').length;
    const draftListings = listings.filter((l) => l.status === 'DRAFT').length;
    const totalSold = listings.reduce((sum, l) => sum + ((l.sold as number) || 0), 0);

    const totalEarnings = orders
      .filter((o) => (o as any).currency === 'CREDITS')
      .reduce(
        (sum, o) => sum + parseFloat(String((o as any).price ?? '0')) * ((o as any).quantity ?? 1),
        0
      )
      .toString();

    return { totalEarnings, totalSold, activeListings, draftListings, recentOrders: orders };
  }),

  /** Public: all active listings for a universe storefront */
  universeStorefront: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .use(readableUniverse('universeId'))
    .query(async ({ input }) => {
      if (!db) return { listings: [] };
      const snap = await listingsCol()
        .where('universeId', '==', input.universeId)
        .where('status', '==', 'ACTIVE')
        .orderBy('createdAt', 'desc')
        .limit(50)
        .get();
      const listings = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      return { listings };
    }),
});
