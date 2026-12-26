/**
 * Entities tRPC router — CRUD for worldbuilding entities.
 *
 * Creator kinds (person, place, thing, faction, event, lore, species, vehicle,
 * technology, organization) can exist without a universe — universeAddress is
 * optional for those. Structural kinds (timeline, realm, etc.) retain the old
 * behaviour.
 *
 * All mutations require authentication. Reads are public.
 */
import { z } from 'zod';
import {
  isAdminAddress,
  protectedProcedure,
  publicProcedure,
  router,
  requirePermission,
} from '../../lib/trpc';
import {
  ENTITY_KINDS,
  CREATOR_KINDS,
  ENTITY_RELATION_TYPES,
  REFERENCE_SLOTS,
  IDENTITY_LOCKS,
  MAX_REFS_PER_SLOT,
  type Entity,
} from './entities.types';
import { findMentions, findEpisodeAppearances } from './entities.mentions';
import {
  CHARACTER_FIELDS,
  CHARACTER_FIELD_KEYS,
  buildCharacterProfile,
  readField,
  mergeGeneratedFields,
} from './entities.character-profile';
import { getAttachmentsByTarget } from '../media/media.handlers';
import {
  createEntity,
  getEntity,
  getEntitiesByUniverse,
  getEntitiesByCreator,
  getChildEntities,
  updateEntity,
  deleteEntity,
  addNodeToEntity,
  removeNodeFromEntity,
  swapNodesBetweenEntities,
  assertMintEligible,
  searchEntities,
  createRelation,
  deleteRelation,
  getEntityRelations,
  getUniverseRelations,
  canManageEntity,
} from './entities.handlers';
import {
  setReferenceBundle,
  clearReferenceBundle,
  resolveReferenceBundle,
} from './entities.reference-bundle';
import {
  getVisualDescriptor,
  pinReferenceAsset,
  revertVisualDescriptor,
  getDescriptorHistory,
} from './entities.visual-descriptor';
import { resolveProviderKey } from '../../lib/byok';
import { geminiService } from '../../services/gemini';
import { triggerCoverImageGenerationAsync } from '../../services/entity-cover-image';
import { db } from '../../lib/firebase';
import { getExcludedUniverseIds } from '../universes/universes.handlers';
import { approvedEntities, createdAtMs, pageAfter } from '../../services/showcase';
import { isUniverseExcluded, normalizeUniverseId } from '../../lib/universe-id';
import { universeAddressSchema as universeAddress } from '../../lib/universe-address-schema';
import { isUniverseAdmin } from '../../lib/safe-admin';
import { trackQuests } from '../../services/quest-tracker';

const entityKindSchema = z.enum(ENTITY_KINDS);

/**
 * Throws when the entity is missing or lives in a hidden/private universe the
 * viewer can't see. Used by every public read keyed off an entityId so they
 * can't be used to peek into private universes.
 */
async function assertEntityVisible(entityId: string, viewerAddress?: string) {
  const entity = await getEntity(entityId);
  if (!entity) throw new Error('Entity not found');
  if (entity.universeAddress) {
    const excluded = await getExcludedUniverseIds({ viewerAddress });
    if (isUniverseExcluded(excluded, entity.universeAddress)) throw new Error('Entity not found');
  }
  return entity;
}

/** Per-hour AI profile-generation cap, shared by every profile-generating procedure. */
const PROFILE_GENERATIONS_PER_HOUR = 20;

function characterGenerationOptions(fields: string[] = CHARACTER_FIELD_KEYS) {
  return {
    fields,
    fieldHints: Object.fromEntries(
      CHARACTER_FIELDS.filter((f) => fields.includes(f.key)).map((f) => [f.key, f.hint])
    ),
  };
}

/**
 * Rate-limit + audit wrapper for Gemini profile generation. The window lives
 * in one per-user doc updated in a transaction, so parallel calls (the console
 * fires several at once) can't all read the same count and slip past the cap.
 * A failed generation gives its slot back.
 */
async function withProfileRateLimit<T>(
  uid: string,
  audit: { name: string; kind: string },
  run: () => Promise<T>
): Promise<T> {
  const limitRef = db ? db.collection('profileGenerationLimits').doc(uid) : null;
  const startedAt = Date.now();
  if (db && limitRef) {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(limitRef);
      const cutoff = startedAt - 60 * 60 * 1000;
      const recent = ((snap.data()?.timestamps as number[] | undefined) ?? []).filter(
        (t) => t > cutoff
      );
      if (recent.length >= PROFILE_GENERATIONS_PER_HOUR) {
        throw new Error(
          `Rate limit exceeded: max ${PROFILE_GENERATIONS_PER_HOUR} AI profile generations per hour. Please wait before trying again.`
        );
      }
      tx.set(limitRef, { timestamps: [...recent, startedAt] });
    });
  }
  // Audit trail (also read by scripts/backfill-prompt-log.ts).
  if (db) {
    await db.collection('profileGenerations').add({
      userId: uid,
      name: audit.name,
      kind: audit.kind,
      createdAt: new Date(),
    });
  }
  try {
    return await run();
  } catch (err) {
    // A failed Gemini call shouldn't burn the user's quota — give the slot back.
    if (db && limitRef) {
      await db
        .runTransaction(async (tx) => {
          const snap = await tx.get(limitRef);
          const ts = (snap.data()?.timestamps as number[] | undefined) ?? [];
          const idx = ts.indexOf(startedAt);
          if (idx !== -1) tx.set(limitRef, { timestamps: ts.filter((_, n) => n !== idx) });
        })
        .catch(() => undefined);
    }
    throw err;
  }
}

/** Canon episodes in the entity's universe that mention it by name (public data only). */
async function findAppearances(entity: Entity) {
  if (!entity.universeAddress || !db) return [];
  try {
    const snap = await db
      .collection('episodes')
      .where('universeId', '==', entity.universeAddress)
      .where('isCanon', '==', true)
      .limit(200)
      .get();
    return findEpisodeAppearances(
      entity.name,
      snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as { title?: string; description?: string }),
      }))
    );
  } catch {
    return [];
  }
}

export const entitiesRouter = router({
  /** Create a new entity. universeAddress is optional for creator kinds. */
  create: protectedProcedure
    .use(requirePermission('entities.create'))
    .input(
      z.object({
        name: z.string().min(1).max(200),
        description: z.string().max(5000).default(''),
        kind: entityKindSchema,
        universeAddress: universeAddress.nullish(),
        parentId: z.string().nullish(),
        nodeIds: z.array(z.number().int().nonnegative()).optional(),
        imageUrl: z.string().url().nullish(),
        // Values are intentionally `unknown` — visual-language kinds
        // (moodboard, style_pack) store arrays (referenceImages, tags,
        // styleKeywords) and numbers (defaultStrength). The Entity
        // interface already types metadata as Record<string, unknown>.
        metadata: z.record(z.string(), z.any()).optional(),
        monetized: z.boolean().default(false),
        rightsDeclaration: z.enum(['original', 'licensed']).nullish(),
        unstoppableDomain: z.string().max(100).nullish(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user.address) {
        throw new Error('Wallet address required to create entities');
      }
      const result = await createEntity(
        {
          name: input.name,
          description: input.description,
          kind: input.kind,
          universeAddress: input.universeAddress ?? null,
          parentId: input.parentId ?? null,
          nodeIds: input.nodeIds,
          imageUrl: input.imageUrl ?? null,
          metadata: input.metadata,
          monetized: input.monetized,
          rightsDeclaration: input.rightsDeclaration ?? null,
          unstoppableDomain: input.unstoppableDomain ?? null,
        },
        ctx.user.address
      );

      // Auto-generate cover image if none was provided (fire-and-forget).
      // Skip for `voice` and `likeness` kinds — those represent real-person
      // biometric assets where a generated stock-photo cover would
      // mis-portray the rights holder.
      const skipCover =
        input.kind === 'voice' || input.kind === 'likeness' || input.kind === 'persona';
      if (!input.imageUrl && result.id && !skipCover) {
        triggerCoverImageGenerationAsync(
          {
            id: result.id,
            name: input.name,
            description: input.description,
            kind: input.kind,
            metadata: (input.metadata || {}) as Record<string, unknown>,
          },
          ctx.user.uid
        );
      }

      trackQuests(ctx.user.uid, [
        { questId: input.kind === 'person' ? 'first_character' : 'add_lore' },
      ]);
      if (input.universeAddress) {
        // Collaborator: an entry in a universe the caller did not create
        // (team member or multi-sig signer). Best-effort, off the hot path.
        const caller = ctx.user.address.toLowerCase();
        db.collection('cinematicUniverses')
          .doc(normalizeUniverseId(input.universeAddress))
          .get()
          .then((u) => {
            const owner = (u.data()?.creator as string | undefined)?.toLowerCase();
            if (owner && owner !== caller) {
              trackQuests(ctx.user.uid, [{ questId: 'collaborate' }]);
            }
          })
          .catch(() => {});
      }

      return { success: true, ...result };
    }),

  /** Get a single entity by ID. universeAddress is no longer required. */
  get: publicProcedure
    .input(
      z.object({
        entityId: z.string().min(1),
        /** @deprecated No longer needed — kept for backwards compatibility. */
        universeAddress: universeAddress.optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const entity = await getEntity(input.entityId);
      if (!entity) throw new Error('Entity not found');
      if (entity.universeAddress) {
        const excluded = await getExcludedUniverseIds({ viewerAddress: ctx.user?.address });
        if (isUniverseExcluded(excluded, entity.universeAddress)) {
          throw new Error('Entity not found');
        }
      }
      return entity;
    }),

  /**
   * List entities for a universe, optionally filtered by kind. Cursor-paginated
   * so a 5-entity universe and a 500-entity universe load the same way: first
   * page returns fast, subsequent pages stream in on scroll. Omitting `limit`
   * preserves legacy unbounded behavior for any caller that still wants it.
   */
  list: publicProcedure
    .input(
      z.object({
        universeAddress: universeAddress,
        kind: entityKindSchema.optional(),
        limit: z.number().int().positive().max(200).optional(),
        cursor: z
          .string()
          .max(200)
          .regex(/^[^/]+$/)
          .optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const excluded = await getExcludedUniverseIds({ viewerAddress: ctx.user?.address });
      if (isUniverseExcluded(excluded, input.universeAddress)) {
        return { entities: [], total: 0, nextCursor: null };
      }
      const { entities, nextCursorId } = await getEntitiesByUniverse(
        input.universeAddress,
        input.kind,
        input.limit,
        input.cursor
      );
      return { entities, total: entities.length, nextCursor: nextCursorId };
    }),

  /**
   * List entities globally by kind — used by the wiki to show all people,
   * places, etc. across all universes. Cursor-paginated; the cursor is the
   * id of the last entity in the previous page (opaque to clients).
   *
   * Approved work only (services/showcase.ts): new entities never appear here
   * just because someone created them.
   */
  listByKind: publicProcedure
    .input(
      z.object({
        kind: entityKindSchema,
        limit: z.number().int().positive().max(200).default(100),
        cursor: z
          .string()
          .max(200)
          .regex(/^[^/]+$/)
          .optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      let all = (await approvedEntities()).filter((e) => e.kind === input.kind);
      // The style pickers read these kinds site-wide, so creators also need their own.
      if (ctx.user && (input.kind === 'style_pack' || input.kind === 'moodboard')) {
        const own = await getEntitiesByCreator(ctx.user.address ?? ctx.user.uid);
        const seen = new Set(all.map((e) => e.id));
        all = [...all, ...own.filter((e) => e.kind === input.kind && !seen.has(e.id))].sort(
          (a, b) => createdAtMs(b.createdAt) - createdAtMs(a.createdAt)
        );
      }
      const { page, nextCursor } = pageAfter(all, input.limit, input.cursor);
      return { entities: page, total: page.length, nextCursor };
    }),

  /** List entities created by a specific address. */
  listByCreator: publicProcedure
    .input(
      z.object({
        creator: z.string().min(1),
        kind: entityKindSchema.optional(),
        limit: z.number().int().positive().max(200).default(100),
      })
    )
    .query(async ({ input, ctx }) => {
      // When the viewer is the creator themselves, their own private-universe
      // entities stay visible. Otherwise filter them out.
      const viewerIsCreator = ctx.user?.address?.toLowerCase() === input.creator.toLowerCase();
      const excluded = viewerIsCreator
        ? new Set<string>()
        : await getExcludedUniverseIds({ viewerAddress: ctx.user?.address });
      const fetchLimit = excluded.size > 0 ? Math.min(input.limit * 2, 200) : input.limit;
      const raw = await getEntitiesByCreator(input.creator, input.kind, fetchLimit);
      const entities = raw
        .filter((e) => !e.universeAddress || !isUniverseExcluded(excluded, e.universeAddress))
        .slice(0, input.limit);
      return { entities, total: entities.length };
    }),

  /** Get direct children of an entity. universeAddress no longer required. */
  children: publicProcedure
    .input(
      z.object({
        parentId: z.string().min(1),
        /** @deprecated No longer needed — kept for backwards compatibility. */
        universeAddress: universeAddress.optional(),
        limit: z.number().int().positive().max(200).default(100),
      })
    )
    .query(async ({ input, ctx }) => {
      const excluded = await getExcludedUniverseIds({ viewerAddress: ctx.user?.address });
      const raw = await getChildEntities(input.parentId, input.limit);
      const children = raw.filter(
        (e) => !e.universeAddress || !isUniverseExcluded(excluded, e.universeAddress)
      );
      return { children, total: children.length };
    }),

  /** Update an existing entity. Only the creator can update. */
  update: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(
      z.object({
        entityId: z.string().min(1),
        /**
         * Universe to attach this entity to, or move it into. Stored
         * normalized. The caller must already be allowed to manage the entity
         * (creator, or an admin of its current universe) and must pass the
         * same isUniverseAdmin check as create for the target universe.
         */
        universeAddress: universeAddress.optional(),
        name: z.string().min(1).max(200).optional(),
        description: z.string().max(5000).optional(),
        parentId: z.string().nullish(),
        nodeIds: z.array(z.number().int().nonnegative()).optional(),
        imageUrl: z.string().url().nullish(),
        // Values are intentionally `unknown` — visual-language kinds
        // (moodboard, style_pack) store arrays (referenceImages, tags,
        // styleKeywords) and numbers (defaultStrength). The Entity
        // interface already types metadata as Record<string, unknown>.
        metadata: z.record(z.string(), z.any()).optional(),
        monetized: z.boolean().optional(),
        rightsDeclaration: z.enum(['original', 'licensed']).nullish(),
        unstoppableDomain: z.string().max(100).nullish(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const existing = await getEntity(input.entityId);
      if (!existing) throw new Error('Entity not found');
      if (!(await canManageEntity(existing, ctx.user.address))) {
        throw new Error('Forbidden: only the entity creator or a universe manager can update it');
      }
      const { entityId, ...updates } = input;
      if (updates.universeAddress) {
        if (!ctx.user.address) {
          throw new Error('Wallet address required to update entities');
        }
        const allowed = await isUniverseAdmin(updates.universeAddress, ctx.user.address);
        if (!allowed) {
          throw new Error('You do not have permission to create entities in this universe');
        }
      }
      const entity = await updateEntity(entityId, updates);
      return { success: true, data: entity };
    }),

  /** Delete an entity. Only the creator can delete. Fails if it has children. */
  delete: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(
      z.object({
        entityId: z.string().min(1),
        /** @deprecated Kept for backwards compatibility. */
        universeAddress: universeAddress.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const existing = await getEntity(input.entityId);
      if (!existing) throw new Error('Entity not found');
      if (existing.creator?.toLowerCase() !== ctx.user.address?.toLowerCase()) {
        throw new Error('Forbidden: only the entity creator can delete it');
      }
      await deleteEntity(input.entityId);
      return { success: true };
    }),

  /** Associate an on-chain node ID with this entity. Only the creator can do this. */
  addNode: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(
      z.object({
        entityId: z.string().min(1),
        nodeId: z.number().int().nonnegative(),
        /** @deprecated Kept for backwards compatibility. */
        universeAddress: universeAddress.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const existing = await getEntity(input.entityId);
      if (!existing) throw new Error('Entity not found');
      if (!(await canManageEntity(existing, ctx.user.address))) {
        throw new Error(
          'Forbidden: only the entity creator or a universe manager can modify node associations'
        );
      }
      const entity = await addNodeToEntity(input.entityId, input.nodeId);
      return { success: true, data: entity };
    }),

  /** Remove an on-chain node ID from this entity. Only the creator can do this. */
  removeNode: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(
      z.object({
        entityId: z.string().min(1),
        nodeId: z.number().int().nonnegative(),
        /** @deprecated Kept for backwards compatibility. */
        universeAddress: universeAddress.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const existing = await getEntity(input.entityId);
      if (!existing) throw new Error('Entity not found');
      if (!(await canManageEntity(existing, ctx.user.address))) {
        throw new Error(
          'Forbidden: only the entity creator or a universe manager can modify node associations'
        );
      }
      const entity = await removeNodeFromEntity(input.entityId, input.nodeId);
      return { success: true, data: entity };
    }),
  /** Swap node IDs between two entities. Only the creator (must own both) can do this. */
  swapNodes: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(
      z.object({
        entityIdA: z.string().min(1),
        nodeIdA: z.number().int().nonnegative(),
        entityIdB: z.string().min(1),
        nodeIdB: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const [entityA, entityB] = await Promise.all([
        getEntity(input.entityIdA),
        getEntity(input.entityIdB),
      ]);
      if (!entityA) throw new Error('Entity A not found');
      if (!entityB) throw new Error('Entity B not found');
      if (!(await canManageEntity(entityA, ctx.user.address))) {
        throw new Error('Forbidden: you must own entity A to swap nodes');
      }
      if (!(await canManageEntity(entityB, ctx.user.address))) {
        throw new Error('Forbidden: you must own entity B to swap nodes');
      }
      const result = await swapNodesBetweenEntities(
        input.entityIdA,
        input.nodeIdA,
        input.entityIdB,
        input.nodeIdB
      );
      return { success: true, data: result };
    }),

  /** Check if an entity is eligible for NFT minting (monetized + rights declared). */
  mintEligibility: publicProcedure
    .input(z.object({ entityId: z.string().min(1) }))
    .query(async ({ input }) => {
      const entity = await getEntity(input.entityId);
      if (!entity) throw new Error('Entity not found');
      return {
        eligible: entity.monetized && !!entity.rightsDeclaration,
        monetized: entity.monetized,
        rightsDeclaration: entity.rightsDeclaration,
        reason: !entity.monetized
          ? 'Entity is not marked as monetized'
          : !entity.rightsDeclaration
            ? 'No rights declaration on file'
            : null,
      };
    }),

  /** Search entities by name or description. */
  search: publicProcedure
    .input(
      z.object({
        query: z.string().min(1).max(200),
        universeAddress: universeAddress.optional(),
        kind: entityKindSchema.optional(),
        limit: z.number().int().positive().max(100).default(50),
        /** Admins only: also search work that isn't approved yet, to pick pins. */
        includeUnapproved: z.boolean().default(false),
      })
    )
    .query(async ({ input, ctx }) => {
      if (
        !input.universeAddress &&
        !(input.includeUnapproved && isAdminAddress(ctx.user?.address))
      ) {
        const q = input.query.toLowerCase().trim();
        const entities = !q
          ? []
          : (await approvedEntities())
              .filter((e) => !input.kind || e.kind === input.kind)
              .filter(
                (e) => e.name?.toLowerCase().includes(q) || e.description?.toLowerCase().includes(q)
              )
              .slice(0, input.limit);
        return { entities, total: entities.length };
      }

      const excluded = await getExcludedUniverseIds({ viewerAddress: ctx.user?.address });

      // Scoped search into a private/hidden universe — never surface results.
      if (input.universeAddress && isUniverseExcluded(excluded, input.universeAddress)) {
        return { entities: [], total: 0 };
      }

      const raw = await searchEntities(input);
      const entities = raw.filter(
        (e) => !e.universeAddress || !isUniverseExcluded(excluded, e.universeAddress)
      );
      return { entities, total: entities.length };
    }),

  /**
   * List entities the current user has bookmarked (via social.like with targetType='entity').
   * Hydrates the entity records server-side so the wiki can render them in one round-trip.
   */
  myBookmarks: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().int().positive().max(100).default(50),
        })
        .default({ limit: 50 })
    )
    .query(async ({ ctx, input }) => {
      if (!db) return { entities: [], total: 0 };
      // Equality-only query (no orderBy) so it needs no composite index — the
      // uid+targetType+createdAt index wasn't deployed in prod and 500'd the
      // whole Bookmarks tab. A user's likes are small, so sort in memory.
      const likesSnap = await db
        .collection('likes')
        .where('uid', '==', ctx.user.uid)
        .where('targetType', '==', 'entity')
        .limit(1000)
        .get();
      const toMillis = (v: unknown): number => {
        if (v && typeof (v as { toMillis?: unknown }).toMillis === 'function') {
          return (v as { toMillis: () => number }).toMillis();
        }
        const t = new Date(v as string | number | Date).getTime();
        return Number.isNaN(t) ? 0 : t;
      };
      const ids = likesSnap.docs
        .map((d) => d.data())
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
        .slice(0, input.limit)
        .map((d) => d.targetId as string);
      if (ids.length === 0) return { entities: [], total: 0 };
      const excluded = await getExcludedUniverseIds({ viewerAddress: ctx.user.address });
      const entities = (await Promise.all(ids.map((id) => getEntity(id).catch(() => null)))).filter(
        (e): e is NonNullable<typeof e> =>
          !!e && (!e.universeAddress || !isUniverseExcluded(excluded, e.universeAddress))
      );
      return { entities, total: entities.length };
    }),

  // ── Relationships ──────────────────────────────────────────────────

  /**
   * Get relationships for a specific entity. Cursor-paginated (default 100)
   * so an entity with a huge web of relations can't trigger an unbounded
   * two-query scan. `relations` shape is unchanged for existing callers;
   * `nextCursor` is additive.
   */
  relations: publicProcedure
    .input(
      z.object({
        entityId: z.string().min(1),
        limit: z.number().int().positive().max(200).default(100),
        cursor: z
          .string()
          .max(200)
          .regex(/^[^/]+$/)
          .optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      await assertEntityVisible(input.entityId, ctx.user?.address);
      const excluded = await getExcludedUniverseIds({ viewerAddress: ctx.user?.address });
      const { relations, nextCursorId } = await getEntityRelations(input.entityId, {
        limit: input.limit,
        cursorId: input.cursor,
      });
      return {
        relations: relations.filter(
          (r) => !r.universeAddress || !isUniverseExcluded(excluded, r.universeAddress)
        ),
        nextCursor: nextCursorId,
      };
    }),

  /**
   * Backlinks: other entities in the same universe whose description mentions
   * this entity by name. Scans the universe's entities (bounded) — no index.
   */
  mentions: publicProcedure
    .input(z.object({ entityId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const entity = await assertEntityVisible(input.entityId, ctx.user?.address);
      if (!entity.universeAddress || !db) return { mentions: [] };
      const snap = await db
        .collection('entities')
        .where('universeAddress', '==', entity.universeAddress)
        .limit(500)
        .get();
      const candidates = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as Entity)
        .filter((e) => CREATOR_KINDS.includes(e.kind));
      return { mentions: findMentions(entity, candidates) };
    }),

  /** Get all relationships within a universe. */
  universeRelations: publicProcedure
    .input(z.object({ universeAddress: universeAddress }))
    .query(async ({ input, ctx }) => {
      const excluded = await getExcludedUniverseIds({ viewerAddress: ctx.user?.address });
      if (isUniverseExcluded(excluded, input.universeAddress)) {
        return { relations: [] };
      }
      const relations = await getUniverseRelations(input.universeAddress);
      return { relations };
    }),

  /** Create a relationship between two entities. */
  createRelation: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(
      z.object({
        sourceId: z.string().min(1),
        targetId: z.string().min(1),
        type: z.enum(ENTITY_RELATION_TYPES as unknown as [string, ...string[]]),
        description: z.string().max(500).default(''),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Must own the source entity
      const source = await getEntity(input.sourceId);
      if (!source) throw new Error('Source entity not found');
      if (!(await canManageEntity(source, ctx.user.address))) {
        throw new Error('Forbidden: you must own the source entity to create relationships');
      }
      // Target must be visible to the caller — otherwise this doubles as an
      // existence oracle for entity ids in private universes.
      await assertEntityVisible(input.targetId, ctx.user.address);
      const relation = await createRelation(
        input.sourceId,
        input.targetId,
        input.type as any,
        input.description,
        ctx.user.address!
      );
      return { success: true, data: relation };
    }),

  /** Delete a relationship. Only the relationship creator or entity owner can delete. */
  deleteRelation: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(z.object({ relationId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user.address) {
        throw new Error('Wallet address required to delete relationships');
      }
      await deleteRelation(input.relationId, ctx.user.address);
      return { success: true };
    }),

  /** Generate an AI profile (description + metadata) for a new or existing entity. */
  generateProfile: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1).max(200),
        kind: entityKindSchema,
        hint: z.string().max(1000).default(''),
      })
    )
    .mutation(async ({ input, ctx }) =>
      withProfileRateLimit(ctx.user.uid, { name: input.name, kind: input.kind }, async () =>
        geminiService.generateEntityProfile(
          input.name,
          input.kind,
          input.hint,
          await resolveProviderKey(ctx.user.uid, 'google'),
          input.kind === 'person' ? characterGenerationOptions() : undefined
        )
      )
    ),

  /**
   * The structured character dossier for a `person` entity: grouped fields,
   * completeness, and an asset/connection checklist. Public read (same
   * visibility rules as `get`).
   */
  characterProfile: publicProcedure
    .input(z.object({ entityId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const entity = await assertEntityVisible(input.entityId, ctx.user?.address);
      if (entity.kind !== 'person') throw new Error('Character profiles are for person entities');
      const [relations, attachments, bundle, appearances] = await Promise.all([
        getEntityRelations(entity.id, { limit: 200 }).catch(() => ({ relations: [] })),
        getAttachmentsByTarget('entity', entity.id).catch(() => []),
        resolveReferenceBundle(entity.id).catch(() => null),
        findAppearances(entity),
      ]);
      return buildCharacterProfile(entity, {
        relationCount: relations.relations.length,
        mediaCount: attachments.length,
        appearances,
        referenceCount: Object.values(bundle?.slots ?? {}).reduce(
          (n, urls) => n + (urls?.length ?? 0),
          0
        ),
      });
    }),

  /**
   * Fill the still-empty fields of a character's profile with AI, using the
   * entity's existing description and filled fields as canon. Never overwrites
   * anything already written and leaves the description alone.
   */
  completeCharacterProfile: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(z.object({ entityId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const existing = await getEntity(input.entityId);
      if (!existing) throw new Error('Entity not found');
      if (existing.kind !== 'person') throw new Error('Character profiles are for person entities');
      if (!(await canManageEntity(existing, ctx.user.address))) {
        throw new Error('Forbidden: only the entity creator or a universe manager can update it');
      }
      const current = existing.metadata ?? {};
      const missing = CHARACTER_FIELDS.filter((f) => readField(current, f) === '').map(
        (f) => f.key
      );
      if (missing.length === 0) return { added: [] as string[], entity: existing };

      const known = CHARACTER_FIELDS.filter((f) => readField(current, f) !== '')
        .map((f) => `${f.label}: ${readField(current, f)}`)
        .join('\n');
      const hint = [existing.description, known].filter(Boolean).join('\n\n');

      const generated = await withProfileRateLimit(
        ctx.user.uid,
        { name: existing.name, kind: existing.kind },
        async () =>
          geminiService.generateEntityProfile(
            existing.name,
            existing.kind,
            hint,
            await resolveProviderKey(ctx.user.uid, 'google'),
            characterGenerationOptions(missing)
          )
      );
      const { metadata, added } = mergeGeneratedFields(current, generated.metadata);
      if (added.length === 0) return { added, entity: existing };
      const entity = await updateEntity(existing.id, { metadata });
      return { added, entity };
    }),

  // ── Reference Bundles (Character Identity Lock + Multi-Reference Editing) ──

  /**
   * Get an entity's reference bundle, optionally merging ancestor bundles.
   * Returns null if neither the entity nor any ancestor has a bundle set.
   */
  getReferenceBundle: publicProcedure
    .input(
      z.object({
        entityId: z.string().min(1),
        /** Walk the parentId chain and merge inherited slots/locks. Defaults true. */
        includeInherited: z.boolean().default(true),
      })
    )
    .query(async ({ input, ctx }) => {
      await assertEntityVisible(input.entityId, ctx.user?.address);
      const resolved = await resolveReferenceBundle(input.entityId, {
        includeInherited: input.includeInherited,
      });
      return { bundle: resolved };
    }),

  /** Set (replace) the reference bundle on an entity. Owner-only. */
  setReferenceBundle: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(
      z.object({
        entityId: z.string().min(1),
        slots: z
          .record(z.enum(REFERENCE_SLOTS), z.array(z.string().url()).max(MAX_REFS_PER_SLOT))
          .optional(),
        locks: z.record(z.enum(IDENTITY_LOCKS), z.boolean()).optional(),
        identityStrength: z.number().min(0).max(1).default(0.7),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const existing = await getEntity(input.entityId);
      if (!existing) throw new Error('Entity not found');
      if (!(await canManageEntity(existing, ctx.user.address))) {
        throw new Error(
          'Forbidden: only the entity creator or a universe manager can edit its reference bundle'
        );
      }
      const bundle = await setReferenceBundle(input.entityId, {
        slots: input.slots ?? {},
        locks: input.locks ?? {},
        identityStrength: input.identityStrength,
      });
      return { success: true, bundle };
    }),

  /** Clear the reference bundle on an entity. Owner-only. */
  clearReferenceBundle: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(z.object({ entityId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const existing = await getEntity(input.entityId);
      if (!existing) throw new Error('Entity not found');
      if (!(await canManageEntity(existing, ctx.user.address))) {
        throw new Error(
          'Forbidden: only the entity creator or a universe manager can edit its reference bundle'
        );
      }
      await clearReferenceBundle(input.entityId);
      return { success: true };
    }),

  // ── Visual Descriptor (VLM canonical visual memory) ────────────────
  // See docs/prd-vlm-subsystem.md §12.1. Writes are driven by the VLM
  // pipeline (`vlm.proposals.accept`, `vlm.copilot.refreshVisualDescriptor`);
  // routes here cover reads + creator-managed actions (pin / revert).

  visualDescriptor: router({
    /** Read the current descriptor for an entity. Public. */
    get: publicProcedure
      .input(z.object({ entityId: z.string().min(1) }))
      .query(async ({ input, ctx }) => {
        await assertEntityVisible(input.entityId, ctx.user?.address);
        const descriptor = await getVisualDescriptor(input.entityId);
        return { descriptor };
      }),

    /** List archived descriptor versions, newest first. Public. */
    history: publicProcedure
      .input(
        z.object({
          entityId: z.string().min(1),
          limit: z.number().int().positive().max(100).default(20),
        })
      )
      .query(async ({ input, ctx }) => {
        await assertEntityVisible(input.entityId, ctx.user?.address);
        const history = await getDescriptorHistory(input.entityId, input.limit);
        return { history };
      }),

    /** Pin or unpin a reference asset so VLM auto-refresh cannot displace it. */
    pinAsset: protectedProcedure
      .use(requirePermission('entities.update'))
      .input(
        z.object({
          entityId: z.string().min(1),
          cid: z.string().min(1),
          pinned: z.boolean().default(true),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const existing = await getEntity(input.entityId);
        if (!existing) throw new Error('Entity not found');
        if (!(await canManageEntity(existing, ctx.user.address))) {
          throw new Error(
            'Forbidden: only the entity creator or a universe manager can pin reference assets'
          );
        }
        const descriptor = await pinReferenceAsset(input.entityId, input.cid, input.pinned);
        return { success: true, descriptor };
      }),

    /** Revert to a prior descriptor version. Creator-only. */
    revert: protectedProcedure
      .use(requirePermission('entities.update'))
      .input(
        z.object({
          entityId: z.string().min(1),
          version: z.number().int().positive(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const existing = await getEntity(input.entityId);
        if (!existing) throw new Error('Entity not found');
        if (!(await canManageEntity(existing, ctx.user.address))) {
          throw new Error(
            'Forbidden: only the entity creator or a universe manager can revert descriptor versions'
          );
        }
        const descriptor = await revertVisualDescriptor(input.entityId, input.version);
        return { success: true, descriptor };
      }),
  }),
});

export type EntitiesRouter = typeof entitiesRouter;
