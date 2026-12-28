/**
 * Media attachments router — links uploaded files to worldbuilding entities
 * and universes in the hierarchy.
 *
 * Any uploaded file (via /api/upload or storage.*) can be attached to:
 *   - universe  — a deployed Universe contract address
 *   - entity    — any worldbuilding entity (person, place, thing, etc.)
 *
 * Attachments support:
 *   - Categories: image, video, music, sound, environment, 3d, texture,
 *     animation, rig, document, design, other
 *   - Sub-categories: finer classification (e.g. diffuse/normal for textures)
 *   - Versioning: track iterations of the same asset
 *   - Variants: group alternate styles (anime vs realistic, battle armor vs casual)
 *   - Sort ordering: manual asset arrangement within categories
 *
 * Attachments are stored in the `mediaAttachments` Firestore collection.
 */
import { z } from 'zod';
import { publicProcedure, protectedProcedure, router } from '../../lib/trpc';
import { MEDIA_CATEGORIES, ATTACHMENT_TARGET_TYPES } from './media.types';
import {
  createAttachment,
  getAttachmentsByTarget,
  getAttachmentsByCreator,
  getVariants,
  updateAttachment,
  reorderAttachments,
  deleteAttachment,
} from './media.handlers';
import { isUniverseAdmin, isUniverseCollaborator } from '../../lib/universe-admin';
import { db } from '../../lib/firebase';
import { assertAttachableMediaUrl } from '../../lib/attach-media-url';
import { TRPCError } from '@trpc/server';
import { canReadEntityId, canReadUniverse } from '../../lib/universe-access';

const mediaCategoryEnum = z.enum(MEDIA_CATEGORIES);
const targetTypeEnum = z.enum(ATTACHMENT_TARGET_TYPES);

type Viewer = { uid: string; address?: string } | null;

/** An attachment is as private as the universe or entity it hangs on. */
async function canReadTarget(
  target: { targetType: string; targetId: string },
  viewer: Viewer
): Promise<boolean> {
  return target.targetType === 'universe'
    ? canReadUniverse(target.targetId, viewer)
    : canReadEntityId(target.targetId, viewer);
}

async function onlyReadableMedia<T extends { targetType: string; targetId: string }>(
  items: T[],
  viewer: Viewer
): Promise<T[]> {
  const verdicts = new Map<string, Promise<boolean>>();
  const keep = await Promise.all(
    items.map((item) => {
      const key = `${item.targetType}:${item.targetId}`;
      if (!verdicts.has(key)) verdicts.set(key, canReadTarget(item, viewer));
      return verdicts.get(key)!;
    })
  );
  return items.filter((_, i) => keep[i]);
}

export const mediaRouter = router({
  /** Attach an uploaded file (by contentHash) to a universe or entity. */
  attach: protectedProcedure
    .input(
      z.object({
        contentHash: z.string().min(1),
        originalFilename: z.string(),
        mimeType: z.string(),
        size: z.number().nonnegative(),
        url: z.string().url(),
        targetType: targetTypeEnum,
        targetId: z.string().min(1),
        targetName: z.string(),
        category: mediaCategoryEnum,
        label: z.string(),
        subCategory: z.string().nullish(),
        version: z.number().int().positive().optional(),
        variantOf: z.string().nullish(),
        variantLabel: z.string().nullish(),
        sortOrder: z.number().int().optional(),
        generationId: z.string().nullish(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.user.address) {
        throw new Error('Sign in to attach media');
      }
      const caller = ctx.user.address.toLowerCase();
      if (input.targetType === 'universe') {
        if (!(await isUniverseCollaborator(input.targetId, caller))) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Not authorized to attach media to this universe',
          });
        }
      } else if (input.targetType === 'entity') {
        const entityDoc = await db.collection('entities').doc(input.targetId).get();
        if (!entityDoc.exists) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Entity not found' });
        }
        const entity = entityDoc.data()!;
        const owner = String(
          entity.creator ?? entity.creatorUid ?? entity.owner ?? ''
        ).toLowerCase();
        const universeId = entity.universeAddress ?? entity.universeId;
        const allowed =
          owner === caller ||
          owner === ctx.user.uid.toLowerCase() ||
          (universeId ? await isUniverseCollaborator(String(universeId), caller) : false);
        if (!allowed) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Not authorized to attach media to this entity',
          });
        }
      }
      await assertAttachableMediaUrl({
        url: input.url,
        mimeType: input.mimeType,
        uploaderUid: ctx.user.uid,
      });
      return createAttachment(ctx.user.address, input);
    }),

  /** Remove a media attachment. Creator or universe manager can detach. */
  detach: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.user.address) {
        throw new Error('Sign in to detach media');
      }

      // Look up attachment to check universe admin status
      const attachDoc = await db.collection('mediaAttachments').doc(input.id).get();
      if (!attachDoc.exists) throw new Error('Attachment not found');
      const data = attachDoc.data()!;

      let adminStatus = false;
      const caller = ctx.user.address.toLowerCase();
      const isCreator = data.creator === caller;

      if (!isCreator) {
        // Resolve the universe address for this attachment
        let universeId: string | undefined;
        if (data.targetType === 'universe') {
          universeId = data.targetId;
        } else if (data.targetType === 'entity') {
          const entityDoc = await db.collection('entities').doc(data.targetId).get();
          universeId = entityDoc.data()?.universeAddress ?? undefined;
        }

        if (universeId) {
          adminStatus = await isUniverseAdmin(universeId, caller);
        }
      }

      await deleteAttachment(caller, input.id, { isUniverseAdmin: adminStatus });
      return { ok: true };
    }),

  /** List all media attached to a specific universe or entity. */
  listByTarget: publicProcedure
    .input(
      z.object({
        targetType: targetTypeEnum,
        targetId: z.string().min(1),
      })
    )
    .query(async ({ input, ctx }) => {
      return (await canReadTarget(input, ctx.user))
        ? getAttachmentsByTarget(input.targetType, input.targetId)
        : [];
    }),

  /** List all media attached by a creator address. */
  listByCreator: publicProcedure
    .input(z.object({ creator: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      return onlyReadableMedia(await getAttachmentsByCreator(input.creator), ctx.user);
    }),

  /** Get all variants of a specific attachment. */
  variants: publicProcedure
    .input(z.object({ attachmentId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      return onlyReadableMedia(await getVariants(input.attachmentId), ctx.user);
    }),

  /** Update an attachment's label, category, variant info, or re-attach to a different target. */
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().min(1),
        category: mediaCategoryEnum.optional(),
        label: z.string().optional(),
        subCategory: z.string().nullish(),
        version: z.number().int().positive().optional(),
        variantOf: z.string().nullish(),
        variantLabel: z.string().nullish(),
        sortOrder: z.number().int().optional(),
        targetType: targetTypeEnum.optional(),
        targetId: z.string().optional(),
        targetName: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.user.address) {
        throw new Error('Sign in to update media');
      }
      return updateAttachment(ctx.user.address, input);
    }),

  /** Batch-update sort order for multiple attachments at once. */
  reorder: protectedProcedure
    .input(
      z.object({
        items: z.array(
          z.object({
            id: z.string().min(1),
            sortOrder: z.number().int(),
          })
        ),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.user.address) {
        throw new Error('Sign in to reorder media');
      }
      await reorderAttachments(ctx.user.address, input.items);
      return { ok: true };
    }),
});
