/**
 * BullMQ Job Queue Infrastructure
 *
 * Provides persistent, distributed job queues backed by Redis for:
 * - Video/image/audio generation (decouple from HTTP request lifecycle)
 * - File upload redundancy (multi-provider fan-out)
 * - Background tasks (storage persistence, gallery publish, quest tracking)
 *
 * Queues survive process restarts. Workers can run in separate processes
 * for horizontal scaling.
 */

import { Queue, Worker, QueueEvents, type Job, type WorkerOptions } from 'bullmq';
import { getRedisClientAsync } from './redis';

// ── Queue Names ────────────────────────────────────────────────────────

export const QUEUE_NAMES = {
  GENERATION: 'generation',
  UPLOAD: 'upload',
  BACKGROUND: 'background',
  VLM: 'vlm',
  WEBHOOK: 'webhook',
} as const;

// ── Types ──────────────────────────────────────────────────────────────

export interface GenerationJobData {
  generationId: string;
  userId: string;
  input: Record<string, any>;
  finalModelId: string;
  provider: string;
  creditsCharged: number;
  /** services/credits reservation; the worker resumes its paid scope and settles it. */
  creditReservationId?: string;
  fiatPriceUsd: number;
  loarPriceUsd: number;
  providerCostUsd: number;
  reasonCode: string;
  originalPrompt: string;
  resolvedCastUrls?: string[];
  genConfig?: any;
  /**
   * Budget hold booked at admission (see cost-tracker `reserveProviderBudget`).
   * The worker releases it once the job's actual cost is recorded — or the
   * hold's own expiry does if the job is lost.
   */
  spendHold?: import('../services/cost-tracker').SpendHoldRef;
  /**
   * Set when the clip was already rendered on the user's own GPU and stored by
   * the gpu-agent upload route: the worker only runs the completion steps.
   */
  gpuResult?: { url: string; contentHash: string; renderMs: number };
}

export interface GenerationJobResult {
  generationId: string;
  status: 'completed' | 'failed' | 'cancelled';
  videoUrl?: string;
  fallbackModelId?: string;
  wasFallback: boolean;
  latencyMs: number;
  error?: string;
}

export interface UploadJobData {
  generationId: string;
  videoUrl: string;
  userId: string;
  modelId?: string;
  prompt?: string;
  filename?: string;
  mimeType?: string;
}

export interface BackgroundJobData {
  type: 'gallery_publish' | 'quest_track' | 'entity_attach';
  payload: Record<string, any>;
}

export type VlmJobKind =
  | 'extract'
  | 'canon_check'
  | 'moderation'
  | 'recap'
  | 'search_index'
  | 'governance_draft'
  | 'copilot_score';

export interface VlmJobData {
  jobId: string;
  kind: VlmJobKind;
  creatorUid: string;
  /** Attribution scope carried from the tRPC request into the worker so
   *  provider cost is attributed to the originating user/apiKey/universe. */
  scope?: {
    userId: string | null;
    apiKeyId?: string | null;
    aiAgentId?: string | null;
    universeAddress?: string | null;
    route?: string | null;
    requestId?: string | null;
  };
  input: {
    assetType: 'video' | 'image' | 'audio';
    mediaUrl: string;
    mimeType?: string;
    contentId?: string;
    generationId?: string;
    universeAddress?: string | null;
    options?: Record<string, any>;
  };
}

export interface WebhookJobData {
  /** Owner of the job (used for attribution / rate limiting). */
  ownerUid: string;
  /** Destination URL — HTTPS required in production; validated at enqueue time. */
  url: string;
  /** Idempotency token echoed back so receivers can dedupe. */
  clientToken?: string;
  /**
   * What this webhook reports: a terminal job state, or a Universe API
   * event such as `submission.created` (services/universe-api/webhooks.ts).
   */
  event: 'job.completed' | 'job.failed' | 'job.cancelled' | `universe.${string}`;
  /** Arbitrary body serialized as the webhook payload. */
  payload: Record<string, unknown>;
  /**
   * Sign with a per-endpoint key derived from this context instead of the
   * platform key, so a third-party receiver can verify with its own secret.
   * See deriveWebhookSecret in lib/webhooks.ts.
   */
  signingKeyContext?: string;
  /** Firestore doc path of the subscription, for delivery bookkeeping. */
  subscriptionPath?: string;
}

export interface WebhookJobResult {
  status: 'delivered' | 'failed';
  statusCode?: number;
  attempts: number;
  error?: string;
}

export interface VlmJobResult {
  jobId: string;
  status: 'completed' | 'failed';
  outputRef?: string;
  tokensUsed?: number;
  costUsd?: number;
  error?: string;
}

// ── Queue Instances (lazy-initialized) ─────────────────────────────────

let generationQueue: Queue<GenerationJobData, GenerationJobResult> | null = null;
let uploadQueue: Queue<UploadJobData> | null = null;
let backgroundQueue: Queue<BackgroundJobData> | null = null;
let vlmQueue: Queue<VlmJobData, VlmJobResult> | null = null;
let webhookQueue: Queue<WebhookJobData, WebhookJobResult> | null = null;
let generationEvents: QueueEvents | null = null;
let vlmEvents: QueueEvents | null = null;

/** Redis connection options extracted from REDIS_URL */
function getConnectionOpts() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required for job queue');

  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: parseInt(url.port || '6379', 10),
    password: url.password || undefined,
    username: url.username || undefined,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}

// ── Queue Getters ──────────────────────────────────────────────────────

export function getGenerationQueue(): Queue<GenerationJobData, GenerationJobResult> {
  if (!generationQueue) {
    const connection = getConnectionOpts();
    generationQueue = new Queue(QUEUE_NAMES.GENERATION, {
      connection,
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 3600, count: 1000 }, // Keep 1h or 1000 jobs
        removeOnFail: { age: 86400, count: 5000 }, // Keep 24h or 5000 failures
      },
    });
  }
  return generationQueue;
}

export function getUploadQueue(): Queue<UploadJobData> {
  if (!uploadQueue) {
    const connection = getConnectionOpts();
    uploadQueue = new Queue(QUEUE_NAMES.UPLOAD, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 3600, count: 500 },
        removeOnFail: { age: 86400, count: 2000 },
      },
    });
  }
  return uploadQueue;
}

export function getGenerationEvents(): QueueEvents {
  if (!generationEvents) {
    const connection = getConnectionOpts();
    generationEvents = new QueueEvents(QUEUE_NAMES.GENERATION, { connection });
  }
  return generationEvents;
}

export function getVlmQueue(): Queue<VlmJobData, VlmJobResult> {
  if (!vlmQueue) {
    const connection = getConnectionOpts();
    vlmQueue = new Queue(QUEUE_NAMES.VLM, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: { age: 86400, count: 2000 },
        removeOnFail: { age: 604800, count: 5000 },
      },
    });
  }
  return vlmQueue;
}

export function getWebhookQueue(): Queue<WebhookJobData, WebhookJobResult> {
  if (!webhookQueue) {
    const connection = getConnectionOpts();
    webhookQueue = new Queue(QUEUE_NAMES.WEBHOOK, {
      connection,
      defaultJobOptions: {
        // Exponential backoff: 1s → 4s → 16s → 64s → 256s (~4.5 min total)
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 86400, count: 5000 },
        removeOnFail: { age: 604800, count: 10000 },
      },
    });
  }
  return webhookQueue;
}

// ── Admission Control ──────────────────────────────────────────────────

const MAX_CONCURRENT_GENERATIONS = parseInt(process.env.MAX_CONCURRENT_GENERATIONS || '100', 10);
const MAX_QUEUED_GENERATIONS = parseInt(process.env.MAX_QUEUED_GENERATIONS || '400', 10);

// ── Degraded-mode (Redis-down) inline admission bound ───────────────────
// When Redis is unavailable BullMQ can't track active/waiting jobs, so
// admission would otherwise fail fully open and generation.routes.ts would run
// generations inline with NO concurrency cap — a trivial overload vector.
// Instead of failing open, we bound the inline path with an in-process counter.
// This is the least-disruptive option: a single replica can still serve work
// (no hard 503), but only up to a small concurrency ceiling, after which
// callers get a "try again" signal. The counter is per-process and lost on
// restart, which is fine — it only guards the transient Redis-outage window.
const INLINE_DEGRADED_MAX = parseInt(process.env.MAX_INLINE_GENERATIONS_DEGRADED || '10', 10);
let inlineDegradedActive = 0;

/**
 * Try to reserve an inline-generation slot for the degraded (Redis-down) path.
 * Returns true if a slot was acquired (caller MUST call releaseInlineSlot()
 * in a finally block), false if the in-process cap is already saturated.
 */
export function acquireInlineSlot(): boolean {
  if (inlineDegradedActive >= INLINE_DEGRADED_MAX) return false;
  inlineDegradedActive++;
  return true;
}

/** Release a slot previously acquired via acquireInlineSlot(). */
export function releaseInlineSlot(): void {
  if (inlineDegradedActive > 0) inlineDegradedActive--;
}

/**
 * Check if the generation queue can accept a new job.
 * Returns { allowed, position, reason }.
 *
 * `degraded` is set when Redis/BullMQ could not be reached: the caller is then
 * responsible for bounding the inline path via acquireInlineSlot().
 */
export async function checkAdmission(): Promise<{
  allowed: boolean;
  degraded?: boolean;
  position?: number;
  queueDepth: number;
  activeCount: number;
  reason?: string;
}> {
  try {
    const queue = getGenerationQueue();
    const [waiting, active] = await Promise.all([queue.getWaitingCount(), queue.getActiveCount()]);

    const queueDepth = waiting + active;

    if (active >= MAX_CONCURRENT_GENERATIONS && waiting >= MAX_QUEUED_GENERATIONS) {
      return {
        allowed: false,
        queueDepth,
        activeCount: active,
        reason: `Server at capacity (${active} active, ${waiting} queued). Please try again in a few minutes.`,
      };
    }

    return {
      allowed: true,
      position: waiting + 1,
      queueDepth,
      activeCount: active,
    };
  } catch {
    // Redis is down: do NOT fail fully open. Signal degraded mode so the
    // caller bounds the inline path with an in-process concurrency cap.
    return { allowed: true, degraded: true, queueDepth: -1, activeCount: -1 };
  }
}

// ── Queue Metrics ──────────────────────────────────────────────────────

export async function getQueueMetrics() {
  try {
    const queue = getGenerationQueue();
    const [waiting, active, completed, failed, delayed] = await Promise.all([
      queue.getWaitingCount(),
      queue.getActiveCount(),
      queue.getCompletedCount(),
      queue.getFailedCount(),
      queue.getDelayedCount(),
    ]);
    return { waiting, active, completed, failed, delayed, healthy: true };
  } catch {
    return { waiting: -1, active: -1, completed: -1, failed: -1, delayed: -1, healthy: false };
  }
}

// ── Graceful Shutdown ──────────────────────────────────────────────────

export async function shutdownQueues(): Promise<void> {
  const closeOps: Promise<void>[] = [];
  if (generationQueue) closeOps.push(generationQueue.close());
  if (uploadQueue) closeOps.push(uploadQueue.close());
  if (backgroundQueue) closeOps.push(backgroundQueue.close());
  if (vlmQueue) closeOps.push(vlmQueue.close());
  if (webhookQueue) closeOps.push(webhookQueue.close());
  if (generationEvents) closeOps.push(generationEvents.close());
  if (vlmEvents) closeOps.push(vlmEvents.close());
  await Promise.allSettled(closeOps);
  generationQueue = null;
  uploadQueue = null;
  backgroundQueue = null;
  vlmQueue = null;
  webhookQueue = null;
  generationEvents = null;
  vlmEvents = null;
}
