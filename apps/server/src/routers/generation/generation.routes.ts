/**
 * Unified Video Generation Router
 *
 * Supports Smart Auto routing and Manual model selection.
 * Persists generation records to Firestore for analytics.
 * Handles fallback logic and cost tracking.
 */
import {
  router,
  publicProcedure,
  protectedProcedure,
  adminProcedure,
  requirePermission,
} from '../../lib/trpc';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { assessKidsPrompt } from '../../lib/kids-safety';
import { applyVideoPreset, listSuperPresets, SUPER_PRESET_IDS } from '../../lib/super-presets';
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { falService } from '../../services/fal';
import { bytedanceService } from '../../services/bytedance';
import type { ByteDanceVideoOptions } from '../../services/bytedance';
import { getStorageManager } from '../../services/storage';
import { extractVideoThumbnail } from '../../services/video-thumbnail';
import { signWithProvenance } from '../../services/provenance';
import {
  routeModel,
  validateManualSelection,
  getModelById,
  getVisibleModels,
  getModelsForMode,
  GPU_PROVIDERS,
  getEnabledModels,
  VIDEO_MODELS,
  markProviderUnhealthy,
  markProviderHealthy,
} from '../../services/video-models';
import { trackQuests, trackModelUsage } from '../../services/quest-tracker';
import { FieldValue } from 'firebase-admin/firestore';
import { createAttachment } from '../media/media.handlers';
import { logFailedRefund } from '../../lib/refund-audit';
import type {
  VideoGenerationRecord,
  RoutingMode,
  RoutingReasonCode,
  VideoGenerationMode,
} from '../../services/video-models/types';
import {
  translateCameraPreset,
  applyStyleToPrompt,
  applyShotToPrompt,
  PROVIDER_CAPABILITIES,
  type CameraPresetId,
  type CameraIntensity,
  type StylePresetId,
  type ShotPresetId,
  type VfxPresetId,
} from '../../services/scene-controls';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { buildGenerationContext, resolveWikiReferences } from '../../services/wiki-context';
import { publishToGallery, buildGalleryDoc } from '../../lib/gallery-publish';
import { recordRemixAwareEventAsync } from '../../services/lineage';
import { reserveClientToken } from '../../lib/jobIdempotency';
import { enqueueWebhook, validateWebhookUrl } from '../../lib/webhooks';
import { withProviderRateLimit } from '../../lib/rate-limit';
import {
  budgetErrorToTrpc,
  isBudgetRefusal,
  reserveQueuedVideoBudget,
} from '../../lib/video-budget';
import type { CostProvider } from '../../services/cost-tracker';
import { priceForDuration } from '../../services/video-models/duration-pricing';
import {
  getByokProviderSet,
  computeModelUsability,
  NoKeyAvailableError,
} from '../../services/provider-keys';

/** VideoModelConfig.provider → CostProvider for the rate-limit gate. */
function videoCostProviderFor(p: string): CostProvider {
  switch (p) {
    case 'openai':
      return 'openai';
    case 'google':
      return 'gemini';
    case 'bytedance':
      return 'bytedance';
    case 'zai':
      return 'zai';
    case 'minimax':
      return 'minimax';
    case 'pollo':
      return 'pollo';
    case 'fal':
      return 'fal';
    default:
      return 'other';
  }
}

const generationsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('videoGenerations');
};
// Bound reads + sort in Firestore via the userId+createdAt index; secondary filters applied in memory to avoid extra composite indexes.
const HISTORY_READ_CAP = 500;
const modelOverridesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('modelOverrides');
};

// ── Zod Schemas ───────────────────────────────────────────────────────

const routingModeSchema = z.enum(['auto', 'manual']);
const generationModeSchema = z.enum(['text_to_video', 'image_to_video']);

export const generateInputSchema = z.object({
  prompt: z.string().min(1, 'Prompt is required'),
  /** Lineage id of the asset this generation remixes (Remix button). Verified server-side. */
  remixOf: z.string().min(1).max(128).optional(),
  imageUrl: z.string().url().optional(),
  mode: generationModeSchema,
  durationSec: z.number().min(1).max(20).default(5),
  resolution: z.string().default('720p'),
  aspectRatio: z.string().default('16:9'),
  audio: z.boolean().default(false),

  routingMode: routingModeSchema.default('auto'),
  selectedModelId: z.string().optional(),
  allowFallback: z.boolean().default(true),
  entityId: z.string().optional(),
  universeId: z.string().optional(),
  useWikiContext: z.boolean().default(true),

  // Model-specific optional params
  negativePrompt: z.string().optional(),
  motionStrength: z.number().min(1).max(255).optional(),
  cfgScale: z.number().min(0.1).max(2.0).optional(),
  enablePromptExpansion: z.boolean().optional(),

  // Routing preferences (for auto mode)
  qualityTarget: z.enum(['draft', 'standard', 'premium']).optional(),
  costBudget: z.enum(['low', 'medium', 'any']).optional(),
  latencyPreference: z.enum(['fast', 'balanced', 'quality']).optional(),

  // ── Scene Controls (Node Editor Expansion v1) ──────────────────────
  // Camera motion preset (Feature 2)
  cameraPreset: z.string().nullable().optional(),
  cameraIntensity: z.enum(['subtle', 'standard', 'pronounced']).optional(),

  // Cast / character identity conditioning (Feature 3)
  castMemberIds: z.array(z.string()).max(5).optional(),

  // Reference bundle (Feature 6 — Character Identity Lock + Multi-Reference Editing)
  /** Pull reference slots + locks from this entity (and its parent chain). */
  referenceBundleEntityId: z.string().optional(),
  /** Respect the entity's reference bundle. Defaults to true when the ID is set. */
  useReferenceBundle: z.boolean().default(true),

  // Motion mask (Feature 4)
  motionMaskUrl: z.string().url().optional(),

  // Keyframe handoff (Feature 5) — start frame from a previous node's output
  startFrameUrl: z.string().url().optional(),
  endFrameUrl: z.string().url().optional(),

  // Style preset (Feature 7)
  stylePreset: z.string().nullable().optional(),

  // Idempotency token — see docs/prd-mcp-integration.md §2.
  // When set, the same {ownerUid, clientToken} returns the existing jobId
  // within 24h instead of creating a new job. 16–128 chars, [A-Za-z0-9_-].
  clientToken: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/, 'clientToken must match [A-Za-z0-9_-]{16,128}')
    .optional(),

  // Webhook delivery — signed POST fires on terminal job state transition.
  // See docs/prd-mcp-integration.md §2 and apps/server/src/lib/webhooks.ts.
  webhookUrl: z.string().url().max(2000).optional(),

  /** Curated genre preset. Omitted fields take the preset; explicit fields win. */
  preset: z.enum(SUPER_PRESET_IDS).optional(),
  /** kids forces the stricter prompt gate. The kids-stories preset sets this itself. */
  safetyProfile: z.enum(['standard', 'kids']).optional(),
});

// ── Helpers ───────────────────────────────────────────────────────────

function buildFalInput(
  model: ReturnType<typeof getModelById>,
  input: z.infer<typeof generateInputSchema>
) {
  if (!model) throw new Error('Model not found');

  // Map resolution string to the union type expected by FalVideoGenerationOptions
  const resolution = (
    ['720p', '1080p', 'auto'].includes(input.resolution) ? input.resolution : undefined
  ) as '720p' | '1080p' | 'auto' | undefined;

  return {
    prompt: input.prompt,
    model: model.falModelId as any,
    imageUrl: input.imageUrl,
    duration: input.durationSec,
    aspectRatio: input.aspectRatio,
    resolution,
    negativePrompt: input.negativePrompt,
    motionStrength: input.motionStrength,
    cfgScale: input.cfgScale,
    enablePromptExpansion: input.enablePromptExpansion,
    generateAudio: input.audio && model.supportsAudio ? true : undefined,
  };
}

/** Build input for ByteDance ModelArk direct API */
function buildByteDanceInput(
  model: ReturnType<typeof getModelById>,
  input: z.infer<typeof generateInputSchema>,
  resolvedCastUrls?: string[]
): ByteDanceVideoOptions {
  if (!model) throw new Error('Model not found');

  // Determine mode based on model ID suffix and input
  let mode: ByteDanceVideoOptions['mode'] = 'text_to_video';
  if (model.id.includes('-ref') || (resolvedCastUrls && resolvedCastUrls.length > 0)) {
    mode = 'reference_to_video';
  } else if (model.id.includes('-i2v') || input.imageUrl) {
    mode = 'image_to_video';
  }

  const opts: ByteDanceVideoOptions = {
    prompt: input.prompt,
    model: model.bytedanceModelId || 'seedance-2.0',
    mode,
    imageUrl: input.imageUrl,
    duration: input.durationSec,
    aspectRatio: input.aspectRatio,
    resolution: input.resolution === '1080p' ? '720p' : input.resolution || '720p',
    audio: input.audio && model.supportsAudio ? true : undefined,
    negativePrompt: input.negativePrompt,
    seed: undefined,
  };

  // Scene Controls: Camera preset → native ByteDance camera params
  if (input.cameraPreset) {
    const cameraResult = translateCameraPreset(
      'bytedance',
      input.cameraPreset as CameraPresetId,
      (input.cameraIntensity as CameraIntensity) || 'standard'
    );
    // Merge structured camera params into the options
    // ByteDance passes these as top-level body params
    Object.assign(opts, cameraResult.providerParams);
  }

  // Scene Controls: Cast reference images → reference_to_video mode
  if (resolvedCastUrls && resolvedCastUrls.length > 0) {
    opts.referenceImages = resolvedCastUrls.map((url) => ({ url, role: 'subject' as const }));
  }

  // Scene Controls: End frame URL for keyframe handoff
  if (input.endFrameUrl) {
    opts.endImageUrl = input.endFrameUrl;
  }

  return opts;
}

/** Dispatch video generation to the correct provider */
export async function dispatchGeneration(
  model: NonNullable<ReturnType<typeof getModelById>>,
  input: z.infer<typeof generateInputSchema>,
  resolvedCastUrls?: string[],
  callerUid?: string,
  callerSignal?: AbortSignal
): Promise<{ id: string; status: string; videoUrl?: string; error?: string }> {
  // Per-call cost ceiling — refuse a $25 4k Sora-pro call if
  // MAX_VIDEO_CALL_USD is set to $10. Throws CostCeilingExceededError.
  {
    const { assertCostCeiling } = await import('../../services/cost-tracker');
    assertCostCeiling('video_gen', model.providerCostUsd);
  }

  // Per-provider concurrency gate — wraps the entire branch so Sora's
  // 10-min poll loop counts against the OpenAI semaphore for its full life.
  const costProvider = videoCostProviderFor(model.provider);
  const run = () =>
    withProviderRateLimit(costProvider, () =>
      dispatchGenerationInner(model, input, resolvedCastUrls, callerUid, callerSignal)
    );

  // Free/local models (ComfyUI) cost nothing — nothing to reserve or cap.
  if (!(model.providerCostUsd > 0)) return run();

  // Kill-switch + HARD daily-cap reservation. Booked before the call and
  // released once its cost is recorded (inside `dispatchGenerationInner`), so
  // a burst of concurrent generations can't all slip under a cap that none of
  // them has consumed yet, and one call can't exceed the remaining budget.
  const { withSpendHold } = await import('../../services/cost-tracker');
  try {
    return await withSpendHold(
      { provider: costProvider, estimatedUsd: model.providerCostUsd },
      run
    );
  } catch (err) {
    // Surface budget/kill-switch refusals as 4xx, not a generic 500.
    throw (await budgetErrorToTrpc(err)) ?? err;
  }
}

async function dispatchGenerationInner(
  model: NonNullable<ReturnType<typeof getModelById>>,
  input: z.infer<typeof generateInputSchema>,
  resolvedCastUrls?: string[],
  callerUid?: string,
  callerSignal?: AbortSignal
): Promise<{ id: string; status: string; videoUrl?: string; error?: string }> {
  // ── Scene Controls: Apply style preset to prompt ────────────────
  if (input.stylePreset) {
    input.prompt = applyStyleToPrompt(input.prompt, input.stylePreset as StylePresetId);
  }

  // ── Scene Controls: Apply camera as prompt suffix ──
  // ByteDance gets native camera params (buildByteDanceOptions) and an empty
  // suffix for plain moves; trick shots return a suffix for every provider.
  if (input.cameraPreset) {
    const cameraResult = translateCameraPreset(
      model.provider,
      input.cameraPreset as CameraPresetId,
      (input.cameraIntensity as CameraIntensity) || 'standard'
    );
    if (cameraResult.promptSuffix) {
      input.prompt = `${input.prompt}, ${cameraResult.promptSuffix}`;
    }
  }

  // ── Scene Controls: Start frame as image input for keyframe handoff ──
  if (input.startFrameUrl && !input.imageUrl) {
    input.imageUrl = input.startFrameUrl;
    // Switch to image_to_video mode for seamless frame continuity
    (input as any).mode = 'image_to_video';
  }

  // ── Scene Controls: Cast reference images as prompt description for non-identity providers ──
  // Pollo models with a Reference To Video variant take the cast as `refs`
  // (see pollo-dispatch.ts), so don't burn the first cast image as a frame.
  const takesPolloRefs = model.provider === 'pollo' && Boolean(model.polloOptions?.refs);
  if (
    resolvedCastUrls &&
    resolvedCastUrls.length > 0 &&
    model.provider !== 'bytedance' &&
    !takesPolloRefs
  ) {
    // For FAL and other providers without identity conditioning, we'll pass
    // the first reference image as the input image for I2V mode if not already set
    if (!input.imageUrl && resolvedCastUrls[0]) {
      input.imageUrl = resolvedCastUrls[0];
      (input as any).mode = 'image_to_video';
    }
  }

  if (model.provider === 'bytedance') {
    const bdInput = buildByteDanceInput(model, input, resolvedCastUrls);
    // BYOK: if the caller has a stored ByteDance key, route their gen calls
    // through it so they spend their own ModelArk credits — not the platform's.
    if (callerUid) {
      const { resolveProviderKey } = await import('../../lib/byok');
      const userKey = await resolveProviderKey(callerUid, 'bytedance');
      if (userKey) bdInput.apiKey = userKey;
    }
    const bdResult = await bytedanceService.generateVideo(bdInput);
    if (bdResult.videoUrl && !bdResult.error && bdResult.status !== 'failed') {
      await recordSyncVideoCost('bytedance', model, bdResult.id);
    }
    return bdResult;
  }

  if (model.provider === 'openai') {
    // Sora 2 / Sora 2 Pro — async task with polling.
    const { resolveProviderKey } = await import('../../lib/byok');
    const { openAIService } = await import('../../services/openai');
    const userKey = callerUid ? await resolveProviderKey(callerUid, 'openai') : undefined;
    if (!userKey) {
      return {
        id: '',
        status: 'failed',
        error: 'OPENAI_API_KEY is not configured — set one in /settings/api-keys',
      };
    }
    try {
      // Image-to-video: Sora 2's JSON Videos API does NOT accept https URLs
      // for image references. Upload the reference frame to `/v1/files` and
      // pass the returned id as `input_reference`. Falls back to text-to-video
      // if the upload fails — better to ship a clip than 5xx the whole call.
      const refImageUrl = input.imageUrl ?? (resolvedCastUrls && resolvedCastUrls[0]) ?? undefined;
      let inputReferenceFileId: string | undefined;
      if (refImageUrl) {
        try {
          inputReferenceFileId = await openAIService.uploadImageReferenceForSora({
            apiKey: userKey,
            imageUrl: refImageUrl,
          });
        } catch (err) {
          console.warn(
            '[sora] uploadImageReferenceForSora failed; falling back to text-to-video:',
            err instanceof Error ? err.message : err
          );
        }
      }
      const task = await openAIService.createSoraTask({
        apiKey: userKey,
        model: (model.openaiModelId as 'sora-2' | 'sora-2-pro') || 'sora-2',
        prompt: input.prompt,
        durationSec: input.durationSec ?? 8,
        resolution: input.resolution === '1080p' ? '1080p' : '720p',
        // Sora 2 only accepts 16:9 / 9:16 — coerce anything else (1:1, 4:3, etc)
        // to 16:9 instead of force-casting and getting a 400.
        aspectRatio: input.aspectRatio === '9:16' ? '9:16' : '16:9',
        inputReferenceFileId,
      });
      // Poll up to ~10 minutes — Sora-2-Pro can take several minutes per clip.
      // The sleep + the inner fetch both react to `callerSignal` so a dropped
      // tRPC request abandons the poll instead of pinning a worker for 10 min.
      const { abortableSleep } = await import('../../lib/abortable-sleep');
      const maxAttempts = 60;
      const intervalMs = 10_000;
      let current = task;
      for (let i = 0; i < maxAttempts; i++) {
        if (current.status === 'completed' || current.status === 'failed') break;
        await abortableSleep(intervalMs, callerSignal);
        current = await openAIService.getSoraTask(task.id, userKey, callerSignal);
      }
      // Polling exhaustion → explicit failed so downstream doesn't persist
      // an empty videoUrl with status=in_progress as "completed".
      if (current.status !== 'completed' && current.status !== 'failed') {
        return {
          id: current.id,
          status: 'failed',
          videoUrl: undefined,
          error: `Sora polling timed out after ${(maxAttempts * intervalMs) / 1000}s`,
        };
      }
      // Record platform-side cost in the ledger on completion. The
      // existing generation doc carries `providerCostUsd` for user-facing
      // accounting; this separate call powers admin dashboards + caps.
      if (current.status === 'completed') {
        const { recordProviderCost } = await import('../../services/cost-tracker');
        await recordProviderCost({
          provider: 'openai',
          model: model.id,
          kind: 'video_gen',
          costUsd: model.providerCostUsd,
          extra: {
            durationSec: input.durationSec ?? 8,
            resolution: input.resolution ?? '720p',
            taskId: current.id,
          },
        }).catch((err) =>
          console.warn('[sora] recordProviderCost failed:', (err as Error).message)
        );
      }
      return {
        id: current.id,
        status: current.status,
        videoUrl: current.videoUrl,
        error: current.error,
      };
    } catch (err) {
      return {
        id: '',
        status: 'failed',
        error: err instanceof Error ? err.message : 'OpenAI Sora API error',
      };
    }
  }

  if (model.provider === 'google') {
    // Veo 2 / 3 / 3.1 — async predict-long-running with polling. On a 429
    // quota error, dispatchGoogleVeo automatically walks down to the next
    // enabled Google-Direct Veo tier before giving up (stays within the
    // `google` provider — see google-veo-dispatch.ts).
    const { resolveProviderKey } = await import('../../lib/byok');
    const { dispatchGoogleVeo } = await import('../../services/video-models/google-veo-dispatch');
    const userKey = callerUid ? await resolveProviderKey(callerUid, 'google') : undefined;
    if (!userKey) {
      return {
        id: '',
        status: 'failed',
        error: 'GOOGLE_API_KEY is not configured — set one in /settings/api-keys',
      };
    }
    try {
      const result = await dispatchGoogleVeo(
        model,
        {
          prompt: input.prompt,
          imageUrl: input.imageUrl ?? (resolvedCastUrls && resolvedCastUrls[0]) ?? undefined,
          durationSec: input.durationSec,
          resolution: input.resolution as '720p' | '1080p' | '4k' | undefined,
          aspectRatio: input.aspectRatio === '9:16' ? '9:16' : '16:9',
          audio: input.audio,
          mode: input.mode as 'text_to_video' | 'image_to_video',
          signal: callerSignal,
        },
        userKey
      );
      if (result.status === 'completed') {
        const { recordProviderCost } = await import('../../services/cost-tracker');
        await recordProviderCost({
          provider: 'gemini',
          model: result.modelUsed,
          kind: 'video_gen',
          costUsd: model.providerCostUsd,
          extra: {
            taskName: result.name ?? null,
            wasFallback: result.wasFallback,
          },
        }).catch((err) => console.warn('[veo] recordProviderCost failed:', (err as Error).message));
      }
      if (result.wasFallback) {
        console.warn(
          `[veo] ${model.id} was quota-exhausted — completed on Google fallback tier ${result.modelUsed} instead`
        );
      }
      return {
        id: result.name ?? '',
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
      };
    } catch (err) {
      return {
        id: '',
        status: 'failed',
        error: err instanceof Error ? err.message : 'Gemini Veo API error',
      };
    }
  }

  if (model.provider === 'zai') {
    // Z.AI / Zhipu — CogVideoX-3 + Vidu Q1.
    const { zaiService } = await import('../../services/zai');
    const { resolveProviderKey } = await import('../../lib/byok');
    const userKey = callerUid ? await resolveProviderKey(callerUid, 'zai') : undefined;
    const result = await zaiService.generateVideo({
      apiKey: userKey,
      prompt: input.prompt,
      // Fall back to the I2V variant when an input image is supplied (the
      // service picks the same default, but we surface it explicitly here
      // for traceability in the routing logs).
      model:
        model.zaiModelId ||
        (input.imageUrl || resolvedCastUrls?.[0] ? 'viduq1-image' : 'viduq1-text'),
      imageUrl: input.imageUrl ?? (resolvedCastUrls && resolvedCastUrls[0]) ?? undefined,
      duration: input.durationSec,
      quality: input.resolution === '1080p' ? '1080p' : '720p',
      aspectRatio: (input.aspectRatio as '16:9' | '9:16' | '1:1' | undefined) ?? '16:9',
      withAudio: model.supportsAudio && input.audio,
      userId: callerUid,
    });
    if (result.status === 'completed') {
      const { recordProviderCost } = await import('../../services/cost-tracker');
      await recordProviderCost({
        provider: 'zai',
        model: model.id,
        kind: 'video_gen',
        costUsd: model.providerCostUsd,
        extra: {
          durationSec: input.durationSec ?? 5,
          resolution: input.resolution === '1080p' ? '1080p' : '720p',
          taskId: result.id,
        },
      }).catch((err) => console.warn('[zai] recordProviderCost failed:', (err as Error).message));
    }
    return {
      id: result.id,
      status: result.status,
      videoUrl: result.videoUrl,
      error: result.error,
    };
  }

  if (model.provider === 'minimax') {
    // MiniMax Hailuo direct integration — calls api.minimax.io REST.
    // Platform key only for v1 (BYOK can be added later via resolveProviderKey).
    const { minimaxService } = await import('../../services/minimax');
    const result = await minimaxService.generateVideo({
      model: model.minimaxModelId || 'MiniMax-Hailuo-02',
      prompt: input.prompt,
      firstFrameImageUrl: input.imageUrl ?? (resolvedCastUrls && resolvedCastUrls[0]) ?? undefined,
      duration: input.durationSec,
      resolution: input.resolution === '1080p' ? '1080P' : '768P',
    });
    if (result.status === 'completed') {
      const { recordProviderCost } = await import('../../services/cost-tracker');
      await recordProviderCost({
        provider: 'minimax',
        model: model.id,
        kind: 'video_gen',
        costUsd: model.providerCostUsd,
        extra: {
          durationSec: input.durationSec ?? 6,
          resolution: input.resolution === '1080p' ? '1080P' : '768P',
          taskId: result.id,
        },
      }).catch((err) =>
        console.warn('[minimax] recordProviderCost failed:', (err as Error).message)
      );
    }
    return {
      id: result.id,
      status: result.status,
      videoUrl: result.videoUrl,
      error: result.error,
    };
  }

  if (model.provider === 'pollo') {
    // Pollo.ai: one BYOK key covers Pollo, Kling, Veo, Seedance, Hailuo, Vidu,
    // PixVerse, Wan, Happy Horse and MAGI. See services/video-models/pollo-dispatch.ts.
    const { resolveProviderKey } = await import('../../lib/byok');
    const { dispatchPollo } = await import('../../services/video-models/pollo-dispatch');
    const userKey = callerUid ? await resolveProviderKey(callerUid, 'pollo') : undefined;
    return dispatchPollo(
      model,
      {
        prompt: input.prompt,
        imageUrl: input.imageUrl,
        endImageUrl: input.endFrameUrl,
        referenceImageUrls: resolvedCastUrls,
        durationSec: input.durationSec,
        resolution: input.resolution,
        aspectRatio: input.aspectRatio,
        audio: input.audio,
        negativePrompt: input.negativePrompt,
        signal: callerSignal,
      },
      userKey
    );
  }

  if (model.provider === 'gpu-community') {
    // Paid jobs only go through generation.generate, which prices and holds them.
    return { id: '', status: 'failed', error: 'Shared GPUs only work from the video generator.' };
  }

  if (model.provider === 'comfyui') {
    const { gpuStore, runGpuGenerationInline, localComfyConfigured, GPU_OFFLINE_MESSAGE } =
      await import('../../services/gpu-agent');
    if (callerUid && (await gpuStore().hasOnlineAgent(callerUid))) {
      return runGpuGenerationInline(callerUid, input, resolvedCastUrls);
    }
    if (!localComfyConfigured()) {
      return { id: '', status: 'failed', error: GPU_OFFLINE_MESSAGE };
    }
    // Local, self-hosted ComfyUI — $0 inference on the operator's own GPU.
    // No API key, no provider-cost ledger entry (it's free). The returned
    // videoUrl points at the local /view endpoint; persistVideoToStorage
    // fetches it server-side and pins it to IPFS like any other clip.
    const { comfyUIService } = await import('../../services/comfyui');
    const { comfyDimensions } = await import('../../services/gpu-agent');
    const [width, height] = comfyDimensions(input.resolution, input.aspectRatio);
    const result = await comfyUIService.generateVideo({
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      imageUrl: input.imageUrl ?? (resolvedCastUrls && resolvedCastUrls[0]) ?? undefined,
      mode: input.imageUrl || resolvedCastUrls?.[0] ? 'image_to_video' : 'text_to_video',
      durationSec: input.durationSec,
      fps: 24, // Wan 2.2 renders at 24fps (matches CreateVideo node)
      width,
      height,
    });
    return {
      id: result.id,
      status: result.status,
      videoUrl: result.videoUrl,
      error: result.error,
    };
  }

  // Default: FAL
  const falInput = buildFalInput(model, input);
  const { resolveProviderKey } = await import('../../lib/byok');
  const apiKey = await resolveProviderKey(callerUid, 'fal');
  const falResult = await falService.generateVideo({ ...falInput, apiKey });
  if (falResult.videoUrl && !falResult.error && falResult.status !== 'failed') {
    await recordSyncVideoCost('fal', model, falResult.id);
  }
  return falResult;
}

/**
 * Ledger entry for a video finished on the synchronous path. The queue worker
 * records its own (generation.worker.ts); FAL/ByteDance inline runs used to
 * record nothing, so their spend never counted toward any daily cap.
 */
async function recordSyncVideoCost(
  provider: 'fal' | 'bytedance',
  model: NonNullable<ReturnType<typeof getModelById>>,
  taskId: string
): Promise<void> {
  const { recordProviderCost } = await import('../../services/cost-tracker');
  await recordProviderCost({
    provider,
    model: model.id,
    kind: 'video_gen',
    costUsd: model.providerCostUsd,
    extra: { taskId, path: 'inline' },
  });
}

export async function saveGenerationRecord(record: VideoGenerationRecord): Promise<void> {
  await generationsCol()
    .doc(record.id)
    .set({
      ...record,
      createdAt: record.createdAt,
      completedAt: record.completedAt || null,
    });
}

// ── Auto-attach helper ───────────────────────────────────────────────

async function autoAttachVideo(opts: {
  creator: string;
  entityId: string | undefined;
  generationId: string;
  videoUrl: string;
  prompt: string;
}) {
  if (!opts.entityId) return;

  let targetName = '';
  try {
    const entityDoc = await db.collection('entities').doc(opts.entityId).get();
    if (!entityDoc.exists) return;
    // Verify the caller owns this entity before attaching
    if (entityDoc.data()?.creator !== opts.creator) return;
    targetName = entityDoc.data()?.name ?? '';
  } catch {
    // Best-effort
  }

  try {
    await createAttachment(opts.creator, {
      contentHash: `gen:${opts.generationId}:video`,
      originalFilename: `generation-${opts.generationId}.mp4`,
      mimeType: 'video/mp4',
      size: 0,
      url: opts.videoUrl,
      targetType: 'entity',
      targetId: opts.entityId,
      targetName,
      category: 'video',
      label: opts.prompt.slice(0, 80),
      generationId: opts.generationId,
    });
  } catch (err) {
    console.error('Failed to auto-attach video:', err);
  }
}

// ── Auto-publish video to gallery ────────────────────────────────────

async function autoPublishVideoToGallery(opts: {
  creatorUid: string;
  videoUrl: string;
  prompt: string;
  model: string;
  universeId?: string;
  generationId: string;
  thumbnailUrl?: string;
  /** For image-to-video paths — the user's reference image becomes the lineage
   *  parent so the gallery can render "derived from <image>". Undefined for T2V. */
  sourceImageUrl?: string;
  sourceVideoGenerationId?: string;
}): Promise<void> {
  // Prefer the permanent IPFS URL if the async persist already completed —
  // avoids a race where the gallery keeps an ephemeral URL forever.
  let mediaUrl = opts.videoUrl;
  try {
    const genDoc = await generationsCol().doc(opts.generationId).get();
    const permanent = genDoc.data()?.permanentVideoUrl;
    if (permanent) mediaUrl = permanent;
  } catch {
    // Fallback to ephemeral URL — persistVideoToStorage will rewrite the
    // content doc's mediaUrl once it finishes.
  }

  const thumbnailUrl =
    opts.thumbnailUrl || (await extractVideoThumbnail(mediaUrl, opts.generationId));
  await publishToGallery({
    creatorUid: opts.creatorUid,
    mediaUrl,
    thumbnailUrl,
    mediaType: 'ai-video',
    title: opts.prompt.slice(0, 100) || 'Generated Video',
    description: opts.prompt,
    universeId: opts.universeId ?? null,
    generationId: opts.generationId,
    generationModel: opts.model,
    sourceImageUrl: opts.sourceImageUrl ?? null,
    sourceVideoGenerationId: opts.sourceVideoGenerationId ?? null,
  });
}

// Google's Gemini Files API (Google-direct Veo) scopes downloads to the API
// key that created them — a bare browser request (no way to attach a custom
// header from a <video src>) always 403s. Any code path that might hand a
// videoUrl to the client must mirror it to permanent storage first when this
// is true. Duplicated as a tiny inline check in a couple of other services
// (gemini-client.ts, worker, storage/types.ts) — kept local here rather than
// shared since it's a one-line hostname test.
function isGeminiFilesUrl(url: string): boolean {
  try {
    return new URL(url).hostname === 'generativelanguage.googleapis.com';
  } catch {
    return false;
  }
}

// ── Persist video to permanent storage ───────────────────────────────
//
// Returns the permanent URL on success, or undefined on failure (in which
// case the generation is flagged via markRehostNeeded for the rehost
// sweeper). Callers with a non-auth-gated provider URL can fire this and
// forget it; callers holding a Gemini Files URL must await it — see
// isGeminiFilesUrl above — since the raw URL 403s for the client.

async function persistVideoToStorage(opts: {
  generationId: string;
  videoUrl: string;
  userId: string;
  modelId?: string;
  prompt?: string;
}): Promise<string | undefined> {
  try {
    const manager = getStorageManager();
    const filename = `generation-${opts.generationId}.mp4`;
    console.log(`[persist] Uploading ${filename} to permanent storage...`);

    // Fetch the video, sign with C2PA provenance, then upload. Attach the
    // Gemini Files auth header or this 401s and the video is lost once
    // Google's copy expires (see markRehostNeeded below).
    // The file was created with the user's own (BYOK) key, so only it can read it.
    const isGeminiFilesHost = isGeminiFilesUrl(opts.videoUrl);
    const { resolveProviderKey } = await import('../../lib/byok');
    const filesKey = isGeminiFilesHost
      ? await resolveProviderKey(opts.userId, 'google')
      : undefined;
    const response = await fetch(opts.videoUrl, {
      headers: filesKey ? { 'x-goog-api-key': filesKey } : undefined,
    });
    if (!response.ok) {
      throw new Error(`Source fetch failed: ${response.status} ${response.statusText}`);
    }
    const arrayBuf = await response.arrayBuffer();
    let videoBuffer: Buffer = Buffer.from(new Uint8Array(arrayBuf));

    // Sign with C2PA content provenance metadata
    videoBuffer = await signWithProvenance(videoBuffer, filename, {
      model: opts.modelId || 'unknown',
      prompt: opts.prompt,
      generatedAt: new Date().toISOString(),
      mimeType: 'video/mp4',
    });

    const manifest = await manager.upload(videoBuffer, filename, 'video/mp4', opts.userId);
    const permanentUrl = manifest.uploads[0]?.url;

    if (permanentUrl) {
      // Update the generation record with the permanent URL
      await generationsCol().doc(opts.generationId).update({
        permanentVideoUrl: permanentUrl,
        storageContentHash: manifest.contentHash,
        storagePersisted: true,
      });

      // Also update any media attachment that references this generation
      const attachments = await db
        .collection('mediaAttachments')
        .where('generationId', '==', opts.generationId)
        .limit(5)
        .get();

      for (const doc of attachments.docs) {
        await doc.ref.update({ url: permanentUrl, contentHash: manifest.contentHash });
      }

      // Update gallery content documents that reference this generation
      const contentDocs = await db
        .collection('content')
        .where('generationId', '==', opts.generationId)
        .limit(5)
        .get();

      for (const doc of contentDocs.docs) {
        await doc.ref.update({ mediaUrl: permanentUrl });
      }

      // Update any off-chain timeline nodes (fun-mode universes) referencing
      // this generation's ephemeral URL — so the universe page shows the
      // permanent URL once the async persist completes.
      const offChainNodes = await db
        .collection('offChainNodes')
        .where('videoUrl', '==', opts.videoUrl)
        .limit(10)
        .get();

      for (const doc of offChainNodes.docs) {
        await doc.ref.update({ videoUrl: permanentUrl, contentHash: manifest.contentHash });
      }

      console.log(`[persist] ${filename} saved permanently: ${permanentUrl}`);
      return permanentUrl;
    }
    await markRehostNeeded(opts.generationId, 'upload returned no url');
    return undefined;
  } catch (err) {
    // Non-fatal for the request — but the asset is now on a countdown. The
    // provider URL still works "for now"; once its signature lapses the bytes
    // are unrecoverable, so this must leave a trace something can act on.
    console.error(`[persist] Failed to persist video ${opts.generationId}:`, err);
    await markRehostNeeded(opts.generationId, err instanceof Error ? err.message : 'unknown');
    return undefined;
  }
}

/**
 * Resolves the URL that's safe to hand to the client. Gemini Files URLs
 * (Google-direct Veo) are key-scoped and 403 for a bare browser request, so
 * those are mirrored to permanent storage synchronously — the caller awaits
 * this before writing videoUrl anywhere the client can see it. Every other
 * provider URL is directly playable, so persistVideoToStorage still runs for
 * them (so the gallery/attachments eventually get the permanent URL) but
 * fire-and-forget, same as before — no need to hold up the response.
 */
async function resolveClientVideoUrl(opts: {
  generationId: string;
  videoUrl: string;
  userId: string;
  modelId?: string;
  prompt?: string;
}): Promise<string> {
  if (!isGeminiFilesUrl(opts.videoUrl)) {
    persistVideoToStorage(opts).catch(() => {});
    return opts.videoUrl;
  }
  const permanentUrl = await persistVideoToStorage(opts);
  return permanentUrl ?? opts.videoUrl;
}

/**
 * Flag a generation whose permanent-storage upload failed, so the rehost
 * sweeper (`scripts/backfill-ephemeral-generations.ts`) can retry it while the
 * provider URL is still live. Silently swallowing the failure is what let 73
 * videos expire unnoticed.
 */
async function markRehostNeeded(generationId: string, reason: string) {
  try {
    await generationsCol()
      .doc(generationId)
      .update({
        storagePersisted: false,
        needsRehost: true,
        rehostFailedAt: new Date(),
        rehostFailureReason: reason.slice(0, 500),
      });
  } catch (err) {
    console.error(`[persist] could not flag ${generationId} for rehost:`, err);
  }
}

// ── Legacy FAL compat helpers ────────────────────────────────────────

const LEGACY_CREDIT_COSTS = { image: 3, video: 13, character: 8, edit: 3 } as const;

/** Deduct credits from user balance. Throws if insufficient. */
async function deductCredits(uid: string, _cost: number, _generationType: string): Promise<void> {
  // Credits/points retired — generation is BYOK. Kill switch only.
  const { assertGenerationAllowed } = await import('../../lib/generation-guards');
  await assertGenerationAllowed(uid, 0);
}

/** Credits/points retired — nothing to refund. */
async function refundCredits(_uid: string, _cost: number): Promise<void> {
  // no-op
}

const videoGenerationsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('videoGenerations');
};

/** Fire-and-forget save for legacy routes — never blocks the response */
function saveLegacyVideoRecord(record: Record<string, any>) {
  try {
    videoGenerationsCol()
      .doc(record.id)
      .set(record)
      .catch((err: any) =>
        console.error('Failed to save legacy video generation record:', err.message)
      );
  } catch {
    // db not configured — skip silently
  }
}

// ── Per-user generation throttle (in-memory, complements IP rate limiter) ──

const lastGenerationByUser = new Map<string, number>();

/** Enforce a minimum interval between generations per user address. */
function checkUserThrottle(userId: string, minIntervalMs = 2_000): void {
  const now = Date.now();
  const last = lastGenerationByUser.get(userId);
  if (last && now - last < minIntervalMs) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: `Please wait ${Math.ceil((minIntervalMs - (now - last)) / 1000)}s before generating again.`,
    });
  }
  lastGenerationByUser.set(userId, now);
}

// Evict stale entries every 5 minutes to prevent unbounded growth
setInterval(() => {
  const cutoff = Date.now() - 60_000;
  for (const [key, ts] of lastGenerationByUser) {
    if (ts < cutoff) lastGenerationByUser.delete(key);
  }
}, 5 * 60_000);

/**
 * Snap a requested duration to the model's nearest supported value. Veo only
 * accepts a fixed set (e.g. [4, 6, 8]); the UIs offer 3/5/8/10s, so we coerce
 * rather than let the provider API reject the request.
 */
function snapToSupportedDuration(want: number | undefined, supported?: number[]): number {
  const opts = supported && supported.length ? supported : [8];
  const target = want ?? opts[opts.length - 1];
  return opts.reduce(
    (best, d) => (Math.abs(d - target) < Math.abs(best - target) ? d : best),
    opts[0]
  );
}

// ── Router ────────────────────────────────────────────────────────────

export const generationRouter = router({
  /** Curated genre presets (UGC, kids stories, anime, sci-fi) and their model bundles. */
  listPresets: publicProcedure.query(() => listSuperPresets()),

  /**
   * List available models for the client UI.
   * Returns models filtered by generation mode with metadata for display.
   */
  listModels: publicProcedure
    .input(
      z
        .object({
          mode: generationModeSchema.optional(),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      // Check for admin overrides in Firestore
      const overrides = new Map<string, { isEnabled: boolean; isVisibleToUsers: boolean }>();
      try {
        const snapshot = await modelOverridesCol().get();
        snapshot.docs.forEach((doc) => {
          overrides.set(doc.id, doc.data() as any);
        });
      } catch {
        // Overrides not configured yet — use defaults
      }

      let models = getVisibleModels();

      // Apply overrides
      models = models
        .map((m) => {
          const override = overrides.get(m.id);
          if (override) {
            return {
              ...m,
              isEnabled: override.isEnabled ?? m.isEnabled,
              isVisibleToUsers: override.isVisibleToUsers ?? m.isVisibleToUsers,
            };
          }
          return m;
        })
        .filter((m) => m.isEnabled && m.isVisibleToUsers);

      // Filter by mode if specified
      if (input?.mode) {
        models = models.filter((m) => m.mode.includes(input.mode!));
      }

      const byokProviders = await getByokProviderSet(ctx.user?.uid);

      return models.map((m) => ({
        id: m.id,
        provider: m.provider,
        displayName: m.displayName,
        shortDescription: m.shortDescription,
        mode: m.mode,
        qualityTier: m.qualityTier,
        speedTier: m.speedTier,
        priceTier: m.priceTier,
        supportsAudio: m.supportsAudio,
        supports1080p: m.supports1080p,
        maxDurationSec: m.maxDurationSec,
        supportedDurations: m.supportedDurations,
        supportedAspectRatios: m.supportedAspectRatios,
        creditCost: m.creditCost,
        fiatPriceUsd: m.fiatPriceUsd,
        loarPriceUsd: m.loarPriceUsd,
        tags: m.tags,
        bestFor: m.bestFor,
        ...computeModelUsability(m.provider, byokProviders),
      }));
    }),

  /**
   * Get cost estimate before generation (pre-flight).
   */
  estimateCost: publicProcedure
    .input(
      z.object({
        routingMode: routingModeSchema.default('auto'),
        selectedModelId: z.string().optional(),
        mode: generationModeSchema,
        durationSec: z.number().default(5),
        resolution: z.string().default('720p'),
        audio: z.boolean().default(false),
        qualityTarget: z.enum(['draft', 'standard', 'premium']).optional(),
        costBudget: z.enum(['low', 'medium', 'any']).optional(),
        latencyPreference: z.enum(['fast', 'balanced', 'quality']).optional(),
      })
    )
    .query(({ input }) => {
      if (input.routingMode === 'manual' && input.selectedModelId) {
        const model = getModelById(input.selectedModelId);
        if (!model)
          return {
            credits: 0,
            fiatPriceUsd: 0,
            loarPriceUsd: 0,
            modelName: 'Unknown',
            priceTier: undefined as string | undefined,
          };
        const price = priceForDuration(model, input.durationSec);
        return {
          credits: price.creditCost,
          fiatPriceUsd: price.fiatPriceUsd,
          loarPriceUsd: price.loarPriceUsd,
          providerCostUsd: price.providerCostUsd,
          fiatMarginUsd: price.fiatPriceUsd - price.providerCostUsd,
          loarMarginUsd: price.loarPriceUsd - price.providerCostUsd,
          modelName: model.displayName,
          priceTier: model.priceTier,
          qualityTier: model.qualityTier,
        };
      }

      // Auto mode — run router to estimate
      const decision = routeModel({
        mode: input.mode,
        durationSec: input.durationSec,
        resolution: input.resolution,
        audio: input.audio,
        qualityTarget: input.qualityTarget,
        costBudget: input.costBudget,
        latencyPreference: input.latencyPreference,
      });

      const model = getModelById(decision.chosenModelId);
      return {
        credits: decision.creditCost,
        fiatPriceUsd: decision.fiatPriceUsd,
        loarPriceUsd: decision.loarPriceUsd,
        providerCostUsd: decision.providerCostUsd,
        fiatMarginUsd: decision.fiatPriceUsd - decision.providerCostUsd,
        loarMarginUsd: decision.loarPriceUsd - decision.providerCostUsd,
        modelName: model?.displayName || 'Smart Auto',
        modelId: decision.chosenModelId,
        reasonCode: decision.reasonCode,
        priceTier: model?.priceTier,
        qualityTier: model?.qualityTier,
      };
    }),

  /**
   * Main generation endpoint — handles both auto and manual routing.
   */
  generate: protectedProcedure
    .use(requirePermission('generation.video'))
    .input(
      z.preprocess((raw) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
        return applyVideoPreset(raw as Record<string, unknown>);
      }, generateInputSchema)
    )
    .mutation(async ({ input, ctx }) => {
      const generationId = randomUUID();

      // ── Idempotency (clientToken) ───────────────────────────────────
      // If the agent retried with the same clientToken, return the existing
      // job instead of starting a new one. See docs/prd-mcp-integration.md §2.
      if (input.clientToken) {
        const reservation = await reserveClientToken({
          ownerUid: ctx.user.uid,
          clientToken: input.clientToken,
          jobId: generationId,
          procedure: 'generation.generate',
        });
        if (reservation?.existing) {
          const existingSnap = await generationsCol().doc(reservation.existing.jobId).get();
          const d = existingSnap.exists ? (existingSnap.data() as any) : {};
          return {
            generationId: reservation.existing.jobId,
            status: (d.status ?? 'queued') as 'queued' | 'completed' | 'failed',
            videoUrl: (d.permanentVideoUrl ?? d.videoUrl ?? null) as string | null,
            modelUsed: (d.finalModelId ?? d.model ?? null) as string | null,
            modelDisplayName:
              (d.finalModelId ? getModelById(d.finalModelId)?.displayName : null) ?? null,
            routingMode: input.routingMode,
            reasonCode: (d.reasonCode ?? 'idempotent_replay') as RoutingReasonCode,
            creditsCharged: (d.creditsCharged ?? 0) as number,
            fiatPriceUsd: (d.fiatPriceUsd ?? 0) as number,
            wasFallback: Boolean(d.wasFallback),
            originalPrompt: undefined as string | undefined,
            idempotentReplay: true as const,
          };
        }
      }

      // Per-user throttle: minimum 2s between generation requests
      checkUserThrottle(ctx.user.uid);

      // Validate webhookUrl early — fail before any billable work.
      // See docs/prd-mcp-integration.md §2.
      let validatedWebhookUrl: string | undefined;
      if (input.webhookUrl) {
        const check = validateWebhookUrl(input.webhookUrl);
        if (!check.ok) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: check.reason });
        }
        validatedWebhookUrl = check.url;
      }

      // Sanitize user-supplied prompt before any processing
      input.prompt = sanitizePrompt(input.prompt);
      // The user's own words, before presets/wiki context are added. Used to
      // find which wiki entities the shot is about (reference images).
      const userPromptForWikiRefs = input.prompt;
      if (input.negativePrompt) input.negativePrompt = sanitizePrompt(input.negativePrompt);
      if (input.safetyProfile === 'kids') {
        const verdict = assessKidsPrompt(input.prompt);
        if (!verdict.ok) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: verdict.message });
        }
      }

      const startTime = Date.now();

      // Preserve the user's original prompt before universe config modifies it
      const originalPrompt = input.prompt;

      // ── Universe Gen Config enforcement ─────────────────────────────
      let genConfig: any = null;
      if (input.universeId && db) {
        const genConfigDoc = await db
          .collection('universeGenConfigs')
          .doc(input.universeId.toLowerCase())
          .get();
        if (genConfigDoc.exists) {
          genConfig = genConfigDoc.data();

          // Access control
          if (genConfig.accessType === 'WHITELISTED') {
            const address = ctx.user.address?.toLowerCase();
            const whitelisted = (genConfig.whitelistedAddresses || []).map((a: string) =>
              a.toLowerCase()
            );
            if (!address || !whitelisted.includes(address)) {
              // Check if universe admin
              const universeDoc = await db
                .collection('cinematicUniverses')
                .doc(input.universeId.toLowerCase())
                .get();
              const isAdmin =
                universeDoc.exists &&
                universeDoc.data()?.creator?.toLowerCase() === ctx.user.uid.toLowerCase();
              if (!isAdmin) {
                throw new Error('Not whitelisted for generation in this universe');
              }
            }
          }
          // HOLDERS access type — client-side check (on-chain token balance)

          // Model validation
          if (input.routingMode === 'manual' && input.selectedModelId) {
            const approved: string[] = genConfig.approvedModelIds || [];
            const blocked: string[] = genConfig.blockedModelIds || [];
            if (approved.length > 0 && !approved.includes(input.selectedModelId)) {
              throw new Error('Selected model is not approved for this universe');
            }
            if (blocked.includes(input.selectedModelId)) {
              throw new Error('Selected model is blocked in this universe');
            }
          }

          // Prompt modification — sanitize config values to prevent prompt injection
          const sanitize = (s: string, maxLen = 2000) => s.replace(/[\n\r]/g, ' ').slice(0, maxLen);
          if (genConfig.defaultPromptPrefix) {
            input.prompt = `${sanitize(genConfig.defaultPromptPrefix)} ${input.prompt}`;
          }
          if (genConfig.defaultPromptSuffix) {
            input.prompt = `${input.prompt} ${sanitize(genConfig.defaultPromptSuffix)}`;
          }

          // Inject negative prompts
          if (genConfig.negativePrompts?.length > 0) {
            const existingNeg = input.negativePrompt || '';
            const configNeg = genConfig.negativePrompts.map((s: string) => sanitize(s)).join(', ');
            input.negativePrompt = existingNeg ? `${existingNeg}, ${configNeg}` : configNeg;
          }
        }
      }

      // ── Wiki context injection ──────────────────────────────────────
      if (input.useWikiContext && (input.universeId || input.entityId)) {
        try {
          const wikiContext = await buildGenerationContext({
            universeId: input.universeId,
            entityId: input.entityId,
          });
          if (wikiContext) {
            input.prompt = `${wikiContext}\n\n${input.prompt}`;
          }
        } catch (err) {
          // Non-fatal — generation continues without wiki context
          console.warn('[generation] Wiki context fetch failed:', err);
        }
      }

      let finalModelId: string;
      let reasonCode: RoutingReasonCode;
      let providerCostUsd: number;
      let fiatPriceUsd: number;
      let loarPriceUsd: number;
      let creditsCharged: number;
      let requestedModelId: string | undefined;

      // ── Resolve model ───────────────────────────────────────────────
      if (input.routingMode === 'manual' && input.selectedModelId) {
        requestedModelId = input.selectedModelId;

        const validation = validateManualSelection(input.selectedModelId, {
          mode: input.mode,
          durationSec: input.durationSec,
          resolution: input.resolution,
          audio: input.audio,
        });

        if (!validation.valid) {
          throw new Error(
            `Cannot use selected model: ${validation.reason}` +
              (validation.suggestion ? `. Try "${validation.suggestion}" instead.` : '')
          );
        }

        const model = getModelById(input.selectedModelId)!;
        const price = priceForDuration(model, input.durationSec);
        finalModelId = model.id;
        reasonCode = 'manual_user_selection';
        providerCostUsd = price.providerCostUsd;
        fiatPriceUsd = price.fiatPriceUsd;
        loarPriceUsd = price.loarPriceUsd;
        creditsCharged = price.creditCost;
      } else {
        // Auto routing
        const decision = routeModel({
          mode: input.mode,
          durationSec: input.durationSec,
          resolution: input.resolution,
          audio: input.audio,
          universeId: input.universeId,
          qualityTarget: input.qualityTarget,
          costBudget: input.costBudget,
          latencyPreference: input.latencyPreference,
        });

        finalModelId = decision.chosenModelId;
        reasonCode = decision.reasonCode;
        providerCostUsd = decision.providerCostUsd;
        fiatPriceUsd = decision.fiatPriceUsd;
        loarPriceUsd = decision.loarPriceUsd;
        creditsCharged = decision.creditCost;
      }

      const model = getModelById(finalModelId);
      if (!model) throw new Error(`Model ${finalModelId} not found in registry`);

      // ── Own GPU ─────────────────────────────────────────────────────
      // Refuse before a record exists if nothing can render this.
      let onOwnGpu = false;
      const onSharedGpu = model.provider === 'gpu-community';
      if (onSharedGpu) {
        const { assertSharedGpuReady, withTrpcErrors } = await import('../../services/gpu-agent');
        const terms = await withTrpcErrors(() => assertSharedGpuReady(ctx.user.uid, input));
        fiatPriceUsd = loarPriceUsd = terms.priceMicros / 1e6;
        providerCostUsd = terms.hostMicros / 1e6;
      }
      if (model.provider === 'comfyui') {
        const { gpuStore, localComfyConfigured, GPU_OFFLINE_MESSAGE } =
          await import('../../services/gpu-agent');
        onOwnGpu = await gpuStore().hasOnlineAgent(ctx.user.uid);
        if (!onOwnGpu && !localComfyConfigured()) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: GPU_OFFLINE_MESSAGE });
        }
      }

      // ── Apply universe credit multiplier ───────────────────────────
      if (genConfig?.creditMultiplier && genConfig.creditMultiplier !== 1.0) {
        creditsCharged = Math.ceil(creditsCharged * genConfig.creditMultiplier);
      }
      if (genConfig?.minCreditsPerGen && creditsCharged < genConfig.minCreditsPerGen) {
        creditsCharged = genConfig.minCreditsPerGen;
      }

      // ── Build initial record ────────────────────────────────────────
      const record: VideoGenerationRecord & {
        entityId?: string;
        originalPrompt?: string;
        imageUrl?: string;
        webhookUrl?: string;
        clientToken?: string;
      } = {
        id: generationId,
        userId: ctx.user.uid,
        ...(input.entityId ? { entityId: input.entityId } : {}),
        ...(input.universeId ? { universeId: input.universeId } : {}),
        ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}),
        ...(validatedWebhookUrl ? { webhookUrl: validatedWebhookUrl } : {}),
        ...(input.clientToken ? { clientToken: input.clientToken } : {}),
        routingMode: input.routingMode,
        ...(requestedModelId ? { requestedModelId } : {}),
        finalModelId,
        provider: model.provider,
        status: 'queued',
        prompt: input.prompt,
        ...(originalPrompt !== input.prompt ? { originalPrompt } : {}),
        mode: input.mode,
        durationSec: input.durationSec,
        resolution: input.resolution,
        aspectRatio: input.aspectRatio,
        providerCostUsd,
        fiatPriceUsd,
        loarPriceUsd,
        creditsCharged,
        marginUsd: fiatPriceUsd - providerCostUsd,
        routingReasonCode: reasonCode,
        createdAt: new Date(),
      };

      // Save initial record
      await saveGenerationRecord(record);

      // ── Deduct credits (transactional) ─────────────────────────────
      const userCreditsRef = db.collection('userCredits').doc(ctx.user.uid);
      if (creditsCharged > 0) {
        // Enforce kill switch + rolling spend cap *before* the transaction so a
        // capped user fails fast and never debits even on a race. The legacy
        // `deductCredits` helper did this; the inline transaction must too.
        const { assertGenerationAllowed } = await import('../../lib/generation-guards');
        const { invalidateSpendCache } = await import('../../services/spend-cap');
        await assertGenerationAllowed(ctx.user.uid, creditsCharged);

        try {
          await db.runTransaction(async (tx) => {
            const userCreditsDoc = await tx.get(userCreditsRef);
            const currentBalance = userCreditsDoc.exists ? userCreditsDoc.data()?.balance || 0 : 0;

            // Points no longer gate generation (BYOK) — record spend, clamp at 0.
            tx.set(
              userCreditsRef,
              {
                balance: Math.max(0, currentBalance - creditsCharged),
                totalSpent: (userCreditsDoc.data()?.totalSpent || 0) + creditsCharged,
                updatedAt: new Date(),
              },
              { merge: true }
            );

            // Mirror what `deductCredits` does — write the spend row that
            // spend-cap.ts sums for monthly/daily ceilings. Without this row
            // the entire `generate` path is invisible to the spend cap.
            const txRef = db.collection('creditTransactions').doc();
            tx.set(txRef, {
              uid: ctx.user.uid,
              type: 'spend',
              generationType: input.mode,
              credits: -creditsCharged,
              source: 'generation',
              jobId: generationId,
              createdAt: new Date(),
            });
          });
          invalidateSpendCache(ctx.user.uid);
        } catch (creditErr) {
          await generationsCol()
            .doc(generationId)
            .update({
              status: 'failed',
              failureReason:
                creditErr instanceof Error ? creditErr.message : 'Credit deduction failed',
              completedAt: new Date(),
            });
          throw creditErr;
        }
      }

      // ── Resolve cast member reference images (Feature 3) ──────────
      let resolvedCastUrls: string[] | undefined;
      if (input.castMemberIds && input.castMemberIds.length > 0 && db) {
        try {
          const castDocs = await Promise.all(
            input.castMemberIds.map((id) => db.collection('castMembers').doc(id).get())
          );
          resolvedCastUrls = castDocs
            .filter((doc) => doc.exists)
            .flatMap((doc) => doc.data()?.referenceImageUrls || [])
            .filter(Boolean);
        } catch (err) {
          console.error('[generation] Failed to resolve cast members:', err);
          // Non-fatal — generation continues without identity conditioning
        }
      }

      // ── Resolve reference bundle (Feature 6) ─────────────────────
      // Walks the parent chain from referenceBundleEntityId (falls back to
      // entityId) and merges slots, locks, and identityStrength. Reference
      // URLs are appended to resolvedCastUrls so providers that already
      // understand reference images (ByteDance) pick them up; lock hints are
      // appended to the prompt for providers without structured identity
      // support.
      const bundleTargetId =
        (input.useReferenceBundle ?? true) && (input.referenceBundleEntityId || input.entityId);
      if (bundleTargetId) {
        try {
          const { resolveReferenceBundle, flattenReferenceUrls, buildLockPromptSuffix } =
            await import('../entities/entities.reference-bundle');
          const bundle = await resolveReferenceBundle(bundleTargetId);
          if (bundle) {
            const bundleUrls = flattenReferenceUrls(bundle);
            if (bundleUrls.length > 0) {
              const existing = new Set(resolvedCastUrls ?? []);
              const merged = [...(resolvedCastUrls ?? [])];
              for (const url of bundleUrls) {
                if (!existing.has(url) && merged.length < 5) {
                  merged.push(url);
                  existing.add(url);
                }
              }
              resolvedCastUrls = merged;
            }
            const lockSuffix = buildLockPromptSuffix(bundle);
            if (lockSuffix) input.prompt = `${input.prompt}. ${lockSuffix}`;
          }
        } catch (err) {
          console.error('[generation] Failed to resolve reference bundle:', err);
          // Non-fatal — generation continues without the bundle
        }
      }

      // ── Wiki-sourced reference images ────────────────────────────
      // The universe wiki is the primary source for identity references: the
      // targeted entity plus every wiki entity named in the prompt contributes
      // its reference bundle / cover image. Wiki refs go first; manually
      // picked cast fills any remaining slots. Providers with structured
      // reference support (ByteDance, Pollo refs models) get them as identity
      // refs. Other providers would turn the first ref into the literal start
      // frame (see dispatchGenerationInner), silently converting a
      // text-to-video request into image-to-video just because the prompt
      // named a wiki entity — so wiki refs are only added for providers that
      // take them as identity conditioning.
      const takesStructuredRefs =
        model.provider === 'bytedance' ||
        (model.provider === 'pollo' && Boolean(model.polloOptions?.refs));
      if (takesStructuredRefs && input.useWikiContext && (input.universeId || input.entityId)) {
        try {
          const wikiRefs = await resolveWikiReferences({
            universeId: input.universeId,
            entityId: input.entityId,
            prompt: userPromptForWikiRefs,
          });
          if (wikiRefs.length > 0) {
            const merged = Array.from(
              new Set([...wikiRefs.map((r) => r.url), ...(resolvedCastUrls ?? [])])
            ).slice(0, 5);
            resolvedCastUrls = merged;
            console.log(
              `[generation] ${generationId}: ${wikiRefs.length} wiki reference(s) from`,
              Array.from(new Set(wikiRefs.map((r) => r.entityName))).join(', ')
            );
          }
        } catch (err) {
          console.warn('[generation] Failed to resolve wiki references:', err);
          // Non-fatal — generation continues with cast/bundle refs only
        }
      }

      // ── Own or shared GPU: queue for that machine, not a platform worker ──
      // A render can take many minutes, so it must not hold a worker slot. The
      // upload route adds the BullMQ job once the clip exists.
      if (onSharedGpu || (onOwnGpu && process.env.REDIS_URL)) {
        const { enqueueGpuGeneration, withTrpcErrors, JOB_DEADLINE_MS } =
          await import('../../services/gpu-agent');
        const { assertGenerationAllowed } = await import('../../lib/generation-guards');
        try {
          await assertGenerationAllowed(ctx.user.uid, 0);
          const jobData = {
            generationId,
            userId: ctx.user.uid,
            input: { ...input },
            finalModelId,
            provider: model.provider,
            creditsCharged,
            fiatPriceUsd,
            loarPriceUsd,
            providerCostUsd,
            reasonCode,
            originalPrompt,
            resolvedCastUrls,
            genConfig,
          };
          await withTrpcErrors(() => enqueueGpuGeneration(jobData));
        } catch (err) {
          await generationsCol()
            .doc(generationId)
            .update({
              status: 'failed',
              failureReason: err instanceof Error ? err.message : 'Could not queue on a GPU',
              completedAt: new Date(),
            });
          throw err;
        }
        return {
          generationId,
          status: 'queued' as const,
          modelUsed: finalModelId,
          modelDisplayName: model.displayName,
          routingMode: input.routingMode,
          reasonCode,
          creditsCharged,
          fiatPriceUsd,
          wasFallback: false,
          originalPrompt: originalPrompt !== input.prompt ? originalPrompt : undefined,
          // Clients stop polling after 20 minutes by default; a home GPU can be slower.
          maxWaitMs: JOB_DEADLINE_MS,
          streamUrl: `/api/jobs/${generationId}/stream`,
        };
      }

      // ── Admission control ────────────────────────────────────────────
      // Check if queue can accept new jobs (prevents overload)
      // The queue worker has no route to a ComfyUI on this box, so that (dev /
      // self-host) case always runs inline.
      let useQueue = !!process.env.REDIS_URL && model.provider !== 'comfyui';
      // True when we reserved an in-process inline slot (Redis-down degraded
      // mode). Must be released in the inline path's finally so the bounded
      // concurrency cap doesn't leak slots.
      let inlineSlotHeld = false;
      if (useQueue) {
        try {
          const { checkAdmission, acquireInlineSlot } = await import('../../lib/queue');
          const admission = await checkAdmission();
          if (!admission.allowed) {
            // Refund credits before rejecting
            if (creditsCharged > 0) {
              await userCreditsRef.update({
                balance: FieldValue.increment(creditsCharged),
                totalSpent: FieldValue.increment(-creditsCharged),
                updatedAt: new Date(),
              });
            }
            await generationsCol().doc(generationId).update({
              status: 'failed',
              failureReason: admission.reason,
              completedAt: new Date(),
            });
            throw new TRPCError({
              code: 'TOO_MANY_REQUESTS',
              message: admission.reason || 'Server at capacity. Please try again shortly.',
            });
          }
          // Redis is up but BullMQ couldn't be reached (degraded). Do NOT fail
          // open into an uncapped inline run — bound it with the in-process
          // semaphore. If the cap is saturated, reject with a retryable error
          // rather than overloading this replica.
          if (admission.degraded) {
            if (!acquireInlineSlot()) {
              if (creditsCharged > 0) {
                await userCreditsRef.update({
                  balance: FieldValue.increment(creditsCharged),
                  totalSpent: FieldValue.increment(-creditsCharged),
                  updatedAt: new Date(),
                });
              }
              await generationsCol().doc(generationId).update({
                status: 'failed',
                failureReason: 'Generation backend degraded and at capacity',
                completedAt: new Date(),
              });
              throw new TRPCError({
                code: 'TOO_MANY_REQUESTS',
                message:
                  'Generation backend is temporarily degraded and at capacity. Please try again shortly.',
              });
            }
            inlineSlotHeld = true;
            useQueue = false; // queue is unreliable — process inline under the cap
          }
        } catch (err) {
          if (err instanceof TRPCError) throw err;
          // Queue check failed entirely — fall back to bounded inline processing.
          const { acquireInlineSlot } = await import('../../lib/queue');
          if (!acquireInlineSlot()) {
            if (creditsCharged > 0) {
              await userCreditsRef.update({
                balance: FieldValue.increment(creditsCharged),
                totalSpent: FieldValue.increment(-creditsCharged),
                updatedAt: new Date(),
              });
            }
            await generationsCol().doc(generationId).update({
              status: 'failed',
              failureReason: 'Generation backend unavailable and at capacity',
              completedAt: new Date(),
            });
            throw new TRPCError({
              code: 'TOO_MANY_REQUESTS',
              message:
                'Generation backend is temporarily unavailable and at capacity. Please try again shortly.',
            });
          }
          inlineSlotHeld = true;
          useQueue = false;
        }
      }

      // ── Enqueue or inline generate ─────────────────────────────────
      if (useQueue) {
        // Kill-switch + HARD daily-cap reservation for the queued job. The hold
        // rides along in the job data and is released by the worker after the
        // job's cost is recorded (or by its own expiry if the job is lost).
        // Done BEFORE the try below so a denial isn't swallowed into the
        // inline fallback.
        const spendHold = await reserveQueuedVideoBudget({
          provider: videoCostProviderFor(model.provider),
          providerCostUsd,
          onDenied: async (budgetErr) => {
            if (creditsCharged > 0) {
              await userCreditsRef.update({
                balance: FieldValue.increment(creditsCharged),
                totalSpent: FieldValue.increment(-creditsCharged),
                updatedAt: new Date(),
              });
            }
            await generationsCol().doc(generationId).update({
              status: 'failed',
              failureReason: budgetErr.message,
              completedAt: new Date(),
            });
          },
        });

        // Async queue-based generation: return immediately, client uses SSE to watch progress
        try {
          const { getGenerationQueue } = await import('../../lib/queue');
          const queue = getGenerationQueue();

          await queue.add(
            generationId,
            {
              generationId,
              userId: ctx.user.uid,
              input: { ...input },
              finalModelId,
              provider: model.provider,
              creditsCharged,
              fiatPriceUsd,
              loarPriceUsd,
              providerCostUsd,
              reasonCode,
              originalPrompt,
              resolvedCastUrls,
              genConfig,
              ...(spendHold ? { spendHold: spendHold.ref } : {}),
            },
            { jobId: generationId }
          );

          return {
            generationId,
            status: 'queued' as const,
            modelUsed: finalModelId,
            modelDisplayName: model.displayName,
            routingMode: input.routingMode,
            reasonCode,
            creditsCharged,
            fiatPriceUsd,
            wasFallback: false,
            originalPrompt: originalPrompt !== input.prompt ? originalPrompt : undefined,
            // Client should subscribe to /api/jobs/{generationId}/stream for real-time updates
            streamUrl: `/api/jobs/${generationId}/stream`,
          };
        } catch (queueErr) {
          // Queue add failed — fall back to inline. The inline dispatch books its
          // own hold, so drop the queued job's now-orphaned one first.
          console.warn('[generation] Queue unavailable, falling back to inline:', queueErr);
          await spendHold?.release();
          useQueue = false;
        }
      }

      // ── Inline fallback (no Redis / queue failure) ─────────────────
      try {
        record.status = 'running';
        await generationsCol().doc(generationId).update({ status: 'running' });

        const result = await dispatchGeneration(model, input, resolvedCastUrls, ctx.user.uid);

        const latencyMs = Date.now() - startTime;

        if (result.status === 'failed' || result.error || !result.videoUrl) {
          markProviderUnhealthy(model.provider);

          if (input.routingMode === 'auto' && input.allowFallback) {
            const fallbackResult = await attemptFallback(
              input,
              model.id,
              generationId,
              ctx.user.uid
            );
            if (fallbackResult) {
              // Gemini Files URLs (Google-direct Veo fallback tier) 403 for a
              // bare browser request — mirror to permanent storage before this
              // reaches Firestore/the response. No-op latency for every other
              // provider (resolves synchronously, persist still fires async).
              const fallbackVideoUrl = await resolveClientVideoUrl({
                generationId,
                videoUrl: fallbackResult.videoUrl,
                userId: ctx.user.uid,
                modelId: fallbackResult.fallbackModelId,
                prompt: originalPrompt,
              });

              await generationsCol()
                .doc(generationId)
                .update({
                  status: 'completed',
                  fallbackModelId: fallbackResult.fallbackModelId,
                  videoUrl: fallbackVideoUrl,
                  latencyMs: Date.now() - startTime,
                  completedAt: new Date(),
                });

              autoAttachVideo({
                creator: ctx.user.uid,
                entityId: input.entityId,
                generationId,
                videoUrl: fallbackVideoUrl,
                prompt: originalPrompt,
              });

              autoPublishVideoToGallery({
                creatorUid: ctx.user.uid,
                videoUrl: fallbackVideoUrl,
                prompt: originalPrompt,
                model: fallbackResult.fallbackModelId,
                universeId: input.universeId,
                thumbnailUrl: input.imageUrl,
                sourceImageUrl: input.imageUrl,
                generationId,
              }).catch((err: Error) =>
                console.error('[video] gallery publish failed:', err.message)
              );

              if (validatedWebhookUrl) {
                void enqueueWebhook({
                  ownerUid: ctx.user.uid,
                  url: validatedWebhookUrl,
                  clientToken: input.clientToken,
                  event: 'job.completed',
                  payload: {
                    jobId: generationId,
                    kind: 'video' as const,
                    status: 'completed',
                    resultUrl: fallbackVideoUrl,
                    modelUsed: fallbackResult.fallbackModelId,
                    wasFallback: true,
                    creditsCharged,
                  },
                });
              }

              return {
                generationId,
                status: 'completed' as const,
                videoUrl: fallbackVideoUrl,
                modelUsed: fallbackResult.fallbackModelId,
                modelDisplayName:
                  getModelById(fallbackResult.fallbackModelId)?.displayName ||
                  fallbackResult.fallbackModelId,
                routingMode: input.routingMode,
                reasonCode,
                creditsCharged,
                fiatPriceUsd,
                wasFallback: true,
                originalPrompt: originalPrompt !== input.prompt ? originalPrompt : undefined,
                idempotentReplay: false as const,
              };
            }
          }

          await generationsCol().doc(generationId).update({
            status: 'failed',
            failureReason: result.error,
            latencyMs,
            completedAt: new Date(),
          });

          throw new Error(result.error || 'Video generation failed');
        }

        markProviderHealthy(model.provider);

        trackQuests(ctx.user.uid, [
          { questId: 'first_generation' },
          { questId: 'daily_generation' },
          { questId: 'generate_5_videos' },
          { questId: 'generate_100_videos' },
          ...(input.routingMode === 'auto' ? [{ questId: 'smart_auto_10' }] : []),
        ]);
        trackModelUsage(ctx.user.uid, finalModelId);

        // Gemini Files URLs (Google-direct Veo) 403 for a bare browser
        // request — mirror to permanent storage before this reaches
        // Firestore/the response. No-op latency for every other provider.
        const finalVideoUrl = await resolveClientVideoUrl({
          generationId,
          videoUrl: result.videoUrl!,
          userId: ctx.user.uid,
          modelId: finalModelId,
          prompt: originalPrompt,
        });

        await generationsCol().doc(generationId).update({
          status: 'completed',
          videoUrl: finalVideoUrl,
          latencyMs,
          completedAt: new Date(),
        });

        autoAttachVideo({
          creator: ctx.user.uid,
          entityId: input.entityId,
          generationId,
          videoUrl: finalVideoUrl,
          prompt: originalPrompt,
        });

        autoPublishVideoToGallery({
          creatorUid: ctx.user.uid,
          videoUrl: finalVideoUrl,
          prompt: originalPrompt,
          model: finalModelId,
          universeId: input.universeId,
          generationId,
          thumbnailUrl: input.imageUrl,
          sourceImageUrl: input.imageUrl,
        }).catch((err) => console.error('[video] gallery publish failed:', err.message));

        // PRD 10: generate lineage event
        recordRemixAwareEventAsync(
          {
            assetId: generationId,
            parentAssetId: null,
            kind: 'generate',
            tool: finalModelId,
            step: input.mode === 'image_to_video' ? 'image_to_video' : 'text_to_video',
            prompt: originalPrompt,
            promptRefs: input.imageUrl
              ? [{ kind: 'image', url: input.imageUrl }]
              : (resolvedCastUrls?.map((url) => ({ kind: 'identity' as const, url })) ?? []),
            modelId: finalModelId,
            modelProvider: model.provider,
            creditCost: creditsCharged,
            latencyMs,
            creatorUid: ctx.user.uid,
            creatorAddress: ctx.user.address ?? null,
            universeId: input.universeId ?? null,
            outputUrl: finalVideoUrl,
            outputKind: 'video',
            status: 'completed',
          },
          input.remixOf
        );

        if (validatedWebhookUrl) {
          void enqueueWebhook({
            ownerUid: ctx.user.uid,
            url: validatedWebhookUrl,
            clientToken: input.clientToken,
            event: 'job.completed',
            payload: {
              jobId: generationId,
              kind: 'video' as const,
              status: 'completed',
              resultUrl: finalVideoUrl,
              modelUsed: finalModelId,
              wasFallback: false,
              creditsCharged,
            },
          });
        }

        return {
          generationId,
          status: 'completed' as const,
          videoUrl: finalVideoUrl,
          modelUsed: finalModelId,
          modelDisplayName: model.displayName,
          routingMode: input.routingMode,
          reasonCode,
          creditsCharged,
          fiatPriceUsd,
          wasFallback: false,
          originalPrompt: originalPrompt !== input.prompt ? originalPrompt : undefined,
          idempotentReplay: false as const,
        };
      } catch (error) {
        const latencyMs = Date.now() - startTime;
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';

        if (creditsCharged > 0) {
          try {
            await userCreditsRef.update({
              balance: FieldValue.increment(creditsCharged),
              totalSpent: FieldValue.increment(-creditsCharged),
              updatedAt: new Date(),
            });
          } catch (refundErr) {
            console.error(
              `CRITICAL: Credit refund failed for user ${ctx.user.uid}, ${creditsCharged} credits:`,
              refundErr
            );
            logFailedRefund({
              userId: ctx.user.uid,
              credits: creditsCharged,
              source: 'generation.generate',
              generationId,
              error: refundErr instanceof Error ? refundErr.message : 'Unknown',
            });
          }
        }

        await generationsCol().doc(generationId).update({
          status: 'failed',
          failureReason: errorMessage,
          latencyMs,
          completedAt: new Date(),
        });

        if (validatedWebhookUrl) {
          void enqueueWebhook({
            ownerUid: ctx.user.uid,
            url: validatedWebhookUrl,
            clientToken: input.clientToken,
            event: 'job.failed',
            payload: {
              jobId: generationId,
              kind: 'video' as const,
              status: 'failed',
              errorMessage,
              creditsRefunded: creditsCharged > 0,
            },
          });
        }

        throw error;
      } finally {
        // Release the bounded inline slot reserved under Redis-down degraded
        // mode so the in-process concurrency cap doesn't leak.
        if (inlineSlotHeld) {
          const { releaseInlineSlot } = await import('../../lib/queue');
          releaseInlineSlot();
        }
      }
    }),

  /**
   * Get generation status/record by ID.
   */
  getRecord: protectedProcedure
    .input(z.object({ generationId: z.string() }))
    .query(async ({ input, ctx }) => {
      const doc = await generationsCol().doc(input.generationId).get();
      if (!doc.exists) return null;
      if (doc.data()?.userId !== ctx.user.uid) return null;
      return { id: doc.id, ...doc.data() };
    }),

  /**
   * Normalized job status for MCP progress polling. See docs/prd-mcp-integration.md §5.
   * Returns a stable shape across queued / running / completed / failed / cancelled
   * so the MCP server can emit `notifications/progress` without knowing the
   * underlying generation schema.
   */
  jobStatus: protectedProcedure
    .input(z.object({ jobId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const doc = await generationsCol().doc(input.jobId).get();
      if (!doc.exists) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Generation not found' });
      }
      const d = doc.data() as any;
      if (d.userId !== ctx.user.uid) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the job owner' });
      }
      const status = (d.status ?? 'queued') as
        | 'queued'
        | 'running'
        | 'completed'
        | 'failed'
        | 'cancelled';
      return {
        jobId: doc.id,
        status,
        progress:
          status === 'completed' || status === 'failed'
            ? 100
            : ((d.progress ?? null) as number | null),
        message:
          status === 'failed'
            ? (d.failureReason ?? null)
            : status === 'cancelled'
              ? 'cancelled'
              : null,
        resultUrl: (d.permanentVideoUrl ?? d.videoUrl ?? null) as string | null,
        errorCode: status === 'failed' ? 'UPSTREAM_TIMEOUT' : null,
        createdAt: d.createdAt ?? null,
        completedAt: d.completedAt ?? null,
      };
    }),

  /**
   * Cancel a generation job. Marks the Firestore record as cancelled and
   * refunds any credits that haven't been consumed by completion. Called by
   * the MCP server in response to `notifications/cancelled` from the agent.
   */
  cancel: protectedProcedure
    .input(
      z.object({
        jobId: z.string().min(1),
        reason: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { cancelGenerationRecord, dequeueGenerationJob } =
        await import('../../lib/generation-cancel');
      const outcome = await cancelGenerationRecord(db!, {
        generationId: input.jobId,
        userId: ctx.user.uid,
        reason: input.reason,
      });
      if (outcome.kind === 'not_found') {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Generation not found' });
      }
      if (outcome.kind === 'not_owner') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the job owner' });
      }
      // Terminal states can't be cancelled; return idempotent no-op.
      if (outcome.kind === 'already_terminal') {
        return {
          ok: true,
          refunded: 0,
          alreadyTerminal: true as const,
          status: outcome.status,
          jobStopped: false,
        };
      }

      // The record is now `cancelled`. Pull a not-yet-started job out of the
      // queue (releasing its spend hold); a running one can't be aborted and the
      // worker will leave the cancelled record alone when it finishes.
      const dequeued = await dequeueGenerationJob(input.jobId);
      const { cancelGpuJob } = await import('../../services/gpu-agent');
      await cancelGpuJob(input.jobId);

      const creditsToRefund = outcome.creditsCharged;
      let refunded = 0;
      if (creditsToRefund > 0 && !outcome.creditsRefunded) {
        try {
          const userCreditsRef = db!.collection('userCredits').doc(ctx.user.uid);
          await userCreditsRef.update({
            balance: FieldValue.increment(creditsToRefund),
            totalSpent: FieldValue.increment(-creditsToRefund),
            updatedAt: new Date(),
          });
          refunded = creditsToRefund;
          await generationsCol().doc(input.jobId).update({ creditsRefunded: true });
        } catch (refundErr) {
          logFailedRefund({
            userId: ctx.user.uid,
            credits: creditsToRefund,
            source: 'generation.cancel',
            generationId: input.jobId,
            error: refundErr instanceof Error ? refundErr.message : 'Unknown',
          });
        }
      }

      return {
        ok: true,
        refunded,
        alreadyTerminal: false as const,
        status: 'cancelled' as const,
        // false when the provider call was already in flight — it still runs (and bills) to the end.
        jobStopped: dequeued !== 'running',
      };
    }),

  /**
   * List user's generation history.
   */
  history: protectedProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(100).default(20),
        entityId: z.string().optional(),
        universeId: z.string().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const snapshot = await generationsCol()
        .where('userId', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(HISTORY_READ_CAP)
        .get();

      let rows = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Record<string, any>);

      if (input.entityId) {
        rows = rows.filter((d) => d.entityId === input.entityId);
      } else if (input.universeId) {
        rows = rows.filter((d) => d.universeId === input.universeId);
      }

      return rows.slice(0, input.limit);
    }),

  /**
   * Public gallery of all completed video generations.
   * Returns items shaped like content feed entries so the frontend can
   * merge them with the content.feed results and de-duplicate by generationId.
   */
  gallery: publicProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(100).default(50),
        cursor: z.string().optional(),
      })
    )
    .query(async ({ input }) => {
      const snapshot = await generationsCol().where('status', '==', 'completed').limit(1000).get();

      const items = snapshot.docs
        .map((doc) => {
          const d = doc.data();
          if (!d.videoUrl) return null;
          const createdAt = d.createdAt?.toDate?.()?.toISOString?.() ?? null;
          return {
            id: `gen:${doc.id}`,
            generationId: doc.id,
            title: (d.originalPrompt || d.prompt || '').slice(0, 100) || 'Generated Video',
            description: d.originalPrompt || d.prompt || '',
            mediaUrl: d.permanentVideoUrl || d.videoUrl,
            thumbnailUrl: (d.imageUrl as string) || null,
            mediaType: 'ai-video' as const,
            format: null as string | null,
            classification: 'original' as const,
            tags: [] as string[],
            creatorUid: d.userId || '',
            views: 0,
            likes: 0,
            createdAt,
            _createdAtMs: d.createdAt?.toMillis?.() ?? 0,
            generationModel: d.finalModelId || d.model || null,
          };
        })
        .filter(Boolean) as any[];

      // Sort by creation time descending
      items.sort((a: any, b: any) => (b._createdAtMs ?? 0) - (a._createdAtMs ?? 0));

      // Cursor-based pagination
      let startIdx = 0;
      if (input.cursor) {
        const idx = items.findIndex((i: any) => i.id === input.cursor);
        if (idx >= 0) startIdx = idx + 1;
      }

      const page = items.slice(startIdx, startIdx + input.limit + 1);
      const hasMore = page.length > input.limit;

      return {
        items: page.slice(0, input.limit).map(({ _createdAtMs, ...rest }: any) => rest),
        nextCursor: hasMore ? page[input.limit - 1]?.id : null,
      };
    }),

  // ── Admin Endpoints ───────────────────────────────────────────────

  /**
   * Admin: List all models with full config (including hidden ones).
   */
  adminListModels: adminProcedure.query(async () => {
    const overrides = new Map<string, Record<string, any>>();
    try {
      const snapshot = await modelOverridesCol().get();
      snapshot.docs.forEach((doc) => {
        overrides.set(doc.id, doc.data());
      });
    } catch {
      // no overrides yet
    }

    return VIDEO_MODELS.map((m) => {
      const override = overrides.get(m.id);
      return {
        ...m,
        isEnabled: override?.isEnabled ?? m.isEnabled,
        isVisibleToUsers: override?.isVisibleToUsers ?? m.isVisibleToUsers,
        hasOverride: !!override,
      };
    });
  }),

  /**
   * Admin: Update model settings (enable/disable, visibility, etc).
   */
  adminUpdateModel: adminProcedure
    .input(
      z.object({
        modelId: z.string(),
        isEnabled: z.boolean().optional(),
        isVisibleToUsers: z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const model = getModelById(input.modelId);
      if (!model) throw new Error(`Model "${input.modelId}" not found`);

      const update: Record<string, any> = { updatedAt: new Date() };
      if (input.isEnabled !== undefined) update.isEnabled = input.isEnabled;
      if (input.isVisibleToUsers !== undefined) update.isVisibleToUsers = input.isVisibleToUsers;

      await modelOverridesCol().doc(input.modelId).set(update, { merge: true });

      return { ok: true, modelId: input.modelId, applied: update };
    }),

  /**
   * Admin: Get analytics summary for generations.
   */
  adminAnalytics: adminProcedure
    .input(
      z.object({
        days: z.number().min(1).max(90).default(7),
      })
    )
    .query(async ({ input }) => {
      const since = new Date();
      since.setDate(since.getDate() - input.days);

      const snapshot = await generationsCol()
        .where('createdAt', '>=', since)
        .orderBy('createdAt', 'desc')
        .limit(1000)
        .get();

      const records = snapshot.docs.map((doc) => doc.data());

      // Aggregate by model
      const byModel = new Map<
        string,
        {
          count: number;
          completed: number;
          failed: number;
          totalProviderCostUsd: number;
          totalUserPriceUsd: number;
          totalMarginUsd: number;
          totalCreditsCharged: number;
          totalLatencyMs: number;
        }
      >();

      let autoCount = 0;
      let manualCount = 0;

      for (const r of records) {
        const modelId = r.finalModelId || 'unknown';
        const existing = byModel.get(modelId) || {
          count: 0,
          completed: 0,
          failed: 0,
          totalProviderCostUsd: 0,
          totalUserPriceUsd: 0,
          totalMarginUsd: 0,
          totalCreditsCharged: 0,
          totalLatencyMs: 0,
        };

        existing.count++;
        if (r.status === 'completed') existing.completed++;
        if (r.status === 'failed') existing.failed++;
        existing.totalProviderCostUsd += r.providerCostUsd || 0;
        existing.totalUserPriceUsd += r.fiatPriceUsd || 0;
        existing.totalMarginUsd += r.marginUsd || 0;
        existing.totalCreditsCharged += r.creditsCharged || 0;
        existing.totalLatencyMs += r.latencyMs || 0;

        byModel.set(modelId, existing);

        if (r.routingMode === 'auto') autoCount++;
        else manualCount++;
      }

      const modelStats = Array.from(byModel.entries()).map(([modelId, stats]) => ({
        modelId,
        modelName: getModelById(modelId)?.displayName || modelId,
        ...stats,
        avgLatencyMs: stats.count > 0 ? Math.round(stats.totalLatencyMs / stats.count) : 0,
        failureRate: stats.count > 0 ? Math.round((stats.failed / stats.count) * 100) : 0,
      }));

      // Compute totals
      const totalProviderCost = modelStats.reduce((s, m) => s + m.totalProviderCostUsd, 0);
      const totalUserRevenue = modelStats.reduce((s, m) => s + m.totalUserPriceUsd, 0);
      const totalMargin = modelStats.reduce((s, m) => s + m.totalMarginUsd, 0);
      const totalCreditsCharged = modelStats.reduce((s, m) => s + m.totalCreditsCharged, 0);

      return {
        period: `${input.days} days`,
        totalGenerations: records.length,
        autoRouted: autoCount,
        manualSelected: manualCount,
        autoPercentage: records.length > 0 ? Math.round((autoCount / records.length) * 100) : 0,
        financials: {
          totalProviderCostUsd: Math.round(totalProviderCost * 100) / 100,
          totalUserRevenueUsd: Math.round(totalUserRevenue * 100) / 100,
          totalMarginUsd: Math.round(totalMargin * 100) / 100,
          marginPercentage:
            totalUserRevenue > 0 ? Math.round((totalMargin / totalUserRevenue) * 100) : 0,
          totalCreditsCharged: totalCreditsCharged,
        },
        modelStats: modelStats.sort((a, b) => b.count - a.count),
      };
    }),

  /**
   * Admin: Backfill gallery — scan all completed videoGenerations that have no
   * corresponding content doc and create one for each.
   */
  adminBackfillGallery: adminProcedure
    .input(
      z
        .object({
          dryRun: z.boolean().default(false),
        })
        .optional()
    )
    .mutation(async ({ input }) => {
      const dryRun = input?.dryRun ?? false;

      // 1. Fetch all completed generations with a videoUrl
      const genSnap = await generationsCol().where('status', '==', 'completed').get();

      const completedGens = genSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as any)
        .filter((g: any) => g.videoUrl);

      if (completedGens.length === 0) {
        return { created: 0, total: 0, dryRun };
      }

      // 2. Fetch all content docs that already have a generationId or matching URL
      const contentSnap = await db.collection('content').get();
      const existingGenIds = new Set<string>();
      const existingUrls = new Set<string>();
      for (const doc of contentSnap.docs) {
        const data = doc.data();
        if (data.generationId) existingGenIds.add(data.generationId);
        if (data.mediaUrl) existingUrls.add(data.mediaUrl);
      }

      // 3. Find generations missing from content
      const missing = completedGens.filter(
        (g: any) => !existingGenIds.has(g.id) && !existingUrls.has(g.videoUrl)
      );

      if (dryRun) {
        return { created: 0, wouldCreate: missing.length, total: completedGens.length, dryRun };
      }

      // 4. Batch-create content entries
      let created = 0;
      const BATCH_SIZE = 400;
      for (let i = 0; i < missing.length; i += BATCH_SIZE) {
        const batch = db.batch();
        const chunk = missing.slice(i, i + BATCH_SIZE);
        for (const gen of chunk) {
          const ref = db.collection('content').doc();
          const createdAt = gen.createdAt?.toDate?.() ?? gen.createdAt ?? new Date();
          batch.set(
            ref,
            buildGalleryDoc({
              creatorUid: gen.userId,
              mediaUrl: gen.permanentVideoUrl || gen.videoUrl,
              thumbnailUrl: gen.imageUrl || null,
              mediaType: 'ai-video',
              title: gen.originalPrompt || gen.prompt || 'Generated Video',
              description: gen.originalPrompt || gen.prompt || '',
              universeId: gen.universeId ?? null,
              generationId: gen.id,
              generationModel: gen.finalModelId || gen.model || '',
              createdAt,
            })
          );
          created++;
        }
        await batch.commit();
      }

      return {
        created,
        total: completedGens.length,
        alreadyExisted: completedGens.length - missing.length,
        dryRun,
      };
    }),

  // ── Legacy FAL-compatible endpoints ─────────────────────────────────
  // These mirror fal.* procedures so the frontend can call generation.*
  // with the same signatures.

  generateVideo: protectedProcedure
    .input(
      z.object({
        prompt: z.string().min(1),
        model: z
          .enum([
            // Text-to-Video
            'fal-ai/hunyuan-video',
            'fal-ai/ltx-video',
            'fal-ai/cogvideox-5b',
            'fal-ai/runway-gen3',
            'fal-ai/veo3.1/fast',
            'fal-ai/veo3.1',
            'fal-ai/veo3.1/lite',
            'fal-ai/sora-2/text-to-video',
            'fal-ai/sora-2/text-to-video/pro',
            'fal-ai/kling-video/v2.5-turbo/pro/text-to-video',
            'fal-ai/wan-25-preview/text-to-video',
            'fal-ai/wan/v2.7/text-to-video',
            'fal-ai/pixverse/v6/text-to-video',
            // Image-to-Video
            'fal-ai/veo3.1/fast/image-to-video',
            'fal-ai/veo3.1/image-to-video',
            'fal-ai/veo3.1/lite/image-to-video',
            'fal-ai/kling-video/v2.5-turbo/pro/image-to-video',
            'fal-ai/kling-video/v3/pro/image-to-video',
            'fal-ai/wan-25-preview/image-to-video',
            'fal-ai/wan/v2.7/image-to-video',
            'fal-ai/sora-2/image-to-video',
            'fal-ai/sora-2/image-to-video/pro',
            'fal-ai/pixverse/v6/image-to-video',
            // Seedance 2.0
            'bytedance/seedance-2.0/text-to-video',
            'bytedance/seedance-2.0/image-to-video',
            'bytedance/seedance-2.0/fast/text-to-video',
            'bytedance/seedance-2.0/fast/image-to-video',
            'bytedance/seedance-2.0/reference-to-video',
            'bytedance/seedance-2.0/fast/reference-to-video',
            // Google-direct Veo (calls the Google API directly via GOOGLE_API_KEY — NOT FAL).
            // Single dual-mode registry id; the branch picks t2v/i2v from imageUrl presence.
            'veo-31-preview-google',
            'veo-31-fast-preview-google',
            'veo-31-lite-preview-google',
            'veo-30-google',
            'veo-30-fast-google',
          ])
          .optional(),
        imageUrl: z.string().url().optional(),
        duration: z.number().min(1).max(20).optional(),
        fps: z.number().min(8).max(30).optional(),
        width: z.number().min(256).max(1920).optional(),
        height: z.number().min(256).max(1080).optional(),
        guidanceScale: z.number().min(1).max(20).optional(),
        numInferenceSteps: z.number().min(10).max(50).optional(),
        aspectRatio: z.enum(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'auto']).optional(),
        motionStrength: z.number().min(1).max(255).optional(),
        negativePrompt: z.string().optional(),
        cfgScale: z.number().min(0.1).max(2.0).optional(),
        resolution: z.enum(['480p', '720p', '1080p', 'auto']).optional(),
        enablePromptExpansion: z.boolean().optional(),
        generateAudio: z.boolean().optional(),
        endImageUrl: z.string().url().optional(),
        seed: z.number().optional(),

        // Scene Controls (Node Editor Expansion v1)
        cameraPreset: z.string().nullable().optional(),
        cameraIntensity: z.enum(['subtle', 'standard', 'pronounced']).optional(),
        castMemberIds: z.array(z.string()).max(5).optional(),
        stylePreset: z.string().nullable().optional(),
        startFrameUrl: z.string().url().optional(),

        universeId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      input.prompt = sanitizePrompt(input.prompt);
      if (input.negativePrompt) input.negativePrompt = sanitizePrompt(input.negativePrompt);

      await deductCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video, 'video');
      const startTime = Date.now();

      // Scene Controls: Apply style preset to prompt
      let prompt = input.prompt;
      if (input.stylePreset) {
        prompt = applyStyleToPrompt(prompt, input.stylePreset as StylePresetId);
      }

      // Scene Controls: Resolve cast member reference images
      let castRefUrls: string[] = [];
      if (input.castMemberIds && input.castMemberIds.length > 0 && db) {
        try {
          const castDocs = await Promise.all(
            input.castMemberIds.map((cid) => db.collection('castMembers').doc(cid).get())
          );
          castRefUrls = castDocs
            .filter((doc) => doc.exists)
            .flatMap((doc) => doc.data()?.referenceImageUrls || [])
            .filter(Boolean);
        } catch {
          /* non-fatal */
        }
      }

      // Scene Controls: Start frame URL as input image for keyframe handoff
      if (input.startFrameUrl && !input.imageUrl) {
        input.imageUrl = input.startFrameUrl;
      }

      let result;
      // Dispatch: Google-direct Veo → Google API; Seedance → ByteDance; everything else → FAL.
      // Declared outside the try block — the post-generation storage mirror
      // below needs to know isGoogle too, and needs the same resolved key
      // (BYOK or platform) that created the file so it can re-authenticate
      // against Google's key-scoped Files API when downloading it.
      const isGoogle = input.model?.endsWith('-google');
      let resolvedGoogleKey: string | undefined;
      try {
        const isByteDance = input.model?.startsWith('bytedance/');

        // Scene Controls: Camera preset translation
        let cameraParams: Record<string, any> = {};
        let cameraPromptSuffix = '';
        if (input.cameraPreset) {
          const translated = translateCameraPreset(
            isByteDance ? 'bytedance' : 'fal',
            input.cameraPreset as CameraPresetId,
            (input.cameraIntensity as CameraIntensity) || 'standard'
          );
          cameraParams = translated.providerParams;
          cameraPromptSuffix = translated.promptSuffix;
        }

        if (cameraPromptSuffix) {
          prompt = `${prompt}, ${cameraPromptSuffix}`;
        }

        // Determine ByteDance mode (accounting for cast reference images)
        let bdMode: 'text_to_video' | 'image_to_video' | 'reference_to_video' = 'text_to_video';
        if (isByteDance) {
          if (input.model?.includes('reference') || castRefUrls.length > 0) {
            bdMode = 'reference_to_video';
          } else if (input.imageUrl) {
            bdMode = 'image_to_video';
          }
        }

        // BYOK lookup — google for Veo-direct, bytedance for ByteDance, fal for FAL
        let bdApiKey: string | undefined;
        let falApiKey: string | undefined;
        const { resolveProviderKey } = await import('../../lib/byok');
        if (isGoogle) {
          // BYOK-only: no platform GOOGLE_API_KEY fallback — a missing key means we can't dispatch.
          const googleKey = await resolveProviderKey(ctx.user.uid, 'google');
          resolvedGoogleKey = googleKey;
          if (!googleKey) {
            await refundCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video);
            throw new NoKeyAvailableError(
              'google',
              'No Google AI API key on file — add one at /settings/api-keys to use Veo.'
            );
          }
          const gModel = getModelById(input.model!);
          if (!gModel?.googleModelId) {
            await refundCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video);
            throw new Error(`Unknown Google video model: ${input.model}`);
          }
          const { veoGenerate } = await import('../../services/gemini');
          const gReso: '720p' | '1080p' = input.resolution === '1080p' ? '1080p' : '720p';
          const veoRes = await veoGenerate({
            apiKey: googleKey,
            model: gModel.googleModelId,
            prompt,
            imageUrl: input.imageUrl,
            durationSec: snapToSupportedDuration(input.duration, gModel.supportedDurations),
            resolution: gReso,
            // Veo only supports 16:9 / 9:16 — coerce other aspect ratios.
            aspectRatio: input.aspectRatio === '9:16' ? '9:16' : '16:9',
            withAudio: !!(gModel.supportsAudio && input.generateAudio),
          });
          // Normalize to the { id, status, videoUrl, error } shape the rest of the route expects.
          result = { ...veoRes, id: veoRes.name };
        } else {
          if (isByteDance) {
            bdApiKey = await resolveProviderKey(ctx.user.uid, 'bytedance');
          } else {
            falApiKey = await resolveProviderKey(ctx.user.uid, 'fal');
          }

          result = isByteDance
            ? await bytedanceService.generateVideo({
                prompt,
                model: input.model?.includes('fast')
                  ? 'dreamina-seedance-2-0-fast-260128'
                  : 'dreamina-seedance-2-0-260128',
                mode: bdMode,
                imageUrl: input.imageUrl,
                endImageUrl: input.endImageUrl,
                referenceImages:
                  castRefUrls.length > 0
                    ? castRefUrls.map((url) => ({ url, role: 'subject' as const }))
                    : undefined,
                duration: input.duration,
                aspectRatio: input.aspectRatio,
                resolution: input.resolution,
                audio: input.generateAudio,
                negativePrompt: input.negativePrompt,
                seed: input.seed,
                ...cameraParams,
                apiKey: bdApiKey,
              })
            : await falService.generateVideo({
                ...input,
                // Google ids are handled in the isGoogle branch above; never reach FAL.
                model: input.model as Exclude<typeof input.model, `${string}-google`>,
                prompt,
                apiKey: falApiKey,
              });
        }
      } catch (genError) {
        await refundCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video);
        throw genError;
      }
      if (result.status === 'failed' || result.error) {
        throw new Error(result.error || 'Video generation failed');
      }

      // Google-direct Veo hands back a private, key-scoped Files API URL —
      // a <video> tag can't attach the auth header it needs, so it renders
      // blank, and it 404s within ~48h regardless. Mirror it to permanent
      // storage now and swap the URL before it ever reaches the client —
      // the same pattern the queue worker already uses for this provider.
      if (isGoogle && result.videoUrl) {
        try {
          const manifest = await getStorageManager().uploadFromUrl(
            result.videoUrl,
            `legacy-video-${result.id || Date.now()}.mp4`,
            ctx.user.uid,
            // BYOK Google keys create files scoped to that key — the Files
            // API 401s a download authenticated with any other key,
            // including the platform's env fallback. Pass the exact key
            // that generated this video so the mirror can re-authenticate.
            { googleApiKey: resolvedGoogleKey }
          );
          const permanentUrl = manifest.uploads[0]?.url;
          if (!permanentUrl) throw new Error('Storage upload returned no URL');
          result = { ...result, videoUrl: permanentUrl };
        } catch (mirrorErr) {
          await refundCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video);
          const msg = mirrorErr instanceof Error ? mirrorErr.message : 'Storage mirror failed';
          console.error(`[legacy video] Google mirror failed for ${result.id}:`, msg);
          throw new Error(
            `Video generated but could not be prepared for playback (${msg}). Credits refunded — please retry.`
          );
        }
      }

      const legacyGenId = result.id || randomUUID();
      saveLegacyVideoRecord({
        id: legacyGenId,
        userId: ctx.user?.uid || 'anonymous',
        prompt: input.prompt,
        model: input.model || 'fal-ai/ltx-video',
        mode: input.imageUrl ? 'image_to_video' : 'text_to_video',
        status: 'completed',
        videoUrl: result.videoUrl,
        duration: input.duration ?? null,
        aspectRatio: input.aspectRatio ?? null,
        resolution: input.resolution ?? null,
        source: 'generation.generateVideo',
        latencyMs: Date.now() - startTime,
        createdAt: new Date(),
        ...(input.universeId ? { universeId: input.universeId } : {}),
      });
      if (result.videoUrl) {
        autoPublishVideoToGallery({
          creatorUid: ctx.user.uid,
          videoUrl: result.videoUrl,
          prompt: input.prompt,
          model: input.model || 'fal-ai/ltx-video',
          universeId: input.universeId,
          generationId: legacyGenId,
          thumbnailUrl: input.imageUrl,
          sourceImageUrl: input.imageUrl,
        }).catch((err: Error) =>
          console.error('[legacy video] gallery publish failed:', err.message)
        );
      }
      return result;
    }),

  veo3ImageToVideo: protectedProcedure
    .input(
      z.object({
        prompt: z.string().min(1),
        imageUrl: z.string().url(),
        duration: z
          .union([z.literal(5), z.literal(10)])
          .optional()
          .default(5),
        aspectRatio: z.enum(['16:9', '9:16', '1:1']).optional().default('16:9'),
        motionStrength: z.number().min(1).max(255).optional().default(127),
        universeId: z.string().optional(),
        stylePreset: z.string().nullable().optional(),
        shotPreset: z.string().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      input.prompt = sanitizePrompt(input.prompt);
      if (input.shotPreset) {
        input.prompt = applyShotToPrompt(input.prompt, input.shotPreset as ShotPresetId);
      }
      if (input.stylePreset) {
        input.prompt = applyStyleToPrompt(input.prompt, input.stylePreset as StylePresetId);
      }
      await deductCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video, 'video_veo3');
      const startTime = Date.now();
      const { resolveProviderKey: resolveVeo3Key } = await import('../../lib/byok');
      const veo3Key = await resolveVeo3Key(ctx.user.uid, 'fal');
      let result;
      try {
        result = await falService.generateVideo({
          prompt: input.prompt,
          imageUrl: input.imageUrl,
          model: 'fal-ai/veo3.1/fast/image-to-video',
          duration: input.duration,
          aspectRatio: input.aspectRatio,
          motionStrength: input.motionStrength,
          apiKey: veo3Key,
        });
      } catch (genError) {
        await refundCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video);
        throw genError;
      }
      if (result.status === 'failed' || result.error) {
        throw new Error(result.error || 'Veo3 video generation failed');
      }
      const veo3GenId = result.id || randomUUID();
      saveLegacyVideoRecord({
        id: veo3GenId,
        userId: ctx.user?.uid || 'anonymous',
        prompt: input.prompt,
        model: 'fal-ai/veo3.1/fast/image-to-video',
        mode: 'image_to_video',
        status: 'completed',
        videoUrl: result.videoUrl,
        duration: input.duration,
        aspectRatio: input.aspectRatio,
        source: 'generation.veo3ImageToVideo',
        latencyMs: Date.now() - startTime,
        createdAt: new Date(),
        ...(input.universeId ? { universeId: input.universeId } : {}),
      });
      if (result.videoUrl) {
        autoPublishVideoToGallery({
          creatorUid: ctx.user.uid,
          videoUrl: result.videoUrl,
          prompt: input.prompt,
          model: 'fal-ai/veo3.1/fast/image-to-video',
          universeId: input.universeId,
          generationId: veo3GenId,
          thumbnailUrl: input.imageUrl,
          sourceImageUrl: input.imageUrl,
        }).catch((err: Error) =>
          console.error('[legacy veo3] gallery publish failed:', err.message)
        );
      }
      return result;
    }),

  klingVideo: protectedProcedure
    .input(
      z.object({
        prompt: z.string().min(1),
        imageUrl: z.string().url(),
        duration: z
          .union([z.literal(5), z.literal(10)])
          .optional()
          .default(5),
        aspectRatio: z.enum(['16:9', '9:16', '1:1']).optional().default('16:9'),
        negativePrompt: z.string().optional(),
        cfgScale: z.number().min(0.1).max(2.0).optional().default(0.5),
        universeId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      input.prompt = sanitizePrompt(input.prompt);
      if (input.negativePrompt) input.negativePrompt = sanitizePrompt(input.negativePrompt);
      await deductCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video, 'video_kling');
      const startTime = Date.now();
      const { resolveProviderKey: resolveKlingKey } = await import('../../lib/byok');
      const klingKey = await resolveKlingKey(ctx.user.uid, 'fal');
      let result;
      try {
        result = await falService.generateVideo({
          prompt: input.prompt,
          imageUrl: input.imageUrl,
          model: 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video',
          duration: input.duration,
          aspectRatio: input.aspectRatio,
          negativePrompt: input.negativePrompt,
          cfgScale: input.cfgScale,
          apiKey: klingKey,
        });
      } catch (genError) {
        await refundCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video);
        throw genError;
      }
      if (result.status === 'failed' || result.error) {
        throw new Error(result.error || 'Kling video generation failed');
      }
      const klingGenId = result.id || randomUUID();
      saveLegacyVideoRecord({
        id: klingGenId,
        userId: ctx.user?.uid || 'anonymous',
        prompt: input.prompt,
        model: 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video',
        mode: 'image_to_video',
        status: 'completed',
        videoUrl: result.videoUrl,
        duration: input.duration,
        aspectRatio: input.aspectRatio,
        source: 'generation.klingVideo',
        latencyMs: Date.now() - startTime,
        createdAt: new Date(),
        ...(input.universeId ? { universeId: input.universeId } : {}),
      });
      if (result.videoUrl) {
        autoPublishVideoToGallery({
          creatorUid: ctx.user.uid,
          videoUrl: result.videoUrl,
          prompt: input.prompt,
          model: 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video',
          universeId: input.universeId,
          generationId: klingGenId,
          thumbnailUrl: input.imageUrl,
          sourceImageUrl: input.imageUrl,
        }).catch((err: Error) =>
          console.error('[legacy kling] gallery publish failed:', err.message)
        );
      }
      return result;
    }),

  wan25ImageToVideo: protectedProcedure
    .input(
      z.object({
        prompt: z.string().min(1),
        imageUrl: z.string().url(),
        duration: z
          .union([z.literal(5), z.literal(10)])
          .optional()
          .default(5),
        resolution: z.enum(['720p', '1080p', 'auto']).optional().default('1080p'),
        negativePrompt: z.string().optional(),
        enablePromptExpansion: z.boolean().optional().default(true),
        universeId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      input.prompt = sanitizePrompt(input.prompt);
      if (input.negativePrompt) input.negativePrompt = sanitizePrompt(input.negativePrompt);
      await deductCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video, 'video_wan25');
      const startTime = Date.now();
      const { resolveProviderKey: resolveWanKey } = await import('../../lib/byok');
      const wanKey = await resolveWanKey(ctx.user.uid, 'fal');
      let result;
      try {
        result = await falService.generateVideo({
          prompt: input.prompt,
          imageUrl: input.imageUrl,
          model: 'fal-ai/wan-25-preview/image-to-video',
          duration: input.duration,
          resolution: input.resolution,
          negativePrompt: input.negativePrompt,
          enablePromptExpansion: input.enablePromptExpansion,
          apiKey: wanKey,
        });
      } catch (genError) {
        await refundCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video);
        throw genError;
      }
      if (result.status === 'failed' || result.error) {
        throw new Error(result.error || 'Wan25 video generation failed');
      }
      const wan25GenId = result.id || randomUUID();
      saveLegacyVideoRecord({
        id: wan25GenId,
        userId: ctx.user?.uid || 'anonymous',
        prompt: input.prompt,
        model: 'fal-ai/wan-25-preview/image-to-video',
        mode: 'image_to_video',
        status: 'completed',
        videoUrl: result.videoUrl,
        duration: input.duration,
        resolution: input.resolution,
        source: 'generation.wan25ImageToVideo',
        latencyMs: Date.now() - startTime,
        createdAt: new Date(),
        ...(input.universeId ? { universeId: input.universeId } : {}),
      });
      if (result.videoUrl) {
        autoPublishVideoToGallery({
          creatorUid: ctx.user.uid,
          videoUrl: result.videoUrl,
          prompt: input.prompt,
          model: 'fal-ai/wan-25-preview/image-to-video',
          universeId: input.universeId,
          generationId: wan25GenId,
          thumbnailUrl: input.imageUrl,
          sourceImageUrl: input.imageUrl,
        }).catch((err: Error) =>
          console.error('[legacy wan25] gallery publish failed:', err.message)
        );
      }
      return result;
    }),

  soraImageToVideo: protectedProcedure
    .input(
      z.object({
        prompt: z.string().min(1, 'Prompt is required for Sora video generation'),
        imageUrl: z.string().url('Valid image URL is required for Sora image-to-video'),
        duration: z
          .union([z.literal(4), z.literal(8), z.literal(12)])
          .optional()
          .default(4),
        aspectRatio: z.enum(['16:9', '9:16', '1:1', 'auto']).optional().default('auto'),
        resolution: z.enum(['720p', '1080p', 'auto']).optional().default('auto'),
        universeId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      input.prompt = sanitizePrompt(input.prompt);
      await deductCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video, 'video_sora');
      const startTime = Date.now();
      const { resolveProviderKey: resolveSoraKey } = await import('../../lib/byok');
      const soraKey = await resolveSoraKey(ctx.user.uid, 'fal');
      let result;
      try {
        result = await falService.generateVideo({
          prompt: input.prompt,
          imageUrl: input.imageUrl,
          model: 'fal-ai/sora-2/image-to-video',
          duration: input.duration,
          aspectRatio: input.aspectRatio,
          resolution: input.resolution,
          apiKey: soraKey,
        });
      } catch (genError) {
        await refundCredits(ctx.user.uid, LEGACY_CREDIT_COSTS.video);
        throw genError;
      }
      if (result.status === 'failed' || result.error) {
        throw new Error(result.error || 'Sora video generation failed');
      }
      const soraGenId = result.id || randomUUID();
      saveLegacyVideoRecord({
        id: soraGenId,
        userId: ctx.user?.uid || 'anonymous',
        prompt: input.prompt,
        model: 'fal-ai/sora-2/image-to-video',
        mode: 'image_to_video',
        status: 'completed',
        videoUrl: result.videoUrl,
        duration: input.duration,
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        source: 'generation.soraImageToVideo',
        latencyMs: Date.now() - startTime,
        createdAt: new Date(),
        ...(input.universeId ? { universeId: input.universeId } : {}),
      });
      if (result.videoUrl) {
        autoPublishVideoToGallery({
          creatorUid: ctx.user.uid,
          videoUrl: result.videoUrl,
          prompt: input.prompt,
          model: 'fal-ai/sora-2/image-to-video',
          universeId: input.universeId,
          generationId: soraGenId,
          thumbnailUrl: input.imageUrl,
          sourceImageUrl: input.imageUrl,
        }).catch((err: Error) =>
          console.error('[legacy sora] gallery publish failed:', err.message)
        );
      }
      return result;
    }),

  /**
   * Legacy status shape for a generation, read from its saved record. Owner only.
   * New clients should use `jobStatus`.
   */
  getStatus: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const doc = await generationsCol().doc(input.id).get();
      const d = doc.data();
      // Same answer for missing and someone else's, so ids can't be probed.
      if (!doc.exists || d?.userId !== ctx.user.uid) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Generation not found' });
      }
      return {
        id: doc.id,
        status: (d?.status ?? 'queued') as string,
        videoUrl: (d?.permanentVideoUrl ?? d?.videoUrl) as string | undefined,
        error:
          d?.status === 'failed' ? ((d.failureReason ?? 'Generation failed') as string) : undefined,
      };
    }),
});

// ── Fallback Helper ───────────────────────────────────────────────────

async function attemptFallback(
  input: z.infer<typeof generateInputSchema>,
  failedModelId: string,
  generationId: string,
  callerUid?: string
): Promise<{ videoUrl: string; fallbackModelId: string } | null> {
  // Get fallback candidates
  const candidates = getModelsForMode(input.mode).filter(
    (m) => m.id !== failedModelId && m.isEnabled && !GPU_PROVIDERS.has(m.provider)
  );

  // Sort by quality score descending, then cost ascending
  candidates.sort((a, b) => {
    const qualityDiff =
      ({ draft: 1, standard: 2, premium: 3 }[b.qualityTier] || 0) -
      ({ draft: 1, standard: 2, premium: 3 }[a.qualityTier] || 0);
    if (qualityDiff !== 0) return qualityDiff;
    return a.creditCost - b.creditCost;
  });

  // Try up to 2 fallbacks
  for (const candidate of candidates.slice(0, 2)) {
    try {
      console.log(`Attempting fallback: ${failedModelId} -> ${candidate.id}`);

      const result = await dispatchGeneration(candidate, input, undefined, callerUid);

      if (result.status === 'completed' && result.videoUrl) {
        markProviderHealthy(candidate.provider);
        return { videoUrl: result.videoUrl, fallbackModelId: candidate.id };
      }
    } catch (err) {
      console.error(`Fallback ${candidate.id} also failed:`, err);
      // A budget/kill-switch refusal says nothing about the provider's health.
      if (!isBudgetRefusal(err)) markProviderUnhealthy(candidate.provider);
    }
  }

  return null;
}
