/**
 * Own-GPU generation: turns a video request into a job for the user's own
 * machine, and hands the finished clip back to the normal completion path.
 * See docs/own-gpu.md.
 */
import { randomInt } from 'node:crypto';
import { db } from '../../lib/firebase';
import type { GenerationJobData } from '../../lib/queue';
import {
  assertPromptShareable,
  assertShareable,
  COMMUNITY_PROVIDER,
  communityEnabled,
  communityTerms,
} from './community';
import { assertBalance, type CommunityTerms } from './money';
import {
  offeredModels,
  orderParams,
  orderTerms,
  orderText,
  LOCAL_MODELS,
  sharedModel,
  type SharedOrder,
} from './models';
import {
  createGpuStore,
  GpuAgentError,
  SHARED_WORKFLOW,
  type AnyJobParams,
  type GpuJobParams,
  type GpuStore,
  type GpuWorkflow,
} from './store';

export * from './store';
export * from './community';
export * from './hosting';
export * from './models';
export { withTrpcErrors } from './errors';

let store: GpuStore | null = null;
export function gpuStore(): GpuStore {
  if (!db) throw new Error('Firebase not configured');
  return (store ??= createGpuStore(db));
}

/**
 * A ComfyUI the server can reach directly. Explicit in production; in dev the
 * historical localhost default still applies.
 */
export function localComfyConfigured(): boolean {
  return Boolean(process.env.COMFYUI_BASE_URL) || process.env.NODE_ENV !== 'production';
}

export const GPU_OFFLINE_MESSAGE =
  'Your GPU is not connected. Run `loar gpu start` on that machine.';

interface GpuVideoInput {
  prompt: string;
  negativePrompt?: string;
  imageUrl?: string;
  durationSec?: number;
  resolution?: string;
  aspectRatio?: string;
}

/** Wan 2.2 5B frame size. All values are /32-aligned for the latent. */
export function comfyDimensions(resolution?: string, aspectRatio?: string): [number, number] {
  const hi = resolution === '720p';
  switch (aspectRatio) {
    case '9:16':
      return hi ? [704, 1280] : [480, 832];
    case '1:1':
      return hi ? [960, 960] : [640, 640];
    default: // 16:9
      return hi ? [1280, 704] : [832, 480];
  }
}

export function buildGpuJob(
  input: GpuVideoInput,
  castUrls?: string[]
): { workflow: GpuWorkflow; params: GpuJobParams; imageUrl?: string } {
  const imageUrl = input.imageUrl ?? castUrls?.[0];
  const [width, height] = comfyDimensions(input.resolution, input.aspectRatio);
  const seconds = Math.min(5, Math.max(1, input.durationSec ?? 5));
  return {
    workflow: imageUrl ? 'wan22-5b-i2v' : 'wan22-5b-t2v',
    imageUrl,
    params: {
      prompt: input.prompt,
      negativePrompt:
        input.negativePrompt ||
        'low quality, worst quality, deformed, distorted, blurry, jpeg artifacts',
      width,
      height,
      // Wan's temporal VAE needs 4n+1 frames, at 24fps.
      length: Math.round((seconds * 24) / 4) * 4 + 1,
      seed: randomInt(2 ** 47),
    },
  };
}

/** Refuse a shared-GPU request before a generation record exists. Returns its price. */
export async function assertSharedGpuReady(
  uid: string,
  input: Parameters<typeof assertShareable>[1] & { resolution?: string; aspectRatio?: string }
): Promise<CommunityTerms> {
  // Without Redis nothing could finish the job, and it is paid for.
  if (!communityEnabled() || !process.env.REDIS_URL) {
    throw new GpuAgentError(403, 'Shared GPUs are not available yet.');
  }
  await assertShareable(db!, input);
  const [width, height] = comfyDimensions(input.resolution, input.aspectRatio);
  if (!(await gpuStore().hasOnlineHost(uid, { width, height }))) {
    throw new GpuAgentError(409, 'No shared GPU is online right now. Try again later.');
  }
  const terms = communityTerms(input.resolution);
  // For a clean refusal here; createJob checks again when it holds the money.
  const { availableMicros } = await gpuStore().money.wallet(uid);
  assertBalance(availableMicros, terms.priceMicros);
  return terms;
}

/**
 * Queue on the user's own GPU, or on a shared one if that is what they picked.
 * Returns at once; the upload route finishes the job.
 */
export async function enqueueGpuGeneration(data: GenerationJobData): Promise<void> {
  const input = data.input as GpuVideoInput;
  const job = buildGpuJob(input, data.resolvedCastUrls);
  const community = data.provider === COMMUNITY_PROVIDER;
  if (community) {
    // Checked again here because wiki context has been added to the prompt since.
    assertPromptShareable(job.params.prompt);
    if (job.imageUrl) throw new GpuAgentError(400, 'Shared GPUs only take text prompts for now.');
  }
  await gpuStore().createJob({
    community: community ? communityTerms(input.resolution) : undefined,
    generationId: data.generationId,
    ownerUid: data.userId,
    completionData: data,
    ...job,
    ...(community && { workflow: SHARED_WORKFLOW }),
  });
}

/** Jobs ordered from the shared-GPU studio: an image, a song or a clip, with no generation record. */
export const MEDIA_PREFIX = 'media_';

/**
 * Order one job on somebody else's shared GPU, paid from the creator's balance.
 * The upload route stores the result on the job; the studio page polls it.
 */
export async function orderSharedJob(
  uid: string,
  order: SharedOrder
): Promise<{ id: string; priceMicros: number }> {
  if (!communityEnabled()) throw new GpuAgentError(403, 'Shared GPUs are not available yet.');
  if (!offeredModels().some((m) => m.id === order.modelId)) {
    throw new GpuAgentError(
      400,
      `${sharedModel(order.modelId)?.label ?? 'That model'} is not offered yet.`
    );
  }
  assertPromptShareable(orderText(order));
  const params = orderParams(order, randomInt(2 ** 47));
  const workflow = order.modelId as GpuWorkflow;
  const size =
    typeof params.width === 'number' && typeof params.height === 'number'
      ? { width: params.width, height: params.height }
      : { width: 0, height: 0 };
  if (!(await gpuStore().hasOnlineHost(uid, size, workflow))) {
    throw new GpuAgentError(
      409,
      'No shared GPU can run that model right now. Try another, or later.'
    );
  }
  const { randomUUID } = await import('node:crypto');
  const id = `${MEDIA_PREFIX}${randomUUID()}`;
  const community = orderTerms(order);
  // createJob holds the price, and refuses if the balance can't cover it.
  await gpuStore().createJob({ generationId: id, ownerUid: uid, workflow, params, community });
  return { id, priceMicros: community.priceMicros };
}

/** A studio order, for its owner only. */
export async function sharedJobStatus(uid: string, id: string) {
  const job = id.startsWith(MEDIA_PREFIX) ? await gpuStore().getJob(id) : null;
  if (!job || job.ownerUid !== uid) throw new GpuAgentError(404, 'Order not found');
  const model = sharedModel(job.workflow);
  return {
    id,
    modelId: job.workflow as string,
    label: model?.label ?? job.workflow,
    kind: model?.kind ?? 'video',
    status: job.status as 'queued' | 'leased' | 'completed' | 'failed' | 'cancelled',
    progress: (job.progress ?? 0) as number,
    resultUrl: (job.resultUrl ?? null) as string | null,
    // A host's own error text is never shown to a stranger.
    error:
      job.status === 'failed' ? 'Shared GPUs could not make this. You were not charged.' : null,
    priceMicros: (job.community?.priceMicros ?? 0) as number,
    prompt: (job.params?.prompt ?? job.params?.tags ?? '') as string,
    createdAt: job.createdAt?.toDate?.().toISOString?.() ?? null,
  };
}

/** A creator's recent studio orders, newest first. */
export async function listSharedJobs(uid: string) {
  const ids = await gpuStore().listOwnJobs(uid, MEDIA_PREFIX);
  return Promise.all(ids.map((id) => sharedJobStatus(uid, id)));
}

/** Cancel a studio order that hasn't finished; its hold is refunded. */
export async function cancelSharedJob(uid: string, id: string): Promise<void> {
  await sharedJobStatus(uid, id); // 404 unless it is theirs
  await gpuStore().cancelJob(id);
}

/** Same, for servers without Redis: hold the request open until the clip lands. */
export async function runGpuGenerationInline(
  ownerUid: string,
  input: GpuVideoInput,
  castUrls?: string[]
): Promise<{ id: string; status: string; videoUrl?: string; error?: string }> {
  const { randomUUID } = await import('node:crypto');
  const id = `inline_${randomUUID()}`;
  await gpuStore().createJob({ generationId: id, ownerUid, ...buildGpuJob(input, castUrls) });
  const giveUpAt = Date.now() + 30 * 60_000;
  while (Date.now() < giveUpAt) {
    await new Promise((r) => setTimeout(r, 3_000));
    const job = await gpuStore().getJob(id);
    if (job?.status === 'completed') return { id, status: 'completed', videoUrl: job.resultUrl };
    if (!job || job.status === 'failed' || job.status === 'cancelled') {
      return { id, status: 'failed', error: job?.error ?? 'GPU job was cancelled' };
    }
  }
  const error = 'Your GPU did not finish this in time.';
  await gpuStore().abandonJob(id, error);
  return { id, status: 'failed', error };
}

/**
 * Run one image or voice job on the caller's own GPU and wait for the file.
 * Free: nothing is held or charged. Throws GpuAgentError when no machine of
 * theirs can run `workflow`, or when the job fails or takes too long.
 */
export async function runOwnGpuJob(
  ownerUid: string,
  workflow: GpuWorkflow,
  params: AnyJobParams,
  opts: { imageUrl?: string; timeoutMs?: number } = {}
): Promise<{ id: string; url: string }> {
  if (!(await gpuStore().hasOnlineAgent(ownerUid, workflow))) {
    throw new GpuAgentError(409, ownGpuMissing(workflow));
  }
  const { randomUUID } = await import('node:crypto');
  const id = `own_${randomUUID()}`;
  await gpuStore().createJob({
    generationId: id,
    ownerUid,
    workflow,
    params,
    ...(opts.imageUrl && { imageUrl: opts.imageUrl }),
  });
  const giveUpAt = Date.now() + (opts.timeoutMs ?? 10 * 60_000);
  while (Date.now() < giveUpAt) {
    await new Promise((r) => setTimeout(r, 1_500));
    const job = await gpuStore().getJob(id);
    if (job?.status === 'completed' && job.resultUrl) return { id, url: job.resultUrl };
    if (!job || job.status === 'failed' || job.status === 'cancelled') {
      throw new GpuAgentError(409, job?.error ?? 'Your GPU job was cancelled.');
    }
  }
  await gpuStore().abandonJob(id, 'Your GPU did not finish this in time.');
  throw new GpuAgentError(409, 'Your GPU did not finish this in time.');
}

/** Why an own-GPU job can't start, in words the creator can act on. */
export function ownGpuMissing(workflow: string): string {
  const voice = LOCAL_MODELS.find((m) => m.id === workflow);
  if (voice) {
    const engine = voice.id === 'kokoro-82m' ? 'kokoro' : 'chatterbox';
    return `${voice.label} isn't set up on your GPU. On that computer run \`loar gpu voice install ${engine}\`, then restart \`loar gpu start\`.`;
  }
  return `${sharedModel(workflow)?.label ?? 'That model'} isn't ready on your GPU. Start LOAR GPU on your computer and let it finish downloading models.`;
}

/**
 * End the GPU job behind a cancelled generation, refunding a shared clip.
 * Never throws: claims, heartbeats and the sweeper reconcile anything missed.
 */
export async function cancelGpuJob(generationId: string): Promise<void> {
  try {
    await gpuStore().cancelJob(generationId);
  } catch (err) {
    console.warn('[gpu-agent] cancel failed:', (err as Error).message);
  }
}

/** Tell a host something about their GPU or pay. Never throws. */
export async function notifyHost(uid: string, message: string): Promise<void> {
  const { sendNotification } = await import('../activity');
  await sendNotification({
    recipientUid: uid,
    type: 'gpu_host',
    actorUid: 'loar',
    actorDisplayName: 'LOAR',
    message,
    targetType: 'gpu',
  });
}

/** Fail the user-facing generation that belongs to a dead GPU job. */
export async function failGpuGeneration(
  job: { id: string; ownerUid: string; createdAt: number },
  reason: string
): Promise<void> {
  // Inline jobs and shared images/songs have no generation record.
  if (!db || job.id.startsWith('inline_') || job.id.startsWith(MEDIA_PREFIX)) return;
  const { finalizeGenerationFailure } = await import('../../lib/refund-audit');
  await finalizeGenerationFailure(db, {
    userId: job.ownerUid,
    generationId: job.id,
    creditsCharged: 0,
    failureReason: reason,
    latencyMs: Date.now() - job.createdAt,
  });
}

const SWEEP_MS = 60_000;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** Fails jobs whose GPU went away for good. Transactional, so replica-safe. */
export function startGpuJobSweep(): void {
  if (sweepTimer || !db) return;
  sweepTimer = setInterval(async () => {
    try {
      for (const job of await gpuStore().sweep()) await failGpuGeneration(job, job.error);
    } catch (err) {
      console.warn('[gpu-agent] sweep failed:', (err as Error).message);
    }
  }, SWEEP_MS);
  sweepTimer.unref?.();
}
