/**
 * 2D character art, for the 2D Character Studio (/studio/characters/2d).
 *
 *   characterArt.generate   portrait, full body, turnaround, expressions,
 *                           poses or outfit for one wiki character
 *
 * Results are stored permanently and attached to the character's media
 * gallery. The first portrait or full-body also becomes the cover art when the
 * character has none, which is what the 3D studio builds from. Nothing is
 * published to the public gallery: the character may be in a private universe.
 *
 * Runs on the caller's fal.ai key, or on credits when they have no key.
 */
import { randomUUID } from 'crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { expensiveProcedure, requirePermission, router } from '../../lib/trpc';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { rehostEphemeralUrl } from '../../lib/rehost-ephemeral';
import { assertSafeExternalUrl } from '../../lib/safe-fetch-url';
import {
  CHARACTER_ART_KINDS,
  CHARACTER_ART_SPECS,
  CHARACTER_ART_STYLES,
  buildCharacterArtPrompt,
} from '../../services/character-art';
import { withReservation } from '../../services/credits';
import { falService } from '../../services/fal';
import { getImageModelById } from '../../services/image-models';
import { NoKeyAvailableError } from '../../services/provider-keys/types';
import { trackQuests } from '../../services/quest-tracker';
import { applyStyleToPrompt, composeStyle } from '../../services/style-pack';
import { canManageEntity, getEntity, updateEntity } from '../entities/entities.handlers';
import { createAttachment } from '../media/media.handlers';

/** Kinds with a studio (web: PUPPET_KINDS in components/characters/clips.ts). */
const CHARACTER_KINDS: readonly string[] = ['person', 'species', 'vehicle'];
/** Priced from the registry; fal's edit endpoint is used when there is a reference. */
const MODEL_ID = 'nano-banana';

function checkedUrl(url: string): string {
  try {
    assertSafeExternalUrl(url);
    return url;
  } catch (err) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: err instanceof Error ? err.message : 'Reference image rejected',
    });
  }
}

export const characterArtRouter = router({
  generate: expensiveProcedure
    .use(requirePermission('generation.image'))
    .input(
      z.object({
        entityId: z.string().min(1),
        kind: z.enum(CHARACTER_ART_KINDS),
        style: z.enum(CHARACTER_ART_STYLES).default('match'),
        notes: z.string().max(600).optional(),
        /** Portrait and full body only: ignore the current cover and design from scratch. */
        fromScratch: z.boolean().default(false),
        numImages: z.number().int().min(1).max(4).default(1),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const entity = await getEntity(input.entityId);
      if (!entity) throw new TRPCError({ code: 'NOT_FOUND', message: 'Character not found' });
      const address = ctx.user.address;
      if (!address || !(await canManageEntity(entity, address))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: "Only this character's creator or a universe manager can make its art",
        });
      }
      if (!CHARACTER_KINDS.includes(entity.kind)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Character art can be made for characters, species and vehicles',
        });
      }

      const spec = CHARACTER_ART_SPECS[input.kind];
      if (spec.needsReference && !entity.imageUrl) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `${spec.label} needs cover art to work from. Make a portrait or full body first.`,
        });
      }
      const useReference = !!entity.imageUrl && (spec.needsReference || !input.fromScratch);
      const reference = useReference ? checkedUrl(entity.imageUrl!) : null;

      let prompt = buildCharacterArtPrompt({
        kind: input.kind,
        style: input.style,
        name: entity.name,
        description: entity.description,
        notes: input.notes,
        hasReference: !!reference,
      });
      // With no reference and no chosen style, follow the universe's house style.
      if (!reference && input.style === 'match' && entity.universeAddress) {
        try {
          const style = await composeStyle({ universeId: entity.universeAddress });
          prompt = applyStyleToPrompt(prompt, undefined, style).prompt;
        } catch (err) {
          console.warn('[character-art] house style skipped:', err);
        }
      }
      prompt = sanitizePrompt(prompt);

      const model = getImageModelById(MODEL_ID);
      if (!model) throw new Error(`Image model ${MODEL_ID} is not registered`);
      const generationId = randomUUID();

      // Storing and attaching happen inside the reservation: if they fail, the
      // creator has nothing to show for it and gets the credits back.
      const images = await withReservation(
        {
          userId: ctx.user.uid,
          modelId: model.id,
          provider: 'fal',
          estimatedCredits: model.creditCostPerImage * input.numImages,
          creditsPayable: true,
          byok: false,
          meta: { generationId, operation: `character-art:${input.kind}` },
        },
        async () => {
          const { resolveProviderKey } = await import('../../lib/byok');
          const apiKey = await resolveProviderKey(ctx.user.uid, 'fal');
          if (!apiKey) {
            const cause = new NoKeyAvailableError(
              'fal',
              'Add your fal.ai API key at /settings/api-keys to make character art.'
            );
            throw new TRPCError({ code: 'FORBIDDEN', message: cause.message, cause });
          }
          const shared = {
            prompt,
            imageSize: spec.imageSize,
            numImages: input.numImages,
            apiKey,
          };
          const result = reference
            ? await falService.imageToImage({ ...shared, imageUrls: [reference] })
            : await falService.generateImage({ ...shared, model: 'fal-ai/nano-banana' });
          const urls = (result.images ?? []).map((i) => i.url).filter(Boolean);
          if (result.status !== 'completed' || urls.length === 0) {
            throw new TRPCError({
              code: 'INTERNAL_SERVER_ERROR',
              message: result.error || 'No image came back. Try again.',
            });
          }
          // fal's edit endpoint is asked for JPEG; text-to-image returns PNG.
          const ext = reference ? 'jpg' : 'png';
          const saved = await Promise.all(
            urls.map(async (url, i) => {
              const filename = `character-${entity.id}-${input.kind}-${generationId}-${i}.${ext}`;
              const kept = await rehostEphemeralUrl(url, filename, ctx.user.uid);
              const attachment = await createAttachment(address, {
                contentHash: kept.contentHash ?? `character-art:${generationId}:${i}`,
                originalFilename: filename,
                mimeType: ext === 'jpg' ? 'image/jpeg' : 'image/png',
                size: 0,
                url: kept.url,
                targetType: 'entity',
                targetId: entity.id,
                targetName: entity.name,
                category: 'image',
                subCategory: input.kind,
                label: input.notes?.trim()
                  ? `${spec.label}: ${input.notes.trim().slice(0, 80)}`
                  : spec.label,
                generationId,
              });
              return { id: attachment.id, url: kept.url };
            })
          );
          return {
            result: saved,
            actualCredits: model.creditCostPerImage * Math.min(saved.length, input.numImages),
          };
        }
      );

      // Re-read: the creator may have uploaded a cover while this was running.
      let becameCover = false;
      if (spec.canBeCover && !entity.imageUrl) {
        try {
          if (!(await getEntity(entity.id))?.imageUrl) {
            await updateEntity(entity.id, { imageUrl: images[0].url });
            becameCover = true;
          }
        } catch (err) {
          console.error('[character-art] could not set the cover:', err);
        }
      }

      try {
        trackQuests(ctx.user.uid, [
          { questId: 'first_image_generation' },
          { questId: 'daily_generation' },
          { questId: 'generate_10_images' },
        ]);
      } catch (err) {
        console.error('[character-art] quest tracking failed:', err);
      }

      return { generationId, images, becameCover };
    }),
});
