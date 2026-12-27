/**
 * Scene Controls Router
 *
 * Exposes camera presets, style presets, VFX presets, and VFX processing
 * endpoints to the frontend. Also handles VFX composite rendering.
 */

import { router, publicProcedure, protectedProcedure } from '../../lib/trpc';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import {
  CAMERA_PRESETS,
  STYLE_PRESETS,
  VFX_PRESETS,
  PROVIDER_CAPABILITIES,
  type CameraPresetId,
  type CameraIntensity,
  type StylePresetId,
  type VfxPresetId,
} from '../../services/scene-controls/types';
import { translateCameraPreset } from '../../services/scene-controls/camera';
import { listStylePresets } from '../../services/scene-controls/styles';
import { listVfxPresets, buildVfxFilterChain } from '../../services/scene-controls/vfx';
import {
  listViralPresets,
  getViralPreset,
  buildViralPresetPrompt,
} from '../../services/scene-controls/viral-presets';
import { validateManualSelection } from '../../services/video-models/router';
import { getModelById } from '../../services/video-models/registry';
import { resolveProviderKey, type SecretProvider } from '../../lib/byok';
import { isUniverseCollaborator } from '../../lib/universe-admin';
import { assertUniverseReadable } from '../../lib/universe-access';
import { TRPCError } from '@trpc/server';
import {
  listEffects,
  getEffect,
  buildEffectPrompt,
  type EffectModelProfile,
} from '../../services/scene-controls/effects';
import {
  assertFfmpegMediaUrl,
  downloadMediaForFfmpeg,
  FFMPEG_LOCAL_INPUT_ARGS,
} from '../../lib/ffmpeg-input';

type GenMode = 'text_to_video' | 'image_to_video';
type PreparedRouting =
  | { routingMode: 'manual'; selectedModelId: string; resolution: string; durationSec: number }
  | { routingMode: 'auto'; resolution: string; durationSec: number };

function nearest(want: number, options: number[]): number {
  if (!options.length) return want;
  return options.reduce((b, d) => (Math.abs(d - want) < Math.abs(b - want) ? d : b), options[0]);
}

/**
 * Route a preset/effect to the model the user picked. A user's explicit
 * choice is honoured or refused with the reason; it is never silently
 * swapped for another model.
 */
async function routeToChosenModel(
  uid: string | undefined,
  modelId: string,
  mode: GenMode,
  durationSec: number
): Promise<{ routing: PreparedRouting; profile: EffectModelProfile }> {
  const model = getModelById(modelId);
  if (!model) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown model' });
  const duration = nearest(durationSec, model.supportedDurations);
  const resolution = model.supportedResolutions.includes('720p')
    ? '720p'
    : (model.supportedResolutions[0] ?? '720p');
  const check = validateManualSelection(modelId, {
    mode,
    durationSec: duration,
    resolution,
    audio: false,
  });
  if (!check.valid) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: check.reason ?? 'Model unavailable' });
  }
  const hasKey = Boolean(await resolveProviderKey(uid, model.provider as SecretProvider));
  if (!hasKey && model.provider !== 'comfyui') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: `Add a ${model.provider} API key in Settings to use ${model.displayName}.`,
    });
  }
  return {
    routing: { routingMode: 'manual', selectedModelId: modelId, resolution, durationSec: duration },
    profile: {
      provider: model.provider,
      qualityTier: model.qualityTier,
      supportsAudio: model.supportsAudio,
    },
  };
}

// ── Collection refs ──────────────────────────────────────────────────

const vfxJobsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('vfxJobs');
};

// ── Router ───────────────────────────────────────────────────────────

export const sceneControlsRouter = router({
  /**
   * List all camera presets with metadata.
   */
  listCameraPresets: publicProcedure.query(() => {
    return Object.entries(CAMERA_PRESETS).map(([id, config]) => ({
      id: id as CameraPresetId,
      label: config.label,
      category: config.category,
      description: config.description,
    }));
  }),

  /**
   * List all style presets with display info.
   */
  listStylePresets: publicProcedure.query(() => {
    return listStylePresets();
  }),

  /**
   * List all VFX presets grouped by category.
   */
  listVfxPresets: publicProcedure.query(() => {
    return listVfxPresets();
  }),

  /**
   * List all viral presets (camera + style + shot + VFX combos with branded names).
   * Frontend renders these as a gallery; clicking a card resolves to the four
   * primitives and feeds them into the existing generate pipeline.
   */
  listViralPresets: publicProcedure.query(() => {
    return listViralPresets();
  }),

  /**
   * Resolve a viral preset id to its underlying camera/style/shot/vfx primitives.
   * Returns null if the id is unknown so the client can surface a clean error
   * instead of crashing the generate request.
   */
  prepareViralPreset: publicProcedure
    .input(
      z.object({
        id: z.string(),
        mode: z.enum(['text_to_video', 'image_to_video']),
        userPrompt: z.string().max(4000).optional(),
        durationSec: z.number().min(1).max(20).default(5),
        /** Run the look on this model instead of the preset's tuned/auto choice. */
        modelId: z.string().max(128).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const preset = getViralPreset(input.id);
      if (!preset) return null;

      if (input.modelId) {
        const { routing } = await routeToChosenModel(
          ctx.user?.uid,
          input.modelId,
          input.mode,
          input.durationSec
        );
        return {
          prompt: buildViralPresetPrompt(preset, {
            userPrompt: input.userPrompt,
            hasImage: input.mode === 'image_to_video',
          }),
          cameraPreset: preset.camera,
          cameraIntensity: preset.cameraIntensity,
          stylePreset: preset.style,
          ...routing,
        };
      }

      // Use the preset's tuned model only when it can actually run this
      // request — enabled, healthy, and the caller has a BYOK key for its
      // provider. Manual routing never falls back, so anything less goes to
      // auto routing instead.
      let routing:
        | { routingMode: 'manual'; selectedModelId: string; resolution: string }
        | { routingMode: 'auto'; resolution: string } = {
        routingMode: 'auto',
        resolution: '720p',
      };
      if (preset.preferredModel) {
        const modelId =
          input.mode === 'image_to_video' ? preset.preferredModel.i2v : preset.preferredModel.t2v;
        const check = validateManualSelection(modelId, {
          mode: input.mode,
          durationSec: input.durationSec,
          resolution: preset.preferredModel.resolution,
          audio: false,
        });
        const provider = getModelById(modelId)?.provider;
        const hasKey =
          check.valid && provider
            ? Boolean(await resolveProviderKey(ctx.user?.uid, provider as SecretProvider))
            : false;
        if (check.valid && hasKey) {
          routing = {
            routingMode: 'manual',
            selectedModelId: modelId,
            resolution: preset.preferredModel.resolution,
          };
        }
      }

      return {
        prompt: buildViralPresetPrompt(preset, {
          userPrompt: input.userPrompt,
          hasImage: input.mode === 'image_to_video',
        }),
        cameraPreset: preset.camera,
        cameraIntensity: preset.cameraIntensity,
        stylePreset: preset.style,
        ...routing,
      };
    }),

  /**
   * List subject effects (inflate, melt, hug, age-up, restyle, …). Effects are
   * model-agnostic prompt recipes: the same effect runs on any video model.
   */
  listEffects: publicProcedure.query(() => listEffects()),

  /**
   * Resolve an effect into generate-ready params, with the prompt shaped for
   * the chosen model (short form for draft/local models, sound cue for
   * audio models). No modelId → auto routing.
   */
  prepareEffect: publicProcedure
    .input(
      z.object({
        id: z.string(),
        mode: z.enum(['text_to_video', 'image_to_video']),
        userPrompt: z.string().max(4000).optional(),
        durationSec: z.number().min(1).max(20).optional(),
        audio: z.boolean().default(false),
        modelId: z.string().max(128).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const effect = getEffect(input.id);
      if (!effect) return null;
      const wantDuration = input.durationSec ?? effect.durationSec;

      let routing: PreparedRouting = {
        routingMode: 'auto',
        resolution: '720p',
        durationSec: wantDuration,
      };
      let profile: EffectModelProfile | undefined;
      if (input.modelId) {
        ({ routing, profile } = await routeToChosenModel(
          ctx.user?.uid,
          input.modelId,
          input.mode,
          wantDuration
        ));
      }

      const audio = Boolean(input.audio && profile?.supportsAudio);
      return {
        prompt: buildEffectPrompt(effect, {
          userPrompt: input.userPrompt,
          hasImage: input.mode === 'image_to_video',
          audio,
          model: profile,
        }),
        negativePrompt: effect.negative,
        cameraPreset: effect.camera,
        cameraIntensity: effect.cameraIntensity,
        stylePreset: effect.style,
        audio,
        ...routing,
      };
    }),

  getViralPreset: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) => {
    const preset = getViralPreset(input.id);
    if (!preset) return null;
    return {
      id: preset.id,
      label: preset.label,
      tagline: preset.tagline,
      category: preset.category,
      camera: preset.camera,
      cameraIntensity: preset.cameraIntensity,
      style: preset.style,
      shot: preset.shot,
      vfx: preset.vfx,
      promptHint: preset.promptHint ?? null,
    };
  }),

  /**
   * Get provider capabilities for scene controls.
   */
  providerCapabilities: publicProcedure.query(() => {
    return PROVIDER_CAPABILITIES;
  }),

  /**
   * Preview what a camera preset translates to for a given provider.
   */
  previewCameraTranslation: publicProcedure
    .input(
      z.object({
        preset: z.string(),
        intensity: z.enum(['subtle', 'standard', 'pronounced']).default('standard'),
        provider: z.string().default('fal'),
      })
    )
    .query(({ input }) => {
      return translateCameraPreset(
        input.provider,
        input.preset as CameraPresetId,
        input.intensity as CameraIntensity
      );
    }),

  /**
   * Submit a VFX composite job.
   * Takes an existing video URL and applies VFX presets.
   * Returns a job ID for polling.
   */
  applyVfx: protectedProcedure
    .input(
      z.object({
        videoUrl: z.string().url(),
        presets: z.array(z.string()).min(1).max(10),
        nodeId: z.string().optional(),
        universeId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // ffmpeg only ever reads a server-downloaded copy of an allowlisted
      // https media URL (see lib/ffmpeg-input) — reject anything else up front.
      try {
        assertFfmpegMediaUrl(input.videoUrl);
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'videoUrl rejected',
        });
      }

      const jobId = randomUUID();
      const now = new Date();

      // Validate presets
      const validPresets = input.presets.filter((p) => p in VFX_PRESETS) as VfxPresetId[];
      if (validPresets.length === 0) {
        throw new Error('No valid VFX presets provided');
      }

      const filterChain = buildVfxFilterChain(validPresets);

      // Create job record
      await vfxJobsCol()
        .doc(jobId)
        .set({
          userId: ctx.user.uid,
          sourceVideoUrl: input.videoUrl,
          presets: validPresets,
          filterChain,
          nodeId: input.nodeId || null,
          universeId: input.universeId || null,
          status: 'queued',
          outputVideoUrl: null,
          createdAt: now,
          completedAt: null,
          error: null,
        });

      // Fire-and-forget: process the VFX
      // In production this would be a job queue (Bull, Cloud Tasks, etc.)
      // For now, we'll process inline with a timeout
      processVfxJob(jobId, input.videoUrl, validPresets, filterChain).catch((err) => {
        console.error(`[VFX] Job ${jobId} failed:`, err);
        vfxJobsCol()
          .doc(jobId)
          .update({
            status: 'failed',
            error: err instanceof Error ? err.message : 'VFX processing failed',
            completedAt: new Date(),
          })
          .catch(() => {});
      });

      return {
        jobId,
        status: 'queued',
        presets: validPresets,
        filterChain,
      };
    }),

  /**
   * Poll VFX job status.
   */
  vfxJobStatus: protectedProcedure
    .input(z.object({ jobId: z.string() }))
    .query(async ({ input }) => {
      const doc = await vfxJobsCol().doc(input.jobId).get();
      if (!doc.exists) {
        return { status: 'not_found' as const };
      }
      const data = doc.data()!;
      return {
        status: data.status as 'queued' | 'processing' | 'completed' | 'failed',
        outputVideoUrl: data.outputVideoUrl || null,
        presets: data.presets,
        error: data.error || null,
        createdAt: data.createdAt?.toDate?.() || new Date(data.createdAt),
        completedAt: data.completedAt?.toDate?.() || null,
      };
    }),

  /**
   * Save scene control data for a node to Firestore.
   * This persists camera, cast, VFX, style, mask, and keyframe settings.
   */
  saveNodeControls: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        nodeId: z.string(),
        controls: z.object({
          cameraPreset: z.string().nullable().optional(),
          cameraIntensity: z.enum(['subtle', 'standard', 'pronounced']).optional(),
          castMemberIds: z.array(z.string()).optional(),
          motionMaskHash: z.string().nullable().optional(),
          useSourceMask: z.boolean().optional(),
          startFrameFrom: z.string().nullable().optional(),
          endFrameTarget: z.string().nullable().optional(),
          vfxPresets: z.array(z.string()).optional(),
          stylePreset: z.string().nullable().optional(),
          styleInherits: z.boolean().optional(),
        }),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');

      const caller = ctx.user.address ?? ctx.user.uid;
      if (!(await isUniverseCollaborator(input.universeId, caller))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only universe collaborators can save scene controls',
        });
      }

      const docId = `${input.universeId}_${input.nodeId}`;
      await db
        .collection('nodeSceneControls')
        .doc(docId)
        .set(
          {
            universeId: input.universeId,
            nodeId: input.nodeId,
            ...input.controls,
            updatedBy: ctx.user.uid,
            updatedAt: new Date(),
          },
          { merge: true }
        );

      return { saved: true, docId };
    }),

  /**
   * Load scene control data for a node.
   */
  getNodeControls: publicProcedure
    .input(
      z.object({
        universeId: z.string(),
        nodeId: z.string(),
      })
    )
    .query(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');

      await assertUniverseReadable(input.universeId, ctx.user ?? null);

      const docId = `${input.universeId}_${input.nodeId}`;
      const doc = await db.collection('nodeSceneControls').doc(docId).get();

      if (!doc.exists) {
        return null;
      }

      return doc.data();
    }),

  /**
   * Load scene controls for all nodes in a universe (batch).
   */
  getUniverseNodeControls: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');

      await assertUniverseReadable(input.universeId, ctx.user ?? null);

      const snapshot = await db
        .collection('nodeSceneControls')
        .where('universeId', '==', input.universeId)
        .get();

      const controls: Record<string, any> = {};
      for (const doc of snapshot.docs) {
        const data = doc.data();
        controls[data.nodeId] = data;
      }

      return controls;
    }),
});

// ── VFX Processing — real ffmpeg pipeline ────────────────────────────
//
// Runs the composite inline in the server process. Same execFile-with-array-args
// pattern as services/video-thumbnail.ts (no shell, protocol-whitelist on
// ffmpeg). For higher throughput this is the obvious place to swap to a
// dedicated worker queue (Cloud Tasks / Bull) without touching the API surface.

async function processVfxJob(
  jobId: string,
  videoUrl: string,
  _presets: VfxPresetId[],
  filterChain: string
): Promise<void> {
  await vfxJobsCol().doc(jobId).update({ status: 'processing' });

  const { execFile } = await import('child_process');
  const { promisify } = await import('util');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { readFile, unlink, stat } = await import('fs/promises');
  const execFileAsync = promisify(execFile);

  const outPath = join(tmpdir(), `vfx-${jobId}.mp4`);
  let input: Awaited<ReturnType<typeof downloadMediaForFfmpeg>> | null = null;

  try {
    // Download through the SSRF-safe fetcher (allowlisted https host, public
    // pinned IP, no redirects, size cap); ffmpeg reads only the local copy.
    input = await downloadMediaForFfmpeg(videoUrl, { ext: '.mp4' });

    // `-vf <chain>` carries the composite; `-c:a copy` preserves the
    // original audio track without re-encoding.
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        ...FFMPEG_LOCAL_INPUT_ARGS,
        '-i',
        input.path,
        '-vf',
        filterChain,
        '-c:a',
        'copy',
        '-preset',
        'fast',
        '-movflags',
        '+faststart',
        outPath,
      ],
      { timeout: 5 * 60 * 1000 } // 5 min — 5-10s clip + chain shouldn't exceed
    );

    // Sanity check: ffmpeg can exit 0 with an empty file on certain errors.
    const stats = await stat(outPath);
    if (stats.size < 1024) {
      throw new Error(`ffmpeg produced suspiciously small file (${stats.size} bytes)`);
    }

    const buffer = await readFile(outPath);
    unlink(outPath).catch(() => {});

    const { getStorageManager } = await import('../../services/storage');
    const manager = getStorageManager();
    const manifest = await manager.upload(
      buffer,
      `vfx-${jobId}.mp4`,
      'video/mp4',
      'system' // uploader uid; vfxJobs already track the requesting user
    );
    const outputVideoUrl = manifest.uploads[0]?.url ?? null;

    if (!outputVideoUrl) {
      throw new Error('Storage upload succeeded but returned no URL');
    }

    await vfxJobsCol().doc(jobId).update({
      status: 'completed',
      outputVideoUrl,
      filterChain,
      completedAt: new Date(),
    });
  } catch (err) {
    unlink(outPath).catch(() => {});
    const msg = err instanceof Error ? err.message : 'VFX processing failed';
    console.error(`[VFX] Job ${jobId} ffmpeg/upload failed:`, msg);
    await vfxJobsCol().doc(jobId).update({
      status: 'failed',
      error: msg,
      completedAt: new Date(),
    });
  } finally {
    await input?.cleanup();
  }
}
