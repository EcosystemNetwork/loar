/**
 * Generation Worker — processes video/image generation jobs from the BullMQ queue.
 *
 * Can be run as a separate process for horizontal scaling:
 *   node --loader tsx apps/server/src/workers/generation.worker.ts
 *
 * Or imported and started within the main server process for simpler deployments.
 */

import { Worker, type Job } from 'bullmq';
import {
  QUEUE_NAMES,
  type GenerationJobData,
  type GenerationJobResult,
  type UploadJobData,
} from '../lib/queue';
import { getCircuitBreaker, CircuitOpenError } from '../lib/circuit-breaker';
import { recordAiGeneration, recordStorageUpload } from '../lib/metrics';
import { withCostScope } from '../services/cost-tracker/scope';
import { recordProviderCost } from '../services/cost-tracker';
import { runReleasingSpendHold } from '../lib/video-budget';

// ── Connection ─────────────────────────────────────────────────────────

function getConnectionOpts() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required for generation worker');

  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: parseInt(url.port || '6379', 10),
    password: url.password || undefined,
    username: url.username || undefined,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}

// ── Worker Logic ───────────────────────────────────────────────────────

async function processGenerationBody(
  job: Job<GenerationJobData, GenerationJobResult>
): Promise<GenerationJobResult> {
  const { data } = job;
  const startTime = Date.now();

  // Late imports so env vars are loaded
  const { db } = await import('../lib/firebase');
  const { falService } = await import('../services/fal');
  const { bytedanceService } = await import('../services/bytedance');
  const { getModelById, markProviderHealthy, markProviderUnhealthy } =
    await import('../services/video-models');
  const { getStorageManager } = await import('../services/storage');
  const { signWithProvenance } = await import('../services/provenance');
  const { createAttachment } = await import('../routers/media/media.handlers');
  const { finalizeGenerationFailure, logFailedRefund } = await import('../lib/refund-audit');
  const { trackQuests, trackModelUsage } = await import('../services/quest-tracker');
  const { translateCameraPreset, applyStyleToPrompt } = await import('../services/scene-controls');

  const model = getModelById(data.finalModelId);
  if (!model) {
    throw new Error(`Model ${data.finalModelId} not found`);
  }

  const generationsCol = db.collection('videoGenerations');
  const breaker = getCircuitBreaker(model.provider);
  const finalizeFailure = async (failureReason: string, latencyMs: number) => {
    try {
      const outcome = await finalizeGenerationFailure(db, {
        userId: data.userId,
        generationId: data.generationId,
        creditsCharged: data.creditsCharged,
        failureReason,
        latencyMs,
      });
      if (outcome === 'refunded') {
        const { recordCreditsTx } = await import('../lib/metrics');
        recordCreditsTx('refund', 'success');
      }
      return outcome;
    } catch (refundErr) {
      if (data.creditsCharged > 0) {
        const { recordCreditsTx } = await import('../lib/metrics');
        recordCreditsTx('refund', 'failure');
        console.error(`CRITICAL: Credit refund failed for ${data.userId}:`, refundErr);
        await logFailedRefund({
          userId: data.userId,
          credits: data.creditsCharged,
          source: 'generation.worker',
          generationId: data.generationId,
          error: refundErr instanceof Error ? refundErr.message : 'Unknown',
        });
      }
      throw refundErr;
    }
  };

  // Update status to running
  await job.updateProgress(10);
  // Cancelled while it sat in the queue (or before this worker picked it up):
  // don't flip it back to running or spend a provider call on it. Same for one
  // already completed: the queue is only retrying because the last worker died
  // before acknowledging the job.
  const settled = await db.runTransaction(async (tx) => {
    const ref = generationsCol.doc(data.generationId);
    const snap = await tx.get(ref);
    const current = snap.data();
    if (current?.status === 'cancelled') return { status: 'cancelled' as const };
    if (current?.status === 'completed') {
      return { status: 'completed' as const, videoUrl: current.videoUrl as string | undefined };
    }
    tx.update(ref, { status: 'running' });
    return null;
  });
  if (settled) {
    return {
      generationId: data.generationId,
      ...settled,
      wasFallback: false,
      latencyMs: Date.now() - startTime,
    };
  }

  // Populated by the `google` dispatch branch below with the exact BYOK/pool
  // key used to create the file — Gemini Files API downloads are scoped to
  // the key that created them, so the rehost fetch below must reuse this
  // key rather than re-reading process.env.GOOGLE_API_KEY (which may be
  // unset, or may simply be a different key than the one that generated
  // this particular file).
  let googleApiKeyForRehost: string | undefined;

  try {
    // Execute generation through circuit breaker
    const result = await breaker.execute(async () => {
      await job.updateProgress(20);

      const input = data.input as any;

      // Rendered on the user's own GPU and already stored.
      if (data.gpuResult) {
        return {
          id: data.generationId,
          status: 'completed',
          videoUrl: data.gpuResult.url,
          error: undefined,
        };
      }

      // Apply scene controls
      if (input.stylePreset) {
        input.prompt = applyStyleToPrompt(input.prompt, input.stylePreset);
      }
      // ByteDance returns an empty suffix except for trick shots.
      if (input.cameraPreset) {
        const cam = translateCameraPreset(
          model.provider,
          input.cameraPreset,
          input.cameraIntensity || 'standard'
        );
        if (cam.promptSuffix) input.prompt = `${input.prompt}, ${cam.promptSuffix}`;
      }
      if (input.startFrameUrl && !input.imageUrl) {
        input.imageUrl = input.startFrameUrl;
        input.mode = 'image_to_video';
      }

      await job.updateProgress(30);

      // Dispatch to provider
      if (model.provider === 'google') {
        // Veo 2 / 3 / 3.1 direct — was previously unhandled here (this
        // branch is new), which meant a Google-Direct Veo job silently fell
        // through to falService.generateVideo() with no falModelId and
        // failed. dispatchGoogleVeo also auto-retries on a same-provider
        // fallback tier when Google returns a 429/RESOURCE_EXHAUSTED quota
        // error, mirroring the inline dispatch path.
        const { resolveProviderKey: resolveGoogle } = await import('../lib/byok');
        const { dispatchGoogleVeo } = await import('../services/video-models/google-veo-dispatch');
        const googleApiKey = await resolveGoogle(data.userId, 'google');
        if (!googleApiKey) {
          return {
            status: 'failed',
            error: 'GOOGLE_API_KEY is not configured — set one in /settings/api-keys',
            videoUrl: undefined,
          };
        }
        googleApiKeyForRehost = googleApiKey;
        const googleResult = await dispatchGoogleVeo(
          model,
          {
            prompt: input.prompt,
            imageUrl: input.imageUrl ?? data.resolvedCastUrls?.[0],
            durationSec: input.durationSec,
            resolution: input.resolution,
            aspectRatio: input.aspectRatio === '9:16' ? '9:16' : '16:9',
            audio: input.audio,
            mode: input.mode === 'image_to_video' ? 'image_to_video' : 'text_to_video',
          },
          googleApiKey
        );
        if (googleResult.wasFallback) {
          console.warn(
            `[worker] ${model.id} was quota-exhausted — completed on Google fallback tier ${googleResult.modelUsed} instead`
          );
        }
        return googleResult;
      }

      if (model.provider === 'pollo') {
        const { resolveProviderKey: resolvePollo } = await import('../lib/byok');
        const { dispatchPollo } = await import('../services/video-models/pollo-dispatch');
        const polloKey = await resolvePollo(data.userId, 'pollo');
        return dispatchPollo(
          model,
          {
            prompt: input.prompt,
            imageUrl: input.imageUrl,
            endImageUrl: input.endFrameUrl,
            referenceImageUrls: data.resolvedCastUrls,
            durationSec: input.durationSec,
            resolution: input.resolution,
            aspectRatio: input.aspectRatio,
            audio: input.audio,
            negativePrompt: input.negativePrompt,
          },
          polloKey
        );
      }

      if (model.provider === 'bytedance') {
        const { resolveProviderKey: resolveBd } = await import('../lib/byok');
        const bdApiKey = await resolveBd(data.userId, 'bytedance');
        return bytedanceService.generateVideo({
          prompt: input.prompt,
          model: model.bytedanceModelId || 'seedance-2.0',
          mode:
            input.mode === 'image_to_video' && input.imageUrl
              ? 'image_to_video'
              : data.resolvedCastUrls?.length
                ? 'reference_to_video'
                : 'text_to_video',
          imageUrl: input.imageUrl,
          duration: input.durationSec,
          aspectRatio: input.aspectRatio,
          resolution: input.resolution,
          audio: input.audio,
          negativePrompt: input.negativePrompt,
          referenceImages: data.resolvedCastUrls?.map((url: string) => ({
            url,
            role: 'subject' as const,
          })),
          endImageUrl: input.endFrameUrl,
          apiKey: bdApiKey,
        });
      }

      const { resolveProviderKey } = await import('../lib/byok');
      const falApiKey = await resolveProviderKey(data.userId, 'fal');
      return falService.generateVideo({
        prompt: input.prompt,
        model: model.falModelId as any,
        imageUrl: input.imageUrl,
        duration: input.durationSec,
        aspectRatio: input.aspectRatio,
        resolution:
          input.resolution === '720p' || input.resolution === '1080p' || input.resolution === 'auto'
            ? input.resolution
            : undefined,
        negativePrompt: input.negativePrompt,
        motionStrength: input.motionStrength,
        cfgScale: input.cfgScale,
        enablePromptExpansion: input.enablePromptExpansion,
        generateAudio: input.audio && model.supportsAudio ? true : undefined,
        apiKey: falApiKey,
      });
    });

    await job.updateProgress(70);
    const latencyMs = data.gpuResult?.renderMs ?? Date.now() - startTime;

    if (result.status === 'failed' || result.error || !result.videoUrl) {
      markProviderUnhealthy(model.provider);

      await finalizeFailure(result.error || 'Generation failed', latencyMs);

      recordAiGeneration(model.provider, 'video', 'failure', latencyMs / 1000);

      void import('../lib/analytics').then(({ captureServerEvent }) =>
        captureServerEvent('generation:failed', {
          distinctId: data.userId,
          generationId: data.generationId,
          provider: model.provider,
          kind: 'video',
          modelId: data.finalModelId,
          latencyMs,
          reason: 'provider_failed',
          error: (result.error || 'Generation failed').slice(0, 200),
        })
      );

      return {
        generationId: data.generationId,
        status: 'failed',
        wasFallback: false,
        latencyMs,
        error: result.error || 'Generation failed',
      };
    }

    // Success
    markProviderHealthy(model.provider);
    await job.updateProgress(80);

    // Rehost to permanent storage (IPFS/Filecoin) BEFORE writing the content
    // doc, so the gallery never points to an ephemeral provider URL that will
    // 403 when the short-lived signed URL expires.
    //
    // A single attempt used to fall straight through to the ephemeral URL on
    // any hiccup (a transient network blip, a slow upstream) with nothing but
    // a console.error to show for it — no retry, no record that the doc was
    // now a ticking clock. That's how ~150 docs across the platform (mostly
    // one universe's video library) silently rotted once their providers'
    // presigned URLs expired, with no signal until users started seeing
    // broken players. Retry a few times before giving up, and if it still
    // fails, mark the doc so it's queryable/repairable before it goes dead
    // instead of only after.
    let permanentUrl: string | null = data.gpuResult?.url ?? null;
    let storageContentHash: string | null = data.gpuResult?.contentHash ?? null;
    let mirrorAttempts = 0;
    let lastMirrorError: unknown;
    const MAX_MIRROR_ATTEMPTS = 3;
    while (mirrorAttempts < MAX_MIRROR_ATTEMPTS && permanentUrl === null) {
      mirrorAttempts++;
      try {
        const manager = getStorageManager();
        const filename = `generation-${data.generationId}.mp4`;
        // Google's Gemini Files API (Google-direct Veo) scopes downloads to
        // the API key that created them — an unauthenticated fetch, or one
        // authenticated with a *different* key (e.g. the platform pool key
        // when this file was generated with a user's BYOK key), 403s here.
        // Reuse the exact key the dispatch used; only fall back to the pool
        // env var if that key somehow never got captured.
        const isGeminiFilesHost = (() => {
          try {
            return new URL(result.videoUrl!).hostname === 'generativelanguage.googleapis.com';
          } catch {
            return false;
          }
        })();
        const geminiRehostKey = googleApiKeyForRehost || process.env.GOOGLE_API_KEY;
        if (isGeminiFilesHost && !geminiRehostKey) {
          // No key available to re-fetch this file at all — persisting the raw
          // ephemeral URL below is guaranteed to 403 in every viewer's browser
          // (Google requires the creating key on every download). Surface this
          // loudly instead of silently falling through.
          console.error(
            `[worker] no Google API key available to rehost ${data.generationId} — ` +
              `gallery/content doc will fall back to an ephemeral Gemini Files URL that will 403 for viewers`
          );
        }
        const response = await fetch(result.videoUrl!, {
          headers:
            isGeminiFilesHost && geminiRehostKey
              ? { 'x-goog-api-key': geminiRehostKey }
              : undefined,
        });
        if (!response.ok) {
          throw new Error(`Source fetch failed: ${response.status} ${response.statusText}`);
        }
        const arrayBuf = await response.arrayBuffer();
        const rawBuffer: Buffer = Buffer.from(new Uint8Array(arrayBuf));

        const videoBuffer = await signWithProvenance(rawBuffer, filename, {
          model: data.finalModelId,
          prompt: data.originalPrompt,
          generatedAt: new Date().toISOString(),
          mimeType: 'video/mp4',
        });

        const manifest = await manager.upload(videoBuffer, filename, 'video/mp4', data.userId);
        permanentUrl = manifest.uploads[0]?.url ?? null;
        storageContentHash = manifest.contentHash;
      } catch (err) {
        lastMirrorError = err;
        if (mirrorAttempts < MAX_MIRROR_ATTEMPTS) {
          console.warn(
            `[worker] storage persist attempt ${mirrorAttempts}/${MAX_MIRROR_ATTEMPTS} failed for ${data.generationId}, retrying:`,
            err
          );
          await new Promise((r) => setTimeout(r, 1000 * mirrorAttempts));
        }
      }
    }
    if (permanentUrl === null) {
      console.error(
        `[worker] storage persist failed for ${data.generationId} after ${mirrorAttempts} attempts:`,
        lastMirrorError
      );
      // Fall through — content doc will use the ephemeral URL rather than fail the job.
    }

    const finalMediaUrl = permanentUrl ?? result.videoUrl!;

    // Record provider spend to the cost ledger. The admission layer already
    // computed the per-job providerCostUsd from the model's rate card; we
    // log it against the originating user + universe for margin tracking.
    if (data.providerCostUsd > 0) {
      await recordProviderCost({
        provider: (model.provider as any) === 'bytedance' ? 'bytedance' : 'fal',
        model: data.finalModelId,
        kind: 'video_gen',
        costUsd: data.providerCostUsd,
        extra: {
          generationId: data.generationId,
          latencyMs,
          creditsCharged: data.creditsCharged,
          fiatPriceUsd: data.fiatPriceUsd,
          loarPriceUsd: data.loarPriceUsd,
        },
      });
    }

    // A cancel that landed while the provider call was in flight wins: the
    // provider bill is already recorded above, but the result is discarded and
    // the record stays `cancelled` (no completion write, no auto-attach).
    const completionData = {
      status: 'completed',
      videoUrl: finalMediaUrl,
      ephemeralVideoUrl: result.videoUrl, // kept for debugging / provenance audit
      ...(permanentUrl
        ? { permanentVideoUrl: permanentUrl }
        : // The upload above failed, so videoUrl now holds the provider's signed
          // URL — it will 403 within hours and the bytes are gone for good.
          // Mark it explicitly: without this the doc looks identical to a
          // healthy one, so nothing can find it to retry while the asset is
          // still alive. `scripts/backfill-ephemeral-generations.ts` sweeps these.
          { storagePersisted: false, needsRehost: true, rehostFailedAt: new Date() }),
      ...(storageContentHash ? { storageContentHash, storagePersisted: true } : {}),
      latencyMs,
      completedAt: new Date(),
    };
    const wroteCompletion = await db.runTransaction(async (tx) => {
      const ref = generationsCol.doc(data.generationId);
      const snap = await tx.get(ref);
      if (snap.exists && snap.data()?.status === 'cancelled') return false;
      tx.update(ref, completionData);
      return true;
    });
    if (!wroteCompletion) {
      return {
        generationId: data.generationId,
        status: 'cancelled',
        wasFallback: false,
        latencyMs,
      };
    }

    if (!permanentUrl) {
      console.error(
        `[worker] ${data.generationId} completed with an EPHEMERAL url — asset will expire. ` +
          `Flagged needsRehost=true.`
      );
      recordStorageUpload('all', 'failure');
    }

    // Fire background tasks (best-effort, non-blocking)
    // Auto-attach to entity
    if (data.input.entityId) {
      try {
        const entityDoc = await db.collection('entities').doc(data.input.entityId).get();
        if (entityDoc.exists && entityDoc.data()?.creator === data.userId) {
          await createAttachment(data.userId, {
            contentHash: `gen:${data.generationId}:video`,
            originalFilename: `generation-${data.generationId}.mp4`,
            mimeType: 'video/mp4',
            size: 0,
            url: result.videoUrl!,
            targetType: 'entity',
            targetId: data.input.entityId,
            targetName: entityDoc.data()?.name ?? '',
            category: 'video',
            label: data.originalPrompt.slice(0, 80),
            generationId: data.generationId,
          });
        }
      } catch (err) {
        console.error('Failed to auto-attach video:', err);
      }
    }

    await job.updateProgress(90);

    // Auto-publish to gallery — use the permanent URL when rehost succeeded
    // so the gallery doc never stores an expiring provider URL.
    let contentDocId: string | null = null;
    try {
      const contentRef = await db.collection('content').add({
        title: (data.originalPrompt || '').slice(0, 100) || 'Generated Video',
        description: data.originalPrompt || '',
        mediaUrl: finalMediaUrl,
        thumbnailUrl: data.input.imageUrl || null,
        mediaType: 'ai-video',
        classification: 'original',
        tags: [],
        ipDeclaration: {
          isOriginal: true,
          usesCopyrightedMaterial: false,
          license: 'all-rights-reserved',
        },
        visibility: 'public',
        creatorUid: data.userId,
        ...(data.input.universeId ? { universeId: data.input.universeId } : {}),
        createdAt: new Date(),
        updatedAt: new Date(),
        views: 0,
        likes: 0,
        reviewStatus: 'not_required',
        generationId: data.generationId,
        generationModel: data.finalModelId,
        ...(storageContentHash ? { storageContentHash } : {}),
      });
      contentDocId = contentRef.id;
    } catch (err) {
      console.error('[worker] gallery publish failed:', err);
    }

    // Enqueue VLM extraction + moderation — runs asynchronously, writes
    // vlmExtractions/ + flags/ + (optionally) contentStatus='under_review'.
    // Gated by VLM_MODERATION_ON_GENERATION=true because a per-generation
    // Gemini pass adds real cost. Turn on before mainnet.
    if (contentDocId && process.env.VLM_MODERATION_ON_GENERATION === 'true') {
      try {
        const { getVlmQueue } = await import('../lib/queue');
        const { randomUUID } = await import('node:crypto');
        const jobId = `vlm_${randomUUID()}`;
        await getVlmQueue().add(
          'extract',
          {
            jobId,
            kind: 'extract',
            creatorUid: data.userId,
            input: {
              assetType: 'video',
              mediaUrl: finalMediaUrl,
              mimeType: 'video/mp4',
              contentId: contentDocId,
              generationId: data.generationId,
              universeAddress: data.input.universeId ?? null,
            },
          },
          { jobId }
        );
      } catch (err) {
        console.warn('[worker] VLM moderation enqueue failed:', err);
      }
    }

    // Track quests
    try {
      await trackQuests(data.userId, [
        { questId: 'first_generation' },
        { questId: 'daily_generation' },
        { questId: 'generate_5_videos' },
        { questId: 'generate_100_videos' },
        ...(data.input.routingMode === 'auto' ? [{ questId: 'smart_auto_10' }] : []),
      ]);
      await trackModelUsage(data.userId, data.finalModelId);
    } catch {
      // Best-effort
    }

    // Auto-enqueue VLM extraction post-success so every new asset gets a
    // scene index + moderation risk score. Non-blocking — failure here
    // does not affect the generation result.
    if (process.env.GOOGLE_API_KEY && process.env.VLM_AUTO_EXTRACT !== 'false' && finalMediaUrl) {
      try {
        const { randomUUID } = await import('node:crypto');
        const { getVlmQueue } = await import('../lib/queue');
        const jobId = `vlm_${randomUUID()}`;
        const vlmInput = {
          assetType: 'video' as const,
          mediaUrl: finalMediaUrl,
          contentId: data.generationId,
          generationId: data.generationId,
          universeAddress: data.input.universeId ?? null,
          options: { model: 'gemini-2.5-flash' },
        };
        await db
          .collection('vlmJobs')
          .doc(jobId)
          .set({
            jobId,
            kind: 'extract',
            status: 'pending',
            creatorUid: data.userId.toLowerCase(),
            input: vlmInput,
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          });
        await getVlmQueue().add(
          'extract',
          {
            jobId,
            kind: 'extract',
            creatorUid: data.userId.toLowerCase(),
            scope: {
              userId: data.userId.toLowerCase(),
              apiKeyId: null,
              aiAgentId: null,
              universeAddress: data.input.universeId ?? null,
              route: 'worker:generation-post-hook',
              requestId: jobId,
            },
            input: vlmInput,
          },
          { jobId }
        );
      } catch (err) {
        console.error('[worker] VLM auto-extract enqueue failed:', err);
      }
    }

    await job.updateProgress(100);

    recordAiGeneration(model.provider, 'video', 'success', latencyMs / 1000);

    // PostHog: generation:completed closes the creator-success funnel
    // (signup → login → admitted → completed → published). Latency on the
    // event lets us analyse slow-generation impact on retention.
    void import('../lib/analytics').then(({ captureServerEvent }) =>
      captureServerEvent('generation:completed', {
        distinctId: data.userId,
        generationId: data.generationId,
        provider: model.provider,
        kind: 'video',
        modelId: data.finalModelId,
        latencyMs,
        creditsCharged: data.creditsCharged,
      })
    );

    return {
      generationId: data.generationId,
      status: 'completed',
      videoUrl: result.videoUrl,
      wasFallback: false,
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - startTime;

    if (error instanceof CircuitOpenError) {
      // Don't count circuit-open as a job failure — just requeue with delay.
      // Record the timeout status so Grafana can distinguish provider-unhealthy
      // retries from real failures.
      recordAiGeneration(model.provider, 'video', 'timeout', latencyMs / 1000);
      throw error; // BullMQ will retry after backoff
    }

    await finalizeFailure(error instanceof Error ? error.message : 'Unknown error', latencyMs);

    recordAiGeneration(model.provider, 'video', 'failure', latencyMs / 1000);

    void import('../lib/analytics').then(({ captureServerEvent }) =>
      captureServerEvent('generation:failed', {
        distinctId: data.userId,
        generationId: data.generationId,
        provider: model.provider,
        kind: 'video',
        modelId: data.finalModelId,
        latencyMs,
        reason: 'exception',
        error: (error instanceof Error ? error.message : 'Unknown error').slice(0, 200),
      })
    );

    return {
      generationId: data.generationId,
      status: 'failed',
      wasFallback: false,
      latencyMs,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

// ── Worker Instance ────────────────────────────────────────────────────

let worker: Worker<GenerationJobData, GenerationJobResult> | null = null;
let uploadWorker: Worker<UploadJobData> | null = null;

/**
 * Start the generation worker. Can be called from the main server process
 * or run as a standalone process.
 */
/**
 * Runs the job inside its credit-paid scope (so it may use LOAR's server key
 * when the user paid in credits), then settles the reservation on success.
 * Failures are refunded by `finalizeGenerationFailure`.
 */
async function processPaidGeneration(
  job: Job<GenerationJobData, GenerationJobResult>
): Promise<GenerationJobResult> {
  const { resumePaidScope, reconcile } = await import('../services/credits');
  const { creditReservationId, userId, creditsCharged } = job.data;
  const result = await resumePaidScope(creditReservationId, userId, () =>
    processGenerationBody(job)
  );
  if (creditReservationId && result.status === 'completed') {
    await reconcile({ reservationId: creditReservationId, actualCredits: creditsCharged }).catch(
      (err: Error) => console.error(`[worker] credit reconcile failed for ${job.id}:`, err.message)
    );
  }
  return result;
}

export function startGenerationWorker(
  concurrency = 5
): Worker<GenerationJobData, GenerationJobResult> {
  if (worker) return worker;

  const connection = getConnectionOpts();

  // Wrap body in the attribution scope so any provider call during processing
  // records against the originating user + universe, not 'system'.
  const processGeneration = (job: Job<GenerationJobData, GenerationJobResult>) => {
    const rootScope = {
      userId: job.data.userId ?? null,
      apiKeyId: null,
      aiAgentId: null,
      universeAddress: job.data.input?.universeId ?? null,
      route: `worker:generation:${job.data.provider}`,
      requestId: job.data.generationId,
    };
    return Promise.resolve(
      withCostScope(rootScope, () => runReleasingSpendHold(job, () => processPaidGeneration(job)))
    );
  };

  worker = new Worker<GenerationJobData, GenerationJobResult>(
    QUEUE_NAMES.GENERATION,
    processGeneration,
    {
      connection,
      concurrency,
      // Long-running jobs — 10 minute timeout (video gen can take 5 min)
      lockDuration: 600_000,
      lockRenewTime: 300_000,
    }
  );

  worker.on('completed', (job: any, result: any) => {
    console.log(`[worker] Job ${job.id} (${result.generationId}) completed: ${result.status}`);
  });

  worker.on('failed', (job: any, error: Error) => {
    console.error(`[worker] Job ${job?.id} failed:`, error.message);
  });

  worker.on('error', (error: Error) => {
    console.error('[worker] Worker error:', error);
  });

  console.log(`[worker] Generation worker started (concurrency: ${concurrency})`);
  return worker;
}

export function startUploadWorker(concurrency = 2): Worker<UploadJobData> {
  if (uploadWorker) return uploadWorker;
  uploadWorker = new Worker<UploadJobData>(
    QUEUE_NAMES.UPLOAD,
    async (job) => {
      await job.updateProgress(10);
      const { getStorageManager } = await import('../services/storage');
      // Only storage.uploadAsync enqueues here, with a user-supplied URL, so
      // every job goes through the CSAM gate before anything is stored.
      const { assertUploadSafe, UploadBlockedError } = await import('../lib/upload-gate');
      const { UnrecoverableError } = await import('bullmq');
      const manifest = await getStorageManager()
        .uploadFromUrl(job.data.videoUrl, job.data.filename, job.data.userId, {
          beforeStore: (bytes, contentType) =>
            assertUploadSafe({
              bytes,
              declaredMime: contentType ?? job.data.mimeType,
              uploaderUid: job.data.userId,
              source: 'storage.uploadAsync',
            }),
        })
        .catch((err) => {
          // A CSAM match must not be retried.
          if (err instanceof UploadBlockedError && err.code === 'CSAM_BLOCKED') {
            throw new UnrecoverableError(err.message);
          }
          throw err;
        });
      await job.updateProgress(100);
      return { manifest };
    },
    { connection: getConnectionOpts(), concurrency }
  );
  uploadWorker.on('failed', (job, error) => {
    console.error(`[worker] Upload job ${job?.id} failed:`, error.message);
  });
  return uploadWorker;
}

export async function stopGenerationWorker(): Promise<void> {
  await Promise.allSettled(
    [worker?.close(), uploadWorker?.close()].filter(Boolean) as Promise<void>[]
  );
  worker = null;
  uploadWorker = null;
  console.log('[worker] Generation worker stopped');
}

// ── Standalone entry point ─────────────────────────────────────────────

if (
  process.argv[1]?.endsWith('generation.worker.ts') ||
  process.argv[1]?.endsWith('generation.worker.js')
) {
  // Running as standalone process
  const dotenv = await import('dotenv');
  const path = await import('path');
  const { fileURLToPath } = await import('url');
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

  const { initFirebase } = await import('../lib/firebase');
  initFirebase();

  const concurrency = parseInt(process.env.WORKER_CONCURRENCY || '5', 10);
  await Promise.all([
    startGenerationWorker(concurrency).waitUntilReady(),
    startUploadWorker(Math.max(1, Math.min(concurrency, 4))).waitUntilReady(),
  ]);

  const shutdown = async () => {
    console.log('[worker] Shutting down...');
    await stopGenerationWorker();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
