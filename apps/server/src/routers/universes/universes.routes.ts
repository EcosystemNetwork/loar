/**
 * Universes router — CRUD operations for universe metadata in Firestore.
 *
 * Renamed from cinematicUniverses to align with domain naming conventions.
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import {
  publicProcedure,
  protectedProcedure,
  adminProcedure,
  router,
  isAdminAddress,
} from '../../lib/trpc';
import {
  createUniverse,
  getUniverse,
  getAllUniverses,
  getUniversesByCreator,
  getEditableUniversesForUser,
  setUniverseHidden,
  setUniversePrivate,
  deleteUniverse,
  withNodeCounts,
} from './universes.handlers';
import { getUniverseAdminAddress, isUniverseAdmin } from '../../lib/universe-admin';
import { isEvmAddress, normalizeUniverseId } from '../../lib/universe-id';
import { db } from '../../lib/firebase';
import { getPublicFeatured } from '../../services/platformConfig';
import { approvedUniverses } from '../../services/showcase';
import { assertFeatureEnabledOrForbidden } from '../../lib/feature-guards';
import { awardUniverseCreationPoints } from '../../services/points';
import { consumeRateLimit } from '../../middleware/rate-limit';
import { assertCanCreateUniverse, getUniverseAllowance } from '../../services/universe-quota';
import { trackQuests } from '../../services/quest-tracker';

const getUniverseSchema = z.object({
  id: z.string().min(1, 'ID is required'),
});

const getByCreatorSchema = z.object({
  creator: z
    .string()
    .regex(/^(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, 'Invalid creator address'),
});

export const universesRouter = router({
  /**
   * How many more universes the caller can create. Free accounts are capped
   * (see services/universe-quota.ts); a paid plan returns limit: null.
   */
  getCreationAllowance: protectedProcedure.query(({ ctx }) =>
    getUniverseAllowance(ctx.user.endUserAddress ?? ctx.user.uid)
  ),

  /**
   * Create a universe. The name is historical: it once meant "without a
   * contract", which is now the only kind. MCP and SDK clients call it.
   */
  createForFun: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1).max(200),
        description: z.string().min(1).max(1000),
        imageUrl: z.string().url(),
        portraitImageUrl: z.string().url().optional(),
        isPrivate: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertFeatureEnabledOrForbidden('minting');
      // An MCP relay key acts for the end user it forwards (verified in
      // verifyAuth). Credit them, not the relay's own wallet — otherwise the
      // universe is private to the relay and invisible to its real owner.
      const creator = ctx.user?.endUserAddress ?? ctx.user?.uid;
      if (!creator || !isEvmAddress(creator)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'An account is required' });
      }
      await assertCanCreateUniverse(creator);
      const limit = await consumeRateLimit(`offchain-fun:${creator}`, 24 * 60 * 60_000, 5);
      if (limit.blocked) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'You can create up to 5 universes a day.',
        });
      }
      // Agents (API-key callers) publish public by default so what they make is
      // viewable; browser saves keep the private default unless they opt out.
      const isPrivate = input.isPrivate ?? (ctx.user?.apiKeyId ? false : undefined);
      const result = await createUniverse({ ...input, isPrivate, creator });
      void awardUniverseCreationPoints(creator, result.data.id);
      trackQuests(ctx.user.uid, [{ questId: 'first_universe' }]);
      return result;
    }),

  /** Get a specific universe by ID. Private universes are hidden from non-owners. */
  get: publicProcedure.input(getUniverseSchema).query(async ({ input, ctx }) => {
    const result = await getUniverse(input.id);
    const data = (result as any)?.data ?? {};
    const viewer = ctx.user?.address?.toLowerCase();
    const creator = (data.creator as string | undefined)?.toLowerCase();
    const isOwner = !!viewer && !!creator && viewer === creator;
    // Platform admins (ADMIN_ADDRESSES) can open any universe, private or hidden.
    if (!isOwner && !isAdminAddress(viewer) && (data.isHidden || data.isPrivate)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' });
    }
    return result;
  }),

  /** Approved universes (services/showcase.ts), plus the viewer's own. */
  getAll: publicProcedure.query(async ({ ctx }) => {
    const [result, approved] = await Promise.all([
      getAllUniverses({ viewerAddress: ctx.user?.address }),
      approvedUniverses(),
    ]);
    const viewer = ctx.user?.address?.toLowerCase();
    const data = result.data.filter(
      (u) => approved.has(u.id) || (viewer && u.creator?.toLowerCase() === viewer)
    );
    return { ...result, data, total: data.length };
  }),

  /**
   * Admin-curated featured slots for every page (homepage hero/ticker
   * universes, discover/videos content, wiki entry). Public —
   * these are the only slices of `platformConfig` safe to expose to
   * unauthenticated visitors; everything else stays behind `admin.getConfig`.
   */
  getFeatured: publicProcedure.query(() => getPublicFeatured()),

  /** Discover universes with search, sorting, and pagination. */
  discover: publicProcedure
    .input(
      z.object({
        search: z.string().optional(),
        sortBy: z.enum(['newest', 'oldest', 'name']).default('newest'),
        accessModel: z.enum(['open', 'subscription', 'token_gate', 'both']).optional(),
        universeType: z.enum(['fun', 'monetized']).optional(),
        limit: z.number().min(1).max(50).default(20),
        cursor: z.string().optional(),
      })
    )
    .query(async ({ input }) => {
      const col = db.collection('cinematicUniverses');

      // Firestore query — order by created_at (only reliable server-side sort)
      let query = col.orderBy('created_at', input.sortBy === 'oldest' ? 'asc' : 'desc');

      // Access model filter (Firestore can handle this with the orderBy)
      if (input.accessModel) {
        query = col
          .where('accessModel', '==', input.accessModel)
          .orderBy('created_at', input.sortBy === 'oldest' ? 'asc' : 'desc');
      }

      // Cursor-based pagination
      if (input.cursor) {
        const cursorDoc = await col.doc(input.cursor).get();
        if (cursorDoc.exists) {
          query = query.startAfter(cursorDoc);
        }
      }

      // Fetch extra for client-side filtering
      const [snapshot, approved] = await Promise.all([
        query.limit(1000).get(),
        approvedUniverses(),
      ]);

      let items = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })) as any[];

      // Approved universes only, for every viewer including admins.
      items = items.filter((u: any) => approved.has(u.id));

      // Client-side filter — universeType is stored on a per-doc basis and may be missing
      // on legacy records, in which case it defaults to 'monetized' (pre-label behavior).
      if (input.universeType) {
        items = items.filter((u: any) => (u.universeType || 'monetized') === input.universeType);
      }

      // Client-side search (Firestore doesn't support full-text)
      if (input.search) {
        const term = input.search.toLowerCase();
        items = items.filter(
          (u: any) =>
            u.name?.toLowerCase().includes(term) ||
            u.description?.toLowerCase().includes(term) ||
            u.id?.toLowerCase().includes(term)
        );
      }

      // Client-side sort by name if requested
      if (input.sortBy === 'name') {
        items.sort((a: any, b: any) => (a.name || '').localeCompare(b.name || ''));
      }

      // Paginate
      const hasMore = items.length > input.limit;
      const pageItems = items.slice(0, input.limit);

      return {
        items: pageItems,
        nextCursor: hasMore ? pageItems[pageItems.length - 1]?.id : undefined,
        total: pageItems.length,
      };
    }),

  /** Get universes by creator. The owner also sees their private ones. */
  getByCreator: publicProcedure.input(getByCreatorSchema).query(async ({ input, ctx }) => {
    const result = await getUniversesByCreator(input.creator, {
      viewerAddress: ctx.user?.address,
    });
    return { ...result, data: await withNodeCounts(result.data) };
  }),

  /**
   * Returns every universe the authenticated wallet can edit — union of
   * creator and active team member. Each item carries
   * a `roles` array describing how the caller has access.
   */
  getEditableByMe: protectedProcedure.query(async ({ ctx }) => {
    return await getEditableUniversesForUser(ctx.user.uid);
  }),

  /** Who owns a universe, and whether `address` may manage it. */
  adminInfo: publicProcedure
    .input(
      z.object({
        universeId: z.string(),
        address: z
          .string()
          .regex(/^(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, 'Invalid address')
          .optional(),
      })
    )
    .query(async ({ input }) => {
      const adminAddress = await getUniverseAdminAddress(input.universeId);
      const isAdmin =
        !!adminAddress &&
        !!input.address &&
        (await isUniverseAdmin(input.universeId, input.address));
      return { isAdmin, adminAddress: adminAddress ?? undefined };
    }),

  /** Update the access model for a universe (admin only). */
  updateAccessModel: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        accessModel: z.enum(['open', 'subscription']),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // EVM ids are stored lowercased; Solana base58 PDAs are case-sensitive.
      const universeId = normalizeUniverseId(input.universeId);
      if (!(await isUniverseAdmin(universeId, ctx.user.uid))) {
        throw new Error('Only the universe admin can update access settings');
      }

      await db.collection('cinematicUniverses').doc(universeId).update({
        accessModel: input.accessModel,
        updated_at: new Date(),
      });

      return { ok: true, accessModel: input.accessModel };
    }),

  /**
   * Update off-chain universe profile metadata. Editable by the universe
   * creator (via `isUniverseAdmin`).
   * Universes that have been hidden by platform moderation cannot be edited
   * — the takedown queue must clear `isHidden` first (PRD 10).
   */
  updateMetadata: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        name: z.string().min(1).max(200).optional(),
        imageUrl: z.string().url('Invalid image URL').optional(),
        portraitImageUrl: z.string().url('Invalid portrait image URL').optional().nullable(),
        description: z.string().max(4000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // EVM ids are stored lowercased; Solana base58 PDAs are case-sensitive.
      const universeId = normalizeUniverseId(input.universeId);
      // `ctx.user.uid` is the lowercased subject — fine for EVM (creator is
      // stored lowercased) but lossy for a base58 Solana wallet. Prefer the
      // verbatim address so the Solana creator check can match.
      const caller = ctx.user.address ?? ctx.user.uid;
      if (!(await isUniverseAdmin(universeId, caller))) {
        throw new Error('Only the universe admin can update metadata');
      }

      const doc = await db.collection('cinematicUniverses').doc(universeId).get();
      if (!doc.exists) throw new Error('Universe not found');
      if (doc.data()?.isHidden) {
        throw new Error('This universe is under moderation review and cannot be edited');
      }

      const updates: Record<string, unknown> = { updated_at: new Date() };
      if (input.name !== undefined) updates.name = input.name;
      if (input.imageUrl !== undefined) updates.image_url = input.imageUrl;
      if (input.portraitImageUrl !== undefined) updates.portrait_image_url = input.portraitImageUrl;
      if (input.description !== undefined) updates.description = input.description;

      await db.collection('cinematicUniverses').doc(universeId).update(updates);
      return { ok: true };
    }),

  /**
   * Admin-only: list every universe (including hidden ones) for the admin
   * dashboard, with a live node count merged onto each entry.
   */
  adminList: adminProcedure.query(async () => {
    const result = await getAllUniverses({ includeHidden: true });
    return { ...result, data: await withNodeCounts(result.data) };
  }),

  /** Admin-only: soft-delete a universe by flipping its isHidden flag. */
  setHidden: adminProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        isHidden: z.boolean(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      return await setUniverseHidden(input.universeId, input.isHidden, {
        uid: ctx.user?.uid,
        address: ctx.user?.address,
      });
    }),

  /**
   * Owner-controlled: toggle the universe's `isPrivate` flag. Hides the
   * universe + all of its linked content (gallery, entities, featured, etc.)
   * from every public surface. The owner still sees their own content.
   *
   * Only the universe admin may call this.
   */
  setPrivate: protectedProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        isPrivate: z.boolean(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // EVM ids are stored lowercased; Solana base58 PDAs are case-sensitive.
      const universeId = normalizeUniverseId(input.universeId);
      if (!(await isUniverseAdmin(universeId, ctx.user.uid))) {
        throw new Error('Only the universe creator can change privacy');
      }

      return await setUniversePrivate(universeId, input.isPrivate, {
        uid: ctx.user?.uid,
        address: ctx.user?.address,
      });
    }),

  /**
   * Admin-only: permanently delete a universe's Firestore doc. Gallery content keeps its `universeId` reference but
   * the universe itself disappears from every listing. Irreversible — prefer
   * `setHidden` unless the universe needs to be fully removed (abuse, spam).
   */
  adminDelete: adminProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        reason: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      return await deleteUniverse(
        input.universeId,
        { uid: ctx.user?.uid, address: ctx.user?.address },
        input.reason
      );
    }),

  /** Get the access model for a universe (public). */
  getAccessModel: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input }) => {
      const doc = await db
        .collection('cinematicUniverses')
        .doc(normalizeUniverseId(input.universeId))
        .get();
      if (!doc.exists) return { accessModel: 'open' };
      return { accessModel: doc.data()?.accessModel || 'open' };
    }),

  /**
   * Set the universe label as 'fun' (sandbox / no monetization) or 'monetized'
   * (revenue-bearing). Admin-only. Pure label for now — does not gate any
   * commercial transactions.
   */
  setUniverseType: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        universeType: z.enum(['fun', 'monetized']),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // EVM ids are stored lowercased; Solana base58 PDAs are case-sensitive.
      const universeId = normalizeUniverseId(input.universeId);
      if (!(await isUniverseAdmin(universeId, ctx.user.uid))) {
        throw new Error('Only the universe admin can update the universe type');
      }

      await db.collection('cinematicUniverses').doc(universeId).update({
        universeType: input.universeType,
        updated_at: new Date(),
      });

      return { ok: true, universeType: input.universeType };
    }),

  /** Get the universe type label (public). Defaults to 'monetized' for legacy docs. */
  getUniverseType: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input }) => {
      const doc = await db
        .collection('cinematicUniverses')
        .doc(normalizeUniverseId(input.universeId))
        .get();
      if (!doc.exists) return { universeType: 'monetized' as const };
      return {
        universeType: (doc.data()?.universeType as 'fun' | 'monetized') || 'monetized',
      };
    }),

  /**
   * Mark a style_pack entity as the universe's official canon style (admin only).
   * Passing `null` clears the canon designation. The referenced entity is not
   * verified to be a style_pack here — admins are trusted, and swapping kinds
   * would just surface as a no-op in the style composer.
   */
  setCanonStylePack: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        stylePackEntityId: z.string().min(1).nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // EVM ids are stored lowercased; Solana base58 PDAs are case-sensitive.
      const universeId = normalizeUniverseId(input.universeId);
      if (!(await isUniverseAdmin(universeId, ctx.user.uid))) {
        throw new Error('Only the universe admin can set the canon style pack');
      }

      if (input.stylePackEntityId) {
        const entityDoc = await db.collection('entities').doc(input.stylePackEntityId).get();
        if (!entityDoc.exists) {
          throw new Error('Style pack entity not found');
        }
        if (entityDoc.data()?.kind !== 'style_pack') {
          throw new Error('Selected entity is not a style_pack');
        }
      }

      await db.collection('cinematicUniverses').doc(universeId).update({
        canonStylePackEntityId: input.stylePackEntityId,
        canonStylePackUpdatedAt: new Date(),
        canonStylePackUpdatedBy: ctx.user.uid,
        updated_at: new Date(),
      });

      return { ok: true, canonStylePackEntityId: input.stylePackEntityId };
    }),

  /** Public read of the canon style pack entity id for a universe. */
  getCanonStylePack: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input }) => {
      const doc = await db
        .collection('cinematicUniverses')
        .doc(normalizeUniverseId(input.universeId))
        .get();
      if (!doc.exists) return { canonStylePackEntityId: null };
      return {
        canonStylePackEntityId:
          (doc.data()?.canonStylePackEntityId as string | null | undefined) ?? null,
      };
    }),
});

export type UniversesRouter = typeof universesRouter;
