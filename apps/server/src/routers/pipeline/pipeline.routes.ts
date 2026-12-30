/**
 * Headless studio API for an external generation pipeline.
 *
 * Authenticated the same way as the rest of tRPC: `Authorization: Bearer loar_…`
 * or `X-API-Key`. The key needs the `pipeline.studio` scope. `render` with
 * `execute: true` also needs `generation.image` or `generation.video`, because
 * that path spends the caller's own provider quota.
 *
 * Studio universes are off-chain and private. Existing universes the caller
 * already administers can be read and extended too.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { router, protectedProcedure, requirePermission } from '../../lib/trpc';
import {
  hasScope,
  acquireKeyConcurrencySlot,
  releaseKeyConcurrencySlot,
  isMcpServerKey,
} from '../../lib/apiKeys';
import {
  CREATOR_KINDS,
  ENTITY_RELATION_TYPES,
  REFERENCE_SLOTS,
  type EntityKind,
  type EntityRelationType,
  type ReferenceSlot,
} from '../entities/entities.types';
import { SHOT_PRESETS, STYLE_PRESETS } from '../../services/scene-controls/types';
import { isOperatorUpload } from '../../lib/operator-upload';
import { PipelineError } from '../../services/pipeline/errors';
import { compileScene } from '../../services/pipeline/compile';
import {
  createEpisode,
  createStudioUniverse,
  deleteStudioUniverse,
  uploadPipelineBytes,
  getEpisodeForOwner,
  listCanon,
  listEpisodes,
  listOwnedUniverses,
  registerAsset,
  summarizeUniverse,
  upsertCanon,
  assertUniverseOwner,
} from '../../services/pipeline/studio';

const creatorKinds = CREATOR_KINDS as unknown as [EntityKind, ...EntityKind[]];
const relationTypes = ENTITY_RELATION_TYPES as unknown as [
  EntityRelationType,
  ...EntityRelationType[],
];
const slots = REFERENCE_SLOTS as unknown as [ReferenceSlot, ...ReferenceSlot[]];
const stylePresetIds = Object.keys(STYLE_PRESETS) as [string, ...string[]];
const shotPresetIds = Object.keys(SHOT_PRESETS) as [string, ...string[]];

const clientToken = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/)
  .optional();

const metadataSchema = z
  .record(
    z.string().max(64),
    z.union([z.string().max(4000), z.number(), z.boolean(), z.array(z.string().max(500)).max(30)])
  )
  .optional();

const compileInput = z.object({
  universeId: z.string().min(1).max(200),
  sceneDescription: z.string().max(8000).optional(),
  entityIds: z.array(z.string().min(1).max(200)).max(12).optional(),
  nodeId: z.number().int().positive().optional(),
  stylePackEntityId: z.string().min(1).max(200).nullable().optional(),
  moodboardEntityId: z.string().min(1).max(200).nullable().optional(),
  styleStrength: z.number().min(0).max(1).optional(),
  useCanonStyle: z.boolean().optional(),
  stylePresetId: z.enum(stylePresetIds).nullable().optional(),
  shotId: z.enum(shotPresetIds).nullable().optional(),
  seed: z.number().int().nullable().optional(),
});

function rethrow(err: unknown): never {
  if (err instanceof PipelineError) {
    throw new TRPCError({ code: err.code, message: err.message });
  }
  throw err;
}

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    rethrow(err);
  }
}

export const pipelineRouter = router({
  /** Create a private off-chain universe. No wallet signature and no token. */
  createUniverse: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(
      z.object({
        name: z.string().min(1).max(200),
        description: z.string().min(1).max(8000),
        channel: z.string().min(1).max(80).optional(),
        generationSeed: z.number().int().optional(),
        imageUrl: z.string().url().optional(),
        clientToken,
      })
    )
    .mutation(({ ctx, input }) => run(() => createStudioUniverse(ctx.user.uid, input))),

  getUniverse: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(z.object({ universeId: z.string().min(1).max(200) }))
    .query(({ ctx, input }) =>
      run(async () => {
        const data = await assertUniverseOwner(input.universeId, ctx.user.uid);
        const { id, ...rest } = data;
        return summarizeUniverse(String(id), rest);
      })
    ),

  listUniverses: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .query(({ ctx }) => run(() => listOwnedUniverses(ctx.user.uid))),

  /**
   * Create canon entities (and optional relations, house style, lore rules)
   * in one call. Per-item failures are returned on the row; successful rows
   * are kept. Replay `clientToken` to get the same response back.
   */
  upsertCanon: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(
      z.object({
        universeId: z.string().min(1).max(200),
        entities: z
          .array(
            z.object({
              clientKey: z.string().min(1).max(80),
              name: z.string().min(1).max(200),
              description: z.string().max(5000).default(''),
              kind: z.enum(creatorKinds),
              metadata: metadataSchema,
              imageUrl: z.string().url().optional(),
              parentClientKey: z.string().min(1).max(80).optional(),
              references: z
                .array(z.object({ url: z.string().url(), slot: z.enum(slots).optional() }))
                .max(12)
                .optional(),
              locks: z
                .object({
                  face: z.boolean().optional().default(false),
                  costume: z.boolean().optional().default(false),
                  colors: z.boolean().optional().default(false),
                  silhouette: z.boolean().optional().default(false),
                })
                .optional(),
              identityStrength: z.number().min(0).max(1).optional(),
            })
          )
          .max(40)
          .optional(),
        relations: z
          .array(
            z.object({
              sourceClientKey: z.string().min(1).max(80),
              targetClientKey: z.string().min(1).max(80),
              type: z.enum(relationTypes),
              description: z.string().max(500).optional(),
            })
          )
          .max(40)
          .optional(),
        style: z
          .object({
            name: z.string().min(1).max(200).optional(),
            basePreset: z.string().max(80).optional(),
            stylePrompt: z.string().max(2000).optional(),
            negativePrompt: z.string().max(1000).optional(),
            styleKeywords: z.array(z.string().max(40)).max(20).optional(),
            referenceImageUrls: z.array(z.string().url()).max(5).optional(),
            defaultStrength: z.number().min(0).max(1).optional(),
            presetId: z.enum(stylePresetIds).optional(),
            shotPresetId: z.enum(shotPresetIds).optional(),
            promptPrefix: z.string().max(500).optional(),
            promptSuffix: z.string().max(500).optional(),
          })
          .optional(),
        loreRules: z
          .array(z.object({ type: z.enum(['DO', 'DONT']), rule: z.string().min(1).max(500) }))
          .max(50)
          .optional(),
        generationSeed: z.number().int().optional(),
        clientToken,
      })
    )
    .mutation(({ ctx, input }) =>
      run(() =>
        upsertCanon(ctx.user.uid, {
          ...input,
          entities: input.entities?.map((entity) => ({
            ...entity,
            kind: entity.kind as (typeof CREATOR_KINDS)[number],
          })),
          relations: input.relations?.map((relation) => ({
            ...relation,
            type: relation.type as (typeof ENTITY_RELATION_TYPES)[number],
          })),
          style: input.style
            ? {
                ...input.style,
                presetId: input.style.presetId as keyof typeof STYLE_PRESETS | undefined,
                shotPresetId: input.style.shotPresetId as keyof typeof SHOT_PRESETS | undefined,
              }
            : undefined,
        })
      )
    ),

  listCanon: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(z.object({ universeId: z.string().min(1).max(200) }))
    .query(({ ctx, input }) =>
      run(async () => {
        await assertUniverseOwner(input.universeId, ctx.user.uid);
        const entities = await listCanon(input.universeId);
        return { entities };
      })
    ),

  /** Create an episode and one off-chain timeline node per scene, in order. */
  createEpisode: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(
      z.object({
        universeId: z.string().min(1).max(200),
        title: z.string().min(1).max(200),
        description: z.string().max(2000).optional(),
        scenes: z
          .array(
            z.object({
              clientKey: z.string().min(1).max(80).optional(),
              title: z.string().min(1).max(300),
              description: z.string().min(1).max(8000),
              entityIds: z.array(z.string().min(1).max(200)).max(12).optional(),
            })
          )
          .min(1)
          .max(40),
        clientToken,
      })
    )
    .mutation(({ ctx, input }) => run(() => createEpisode(ctx.user.uid, input))),

  getEpisode: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(z.object({ episodeId: z.string().min(1).max(200) }))
    .query(({ ctx, input }) => run(() => getEpisodeForOwner(ctx.user.uid, input.episodeId))),

  listEpisodes: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(z.object({ universeId: z.string().min(1).max(200) }))
    .query(({ ctx, input }) => run(() => listEpisodes(ctx.user.uid, input.universeId))),

  /**
   * Compile a scene to the prompt and reference images the external
   * generator should use. Does not call a model and does not spend quota.
   */
  compileScene: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(compileInput)
    .mutation(({ ctx, input }) =>
      run(async () => {
        await assertUniverseOwner(input.universeId, ctx.user.uid);
        return compileScene({
          ...input,
          callerUid: ctx.user.uid,
          stylePresetId: input.stylePresetId as keyof typeof STYLE_PRESETS | null | undefined,
          shotId: input.shotId as keyof typeof SHOT_PRESETS | null | undefined,
        });
      })
    ),

  /**
   * Store a still, clip, or voice take the external pipeline already
   * generated. Stills are pinned onto entity reference bundles and the
   * visual descriptor so the next compile sees them. Clips and voice
   * takes update the scene node and the episode cut.
   */
  registerAsset: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(
      z.object({
        universeId: z.string().min(1).max(200),
        kind: z.enum(['still', 'clip', 'voice']),
        url: z.string().url().optional(),
        dataBase64: z.string().min(1).max(16_000_000).optional(),
        filename: z.string().min(1).max(200).optional(),
        mimeType: z.string().min(1).max(120).optional(),
        title: z.string().max(200).optional(),
        prompt: z.string().max(8000).optional(),
        model: z.string().max(120).optional(),
        entityIds: z.array(z.string().min(1).max(200)).max(12).optional(),
        referenceSlot: z.enum(slots).optional(),
        episodeId: z.string().min(1).max(200).optional(),
        nodeId: z.number().int().positive().optional(),
        setAsPortrait: z.boolean().optional(),
        clientToken,
      })
    )
    .mutation(({ ctx, input }) =>
      run(() => {
        if (!input.url && !input.dataBase64) {
          throw new PipelineError('BAD_REQUEST', 'Provide url or dataBase64');
        }
        return registerAsset(
          ctx.user.uid,
          {
            ...input,
            referenceSlot: input.referenceSlot as (typeof REFERENCE_SLOTS)[number] | undefined,
          },
          { operatorOwned: isOperatorUpload(ctx.user) }
        );
      })
    ),

  /**
   * Store a file the caller cannot publish at a public https URL (for
   * example a still that only exists in a private Drive folder). Returns a
   * public URL suitable for registerAsset and for reference images.
   * Decoded size limit is 12MB.
   */
  uploadAsset: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(
      z.object({
        dataBase64: z.string().min(1).max(16_000_000),
        filename: z.string().min(1).max(200),
        mimeType: z.string().min(1).max(120),
      })
    )
    .mutation(({ ctx, input }) =>
      run(() =>
        uploadPipelineBytes(ctx.user.uid, input, { operatorOwned: isOperatorUpload(ctx.user) })
      )
    ),

  /** Delete an off-chain studio universe the caller owns. On-chain universes are refused. */
  deleteUniverse: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(z.object({ universeId: z.string().min(1).max(200) }))
    .mutation(({ ctx, input }) => run(() => deleteStudioUniverse(ctx.user.uid, input.universeId))),

  /**
   * Compile a scene and, when `execute` is true, run it through LOAR's
   * existing image or video router. The prompt is already compiled, so the
   * inner call is told not to apply wiki context, style packs, or reference
   * bundles a second time. Video jobs are often queued; `assetUrl` is set
   * only when the provider returned media inline.
   */
  render: protectedProcedure
    .use(requirePermission('pipeline.studio'))
    .input(
      compileInput.extend({
        execute: z.boolean().default(false),
        kind: z.enum(['still', 'clip']).default('still'),
        modelId: z.string().min(1).max(120).optional(),
        durationSec: z.number().int().min(1).max(20).optional(),
        imageSize: z
          .enum([
            'square_hd',
            'square',
            'portrait_4_3',
            'portrait_16_9',
            'landscape_4_3',
            'landscape_16_9',
          ])
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const compiled = await run(async () => {
        await assertUniverseOwner(input.universeId, ctx.user.uid);
        return compileScene({
          universeId: input.universeId,
          sceneDescription: input.sceneDescription,
          entityIds: input.entityIds,
          nodeId: input.nodeId,
          stylePackEntityId: input.stylePackEntityId,
          moodboardEntityId: input.moodboardEntityId,
          styleStrength: input.styleStrength,
          useCanonStyle: input.useCanonStyle,
          stylePresetId: input.stylePresetId as keyof typeof STYLE_PRESETS | null | undefined,
          shotId: input.shotId as keyof typeof SHOT_PRESETS | null | undefined,
          seed: input.seed,
          callerUid: ctx.user.uid,
        });
      });
      if (!input.execute)
        return { executed: false as const, compiled, assetUrl: null, generation: null };

      const scope = input.kind === 'still' ? 'generation.image' : 'generation.video';
      if (!hasScope(ctx.user.apiKeyPermissions, scope)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: `API key lacks required permission: ${scope}`,
        });
      }

      // Still renders call image.generate, which is an expensiveProcedure and
      // takes its own per-key slot. Holding one here as well would count each
      // still twice. Clip renders go through generation.generate, which does
      // not take a slot, so the cap is applied here.
      const keyId = input.kind === 'clip' ? ctx.user.apiKeyId : undefined;
      if (keyId && !acquireKeyConcurrencySlot(keyId, isMcpServerKey(ctx.user.apiKeyPermissions))) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message:
            'Per-key concurrency cap reached for this API key. Wait for in-flight jobs to finish.',
        });
      }
      try {
        const generation = await dispatchRender(ctx.user, input, compiled);
        return { executed: true as const, compiled, ...generation };
      } finally {
        if (keyId) releaseKeyConcurrencySlot(keyId);
      }
    }),
});

async function dispatchRender(
  user: { uid: string; address?: string; apiKeyId?: string; apiKeyPermissions?: string[] },
  input: {
    kind: 'still' | 'clip';
    modelId?: string;
    durationSec?: number;
    imageSize?:
      | 'square_hd'
      | 'square'
      | 'portrait_4_3'
      | 'portrait_16_9'
      | 'landscape_4_3'
      | 'landscape_16_9';
  },
  compiled: Awaited<ReturnType<typeof compileScene>>
): Promise<{ assetUrl: string | null; generation: unknown }> {
  const callerCtx = { user, clientIp: null as unknown as string };
  const refs = compiled.referenceImages.map((ref) => ref.url);

  if (input.kind === 'still') {
    let modelId = input.modelId;
    const task = refs.length > 0 ? 'image_to_image' : 'text_to_image';
    if (modelId === 'grok-imagine-image' && task === 'image_to_image')
      modelId = 'grok-imagine-edit';
    if (modelId === 'grok-imagine-edit' && task === 'text_to_image') modelId = 'grok-imagine-image';
    const { imageRouter } = await import('../generation/image.routes');
    const caller = router({ image: imageRouter }).createCaller(callerCtx as never);
    const generation = await caller.image.generate({
      prompt: compiled.prompt,
      negativePrompt: compiled.negativePrompt ?? undefined,
      seed: compiled.seed ?? undefined,
      task,
      imageUrls: refs.length > 0 ? refs.slice(0, 4) : undefined,
      imageSize: input.imageSize ?? 'landscape_16_9',
      numImages: 1,
      routingMode: modelId ? 'manual' : 'auto',
      selectedModelId: modelId,
      useWikiContext: false,
      useReferenceBundle: false,
      respectCanonStyle: false,
      allowFallback: true,
    });
    const imageUrls = (generation as { imageUrls?: string[] }).imageUrls ?? [];
    return { assetUrl: imageUrls[0] ?? null, generation };
  }

  const { generationRouter } = await import('../generation/generation.routes');
  const caller = router({ generation: generationRouter }).createCaller(callerCtx as never);
  const first = refs[0];
  const generation = await caller.generation.generate({
    prompt: compiled.prompt,
    negativePrompt: compiled.negativePrompt ?? undefined,
    mode: first ? 'image_to_video' : 'text_to_video',
    imageUrl: first,
    durationSec: input.durationSec ?? 5,
    resolution: '720p',
    aspectRatio: '16:9',
    routingMode: input.modelId ? 'manual' : 'auto',
    selectedModelId: input.modelId,
    useWikiContext: false,
    useReferenceBundle: false,
    allowFallback: true,
  });
  const videoUrl =
    generation &&
    typeof generation === 'object' &&
    'videoUrl' in generation &&
    typeof generation.videoUrl === 'string'
      ? generation.videoUrl
      : null;
  return { assetUrl: videoUrl, generation };
}
