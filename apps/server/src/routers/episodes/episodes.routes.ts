/**
 * Episode Builder Router
 *
 * Lets users arrange video + audio nodes into episodes, then export
 * a single concatenated MP4. Also supports Script-to-Episode batch
 * generation with sequential frame continuity.
 *
 *   episodes.create             — Save an episode (ordered list of clips)
 *   episodes.update             — Reorder / add / remove clips
 *   episodes.get                — Fetch a single episode
 *   episodes.list               — List episodes for a universe
 *   episodes.delete             — Delete an episode
 *   episodes.export             — Concat clips into a single MP4 via ffmpeg
 *   episodes.exportStatus       — Poll export job status
 *   episodes.generateFromScript — Batch-generate clips from script, auto-assemble episode
 *   episodes.scriptJobStatus    — Poll script-to-episode job progress
 */
import { captureServerEvent } from '../../lib/analytics';
import {
  router,
  protectedProcedure,
  publicProcedure,
  adminProcedure,
  requirePermission,
} from '../../lib/trpc';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { normalizeUniverseId } from '../../lib/universe-id';
import { universeIdQueryKeys } from '../../lib/universe-id-keys';
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseStorageService } from '../../services/firebase-storage';
import { getStorageManager } from '../../services/storage';
import {
  dispatchGeneration,
  persistVideoToStorage,
  saveGenerationRecord,
} from '../generation/generation.routes';
import { publishToGallery } from '../../lib/gallery-publish';
import {
  canPublishCanon,
  isUniverseCollaborator,
  isUniverseAdmin,
  getChainClient,
} from '../../lib/safe-admin';
import { hasScope } from '../../lib/apiKeys';
import { getPublicFeatured } from '../../services/platformConfig';
import { approvedUniverses } from '../../services/showcase';
import { validateAgainstLaws } from '../physics/physics.handlers';
import { runEpisodeCanonCheck, shouldBlockCanonPublish } from '../../services/canon-check';
import { decodeEventLog, getAddress, keccak256, toBytes } from 'viem';
import type { ExportSettings, Soundtrack, TextOverlay } from '../../services/ffmpeg/episode-render';
import { decideVersion, stableJson, VERSIONS_KEEP } from './episode-versions';
import {
  isDefaultMix,
  isNeutral,
  resolveMix,
  type StoredMix,
} from '../../services/ffmpeg/audio-mix';
import { audioMixSchema } from './audio-mix.schema';
import { priceForDuration } from '../../services/video-models/duration-pricing';
import { NoKeyAvailableError } from '../../services/provider-keys';
import type { ProviderId } from '../../services/provider-keys/types';
import { getByokProviderSet } from '../../services/provider-keys/usability';
import { buildGenerationContext, resolveWikiReferences } from '../../services/wiki-context';
import {
  applyPromptRules,
  assertMayGenerate,
  loadGenRules,
  modelRefusal,
} from '../../services/universe-gen-rules';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import {
  initialClipResults,
  listClipResults,
  needsUserKey,
  pickSceneModel,
  takesIdentityRefs,
  type SceneModelLimits,
  type SceneModelOptions,
} from './script-scenes';
import { pickBestTake, type ShotCheck, type Take } from './shot-check';
import { extractVideoThumbnail } from '../../services/video-thumbnail';
import { isShowrunnerEnabled } from '../../services/platformConfig';
import { loadCanon, rememberEpisode, reviewShot } from '../../services/showrunner';
import { trackQuests } from '../../services/quest-tracker';

/**
 * Minimal ABI for the EpisodeCanonized event so we can decode receipts
 * without depending on the full wagmi-generated universeAbi (which may be
 * stale until forge + wagmi generate is re-run).
 */
const EPISODE_CANONIZED_EVENT_ABI = [
  {
    type: 'event',
    name: 'EpisodeCanonized',
    inputs: [
      { name: 'episodeHash', type: 'bytes32', indexed: true },
      { name: 'tipNodeId', type: 'uint256', indexed: true },
      { name: 'canonizer', type: 'address', indexed: false },
    ],
  },
] as const;

// ── Collections ─────────────────────────────────────────────────────────

// Per-user in-memory rate limits for control/start endpoints. Prevents a
// single user from signal-flooding (1 Firestore read/write per tick) or
// parking unbounded concurrent jobs. Cleared on process restart.
const controlRate = new Map<string, number[]>();
const CONTROL_WINDOW_MS = 60_000;
const CONTROL_MAX = 30; // per user per minute
// Bound the map: it's keyed per distinct uid, so without a cap + sweep it grows
// for every user that ever hits a control endpoint and never shrinks. Sweep
// expired buckets opportunistically and hard-cap the entry count.
const CONTROL_RATE_MAX_KEYS = 50_000;
let lastControlSweep = 0;
const CONTROL_SWEEP_INTERVAL_MS = 60_000;

function sweepControlRate(now: number): void {
  if (now - lastControlSweep < CONTROL_SWEEP_INTERVAL_MS) return;
  lastControlSweep = now;
  for (const [uid, arr] of controlRate) {
    const fresh = arr.filter((t) => now - t < CONTROL_WINDOW_MS);
    if (fresh.length === 0) controlRate.delete(uid);
    else if (fresh.length !== arr.length) controlRate.set(uid, fresh);
  }
}

function checkControlRate(uid: string): void {
  const now = Date.now();
  sweepControlRate(now);
  const arr = (controlRate.get(uid) ?? []).filter((t) => now - t < CONTROL_WINDOW_MS);
  if (arr.length >= CONTROL_MAX) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: `Control signals rate limit: ${CONTROL_MAX}/min`,
    });
  }
  arr.push(now);
  // Refresh insertion order, then hard-cap by evicting the oldest key.
  if (controlRate.has(uid)) controlRate.delete(uid);
  controlRate.set(uid, arr);
  if (controlRate.size > CONTROL_RATE_MAX_KEYS) {
    const oldest = controlRate.keys().next().value;
    if (oldest !== undefined) controlRate.delete(oldest);
  }
}

const episodesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('episodes');
};

/** createdAt is an ISO string on some writers and a Firestore Timestamp on others. */
function episodeCreatedAtMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'object') {
    const stamp = value as { toDate?: () => Date; _seconds?: number; seconds?: number };
    if (typeof stamp.toDate === 'function') return stamp.toDate().getTime();
    const seconds = stamp._seconds ?? stamp.seconds;
    if (typeof seconds === 'number') return seconds * 1000;
  }
  return 0;
}

const exportJobsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('episodeExportJobs');
};

const scriptJobsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('scriptToEpisodeJobs');
};

// ── Schemas ─────────────────────────────────────────────────────────────

const clipSchema = z.object({
  /** Node ID on the timeline (blockchain or local) */
  nodeId: z.string().min(1),
  /** Display label */
  label: z.string().max(200).default(''),
  /** Video URL (IPFS, Firebase Storage, or direct) */
  videoUrl: z.string().url(),
  /** Optional audio overlay URL */
  audioUrl: z.string().url().optional(),
  /** Trim start (seconds) */
  trimStart: z.number().min(0).default(0),
  /** Trim end (seconds, 0 = full clip) */
  trimEnd: z.number().min(0).default(0),
  /** Clip audio level, 0–2 (1 = unchanged) */
  volume: z.number().min(0).max(2).optional(),
  /** Fade in from black / silence (seconds) */
  fadeIn: z.number().min(0).max(10).optional(),
  /** Fade out to black / silence (seconds) */
  fadeOut: z.number().min(0).max(10).optional(),
});

export type EpisodeClip = z.infer<typeof clipSchema>;

/** A caption / title card burned into the export, in timeline seconds. */
const overlaySchema = z
  .object({
    id: z.string().min(1).max(64),
    text: z.string().min(1).max(300),
    start: z.number().min(0),
    end: z.number().min(0),
    position: z.enum(['top', 'center', 'bottom']).default('bottom'),
    size: z.enum(['sm', 'md', 'lg']).default('md'),
  })
  .refine((o) => o.end > o.start, { message: 'Overlay must end after it starts' });

/** A music / voice-over bed mixed under the whole episode at export. */
const soundtrackSchema = z.object({
  url: z.string().url(),
  label: z.string().max(200).optional(),
  volume: z.number().min(0).max(1).default(0.5),
});

/** The stored audio mix, re-validated at export time; a corrupt one is skipped rather than crashing the render. */
function parseStoredMix(raw: unknown): StoredMix | null {
  if (!raw) return null;
  const parsed = audioMixSchema.safeParse(raw);
  if (!parsed.success) {
    console.error('[episode-export] ignoring invalid stored audioMix:', parsed.error.message);
    return null;
  }
  return parsed.data as StoredMix;
}

const exportSettingsSchema = z.object({
  aspect: z.enum(['16:9', '9:16', '1:1']).default('16:9'),
  resolution: z.enum(['720p', '1080p']).default('720p'),
  framing: z.enum(['fit', 'fill']).default('fit'),
});

const MAX_OVERLAYS = 50;

// ── Version history ─────────────────────────────────────────────────────

const versionsCol = (episodeId: string) => episodesCol().doc(episodeId).collection('versions');

// ── Credit cost ─────────────────────────────────────────────────────────

const EXPORT_BASE_CREDITS = 5; // base cost
const EXPORT_PER_CLIP_CREDITS = 1; // per clip in the episode

// ── Backfill grouping ───────────────────────────────────────────────────

/** Max clips concatenated into a single auto-grouped episode. */
const BACKFILL_MAX_CLIPS = 6;
/** Time gap (ms) that breaks a contiguous run between same-creator nodes. */
const BACKFILL_GAP_MS = 24 * 60 * 60 * 1000;

// ── Helpers ─────────────────────────────────────────────────────────────

async function deductCredits(uid: string, _credits: number): Promise<void> {
  // Credits/points retired — generation is BYOK. Only the admin generation
  // kill switch still applies; nothing is charged.
  const { assertGenerationAllowed } = await import('../../lib/generation-guards');
  await assertGenerationAllowed(uid, 0);
}

async function refundCredits(_uid: string, _credits: number): Promise<void> {
  // Credits/points retired — nothing to refund.
}

// ── Version history helpers ─────────────────────────────────────────────

async function assertEpisodeCreator(episodeId: string, uid: string): Promise<void> {
  const doc = await episodesCol().doc(episodeId).get();
  if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });
  if (doc.data()?.creatorId !== uid) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the episode creator' });
  }
}

async function recordVersion(
  episodeId: string,
  state: Record<string, any>,
  kind: 'manual' | 'auto'
): Promise<void> {
  const content = {
    title: state.title ?? '',
    description: state.description ?? '',
    clips: state.clips ?? [],
    overlays: state.overlays ?? [],
    soundtrack: state.soundtrack ?? null,
    audioMix: state.audioMix ?? null,
  };
  const hash = stableJson(content);

  const latest = await versionsCol(episodeId).orderBy('createdAt', 'desc').limit(1).get();
  const last = latest.docs[0]?.data();
  if (decideVersion({ hash, kind, last }) !== 'record') return;

  await versionsCol(episodeId)
    .doc(randomUUID())
    .set({
      ...content,
      clipCount: content.clips.length,
      kind,
      hash,
      createdAt: new Date().toISOString(),
    });

  // Keep the newest VERSIONS_KEEP; drop the rest.
  const stale = await versionsCol(episodeId)
    .orderBy('createdAt', 'desc')
    .offset(VERSIONS_KEEP)
    .get();
  await Promise.all(stale.docs.map((d) => d.ref.delete()));
}

// ── Background export ───────────────────────────────────────────────────

async function runExport(
  jobId: string,
  clips: EpisodeClip[],
  episodeId: string,
  userId: string,
  render: {
    settings?: Partial<ExportSettings>;
    overlays?: TextOverlay[];
    soundtrack?: Soundtrack | null;
    audioMix?: StoredMix | null;
  } = {}
) {
  const jobRef = exportJobsCol().doc(jobId);

  try {
    const { tmpdir } = await import('os');
    const { join } = await import('path');
    const { readFile, unlink, mkdir } = await import('fs/promises');
    const { downloadAndNormalizeClip, concatNormalizedClips, finalizeEpisode } =
      await import('../../services/ffmpeg/clip-pipeline');
    const { exportTarget } = await import('../../services/ffmpeg/episode-render');
    const target = exportTarget(render.settings);

    const workDir = join(tmpdir(), `episode-${jobId}`);
    await mkdir(workDir, { recursive: true });

    await jobRef.update({ status: 'downloading', progress: 10 });

    // 1. Download + trim + normalize each clip so they can be concatenated
    // with a fast stream-copy below.
    const localPaths: string[] = [];
    for (let i = 0; i < clips.length; i++) {
      const processedPath = await downloadAndNormalizeClip(clips[i], workDir, i, target);
      localPaths.push(processedPath);

      const pct = Math.round(10 + (i / clips.length) * 60);
      await jobRef.update({ progress: pct });
    }

    await jobRef.update({ status: 'concatenating', progress: 75 });

    // 2. Concat
    const outputPath = join(workDir, `episode-${jobId}.mp4`);
    await concatNormalizedClips(localPaths, outputPath);

    // 2b. Burn in captions and mix the soundtrack (skipped when there are none).
    let finalPath = outputPath;
    let warnings: string[] = [];
    const mix = render.audioMix && !isNeutral(resolveMix(render.audioMix)) ? render.audioMix : null;
    if (render.overlays?.length || render.soundtrack || mix) {
      await jobRef.update({ status: 'finishing', progress: 82 });
      const finalized = await finalizeEpisode(
        outputPath,
        join(workDir, `episode-${jobId}-final.mp4`),
        workDir,
        { overlays: render.overlays, soundtrack: render.soundtrack, mix, target }
      );
      finalPath = finalized.path;
      warnings = finalized.warnings;
    }

    await jobRef.update({ status: 'uploading', progress: 90 });

    // 3. Upload to Firebase Storage
    const outputBuffer = await readFile(finalPath);
    const storageKey = await firebaseStorageService.upload(
      outputBuffer,
      `episode-${episodeId}-${Date.now()}.mp4`
    );
    const publicUrl = firebaseStorageService.getPublicUrl(storageKey);

    // 4. Update episode doc with export URL
    await episodesCol().doc(episodeId).update({
      exportUrl: publicUrl,
      exportStorageKey: storageKey,
      exportedAt: new Date().toISOString(),
    });

    await jobRef.update({
      status: 'completed',
      progress: 100,
      outputUrl: publicUrl,
      storageKey,
      warnings,
      completedAt: new Date().toISOString(),
    });
    trackQuests(userId, [{ questId: 'export_episode' }]);

    // Funnel step 3: a finished, downloadable episode.
    void captureServerEvent('episode:exported', {
      distinctId: userId,
      episodeId,
      clipCount: clips.length,
    });

    // Cleanup temp files
    for (const p of localPaths) unlink(p).catch(() => {});
    unlink(outputPath).catch(() => {});
    if (finalPath !== outputPath) unlink(finalPath).catch(() => {});
  } catch (err: any) {
    console.error(`[episode-export] Job ${jobId} failed:`, err);
    await jobRef.update({
      status: 'failed',
      error: err.message?.slice(0, 500) || 'Unknown error',
      completedAt: new Date().toISOString(),
    });

    // Refund credits
    const credits = EXPORT_BASE_CREDITS + clips.length * EXPORT_PER_CLIP_CREDITS;
    try {
      await refundCredits(userId, credits);
    } catch (refundErr) {
      console.error(`[episode-export] Refund failed for ${userId}:`, refundErr);
    }
  }
}

// ── Script-to-Episode schemas ──────────────────────────────────────────

const scriptToEpisodeInputSchema = z.object({
  universeId: z.string().min(1),
  title: z.string().min(1).max(200),
  script: z.string().min(1).max(50_000),
  clipDurationSec: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20)]).default(5),
  targetDurationSec: z.number().min(5).max(1800).optional(),

  /**
   * continuity  — each scene's last frame seeds the next (i2v). A failed scene
   *               blocks the loop: retry with backoff until it succeeds, the
   *               user skips it, or the user aborts. Never advances with a
   *               stale frame.
   * independent — every scene is generated on its own, with no seed frame. A
   *               failed scene is refunded and skipped.
   */
  mode: z.enum(['continuity', 'independent']).default('continuity'),

  /** Max auto-retry attempts per scene before requiring user intervention. */
  maxRetries: z.number().int().min(1).max(50).default(10),

  // Generation config — forwarded to dispatchGeneration
  routingMode: z.enum(['auto', 'manual']).default('auto'),
  selectedModelId: z.string().optional(),
  aspectRatio: z.string().default('16:9'),
  resolution: z.string().default('720p'),
  castMemberIds: z.array(z.string()).max(5).optional(),
  stylePreset: z.string().nullable().optional(),
  cameraPreset: z.string().nullable().optional(),
  cameraIntensity: z.enum(['subtle', 'standard', 'pronounced']).optional(),
  useWikiContext: z.boolean().default(true),
  qualityTarget: z.enum(['draft', 'standard', 'premium']).optional(),
  /** Generate sound with the picture (dialogue, ambience, effects) where the model can. */
  audio: z.boolean().default(false),
  /** Set for showrunner episodes. Ignored while the admin switch is off. */
  showrunner: z
    .object({
      /** Compare each finished shot with canon. */
      shotCheck: z.boolean().default(false),
      /** Extra takes allowed per scene when the check finds a problem. Each one is paid for. */
      maxReshoots: z.number().int().min(0).max(2).default(0),
    })
    .optional(),
});

// ── Script splitting ───────────────────────────────────────────────────

function splitScript(
  script: string,
  clipDurationSec: number,
  targetDurationSec?: number
): string[] {
  const paragraphs = script
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (paragraphs.length > 1) {
    // Multi-scene: each paragraph = one scene prompt
    return paragraphs;
  }

  // Single prompt + target duration → repeat for N clips
  if (targetDurationSec) {
    const clipCount = Math.max(1, Math.ceil(targetDurationSec / clipDurationSec));
    return Array(clipCount).fill(paragraphs[0]);
  }

  return paragraphs;
}

// ── Last frame extraction ──────────────────────────────────────────────

async function extractLastFrame(videoUrl: string, tag: string): Promise<string | null> {
  try {
    const { execFile } = await import('child_process');
    const { promisify } = await import('util');
    const { tmpdir } = await import('os');
    const { join } = await import('path');
    const { readFile, unlink } = await import('fs/promises');
    const execFileAsync = promisify(execFile);

    const outPath = join(tmpdir(), `lastframe-${tag}.jpg`);

    await execFileAsync(
      'ffmpeg',
      ['-y', '-sseof', '-0.1', '-i', videoUrl, '-frames:v', '1', '-q:v', '2', outPath],
      { timeout: 15_000 }
    );

    const buffer = await readFile(outPath);
    unlink(outPath).catch(() => {});

    const manager = getStorageManager();
    const filename = `lastframe-${tag}.jpg`;
    const manifest = await manager.upload(buffer, filename, 'image/jpeg', 'system');
    return manifest.uploads[0]?.url || null;
  } catch (err) {
    console.warn(`[lastframe] Failed for ${tag}:`, (err as Error).message);
    return null;
  }
}

// ── Script-to-Episode background job ───────────────────────────────────

const SCRIPT_JOB_HEARTBEAT_MS = 30_000;
/** A live job with an older heartbeat has lost its server process. */
const SCRIPT_JOB_STALE_MS = 3 * 60_000;
/** Past this, restarting would spend the creator's money on a job they've moved on from. */
const SCRIPT_JOB_RESUME_WINDOW_MS = 24 * 60 * 60_000;
const SCRIPT_JOB_MAX_RESUMES = 3;
const LIVE_SCRIPT_JOB_STATUSES = ['pending', 'generating', 'awaiting_intervention', 'assembling'];

/** Another server process claimed this job, so this one must stop touching it. */
class JobTakenOverError extends Error {}

/**
 * Read a one-shot control signal the user has written onto the job doc,
 * consuming it (clearing the field) so the loop only acts on it once.
 * Signals: 'abort' (stop job), 'skip' (give up on current scene), or
 * 'retry' (wake from awaiting_intervention and try the current scene again).
 */
async function consumeControlSignal(
  jobRef: FirebaseFirestore.DocumentReference,
  runId: string
): Promise<'abort' | 'skip' | 'retry' | null> {
  const snap = await jobRef.get();
  if (snap.data()?.runId !== runId) throw new JobTakenOverError();
  const signal = snap.data()?.controlSignal as 'abort' | 'skip' | 'retry' | undefined;
  if (!signal) return null;
  await jobRef.update({
    controlSignal: FieldValue.delete(),
    controlSignalAt: FieldValue.delete(),
  });
  return signal;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

const AWAITING_INTERVENTION_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/**
 * Wait for the user to decide about a paused scene. Aborts 24h after the pause
 * so forgotten jobs don't poll Firestore forever.
 */
async function awaitDecision(
  jobRef: FirebaseFirestore.DocumentReference,
  runId: string
): Promise<'abort' | 'skip' | 'retry'> {
  const parkedAt = Date.parse((await jobRef.get()).data()?.awaitingInterventionAt) || Date.now();
  while (Date.now() - parkedAt < AWAITING_INTERVENTION_TIMEOUT_MS) {
    const signal = await consumeControlSignal(jobRef, runId);
    if (signal) return signal;
    await sleep(3000);
  }
  console.warn(`[script-to-episode] Job ${jobRef.id} auto-aborted after 24h without a decision`);
  return 'abort';
}

/**
 * Run a job, or carry on with one whose server process died: finished scenes
 * are kept, and the scene that was in progress is generated again.
 */
async function runScriptToEpisode(jobId: string, userId: string, runId: string): Promise<void> {
  const jobRef = scriptJobsCol().doc(jobId);
  const heartbeat = setInterval(() => {
    jobRef.update({ heartbeatAt: Date.now() }).catch(() => undefined);
  }, SCRIPT_JOB_HEARTBEAT_MS);
  heartbeat.unref?.();

  try {
    const jobSnap = await jobRef.get();
    const job = jobSnap.data()!;
    const scenes = job.scenes as { index: number; prompt: string }[];
    const clipDurationSec = job.clipDurationSec as number;
    const mode = (job.mode as 'continuity' | 'independent') || 'continuity';
    const maxRetries = Math.max(1, Math.min(50, (job.maxRetries as number) || 10));

    const savedResults = listClipResults(job.clipResults, scenes.length);
    const wasParked = job.status === 'awaiting_intervention';

    if (!wasParked) {
      await jobRef.update({ status: 'generating', updatedAt: new Date().toISOString() });
    }

    // Resolve cast member reference images once
    let resolvedCastUrls: string[] | undefined;
    const castMemberIds = job.castMemberIds as string[] | undefined;
    if (castMemberIds && castMemberIds.length > 0 && db) {
      try {
        const castDocs = await Promise.all(
          castMemberIds.map((id) => db.collection('castMembers').doc(id).get())
        );
        resolvedCastUrls = castDocs
          .filter((doc) => doc.exists)
          .flatMap((doc) => doc.data()?.referenceImageUrls || [])
          .filter(Boolean);
      } catch {
        // Non-fatal
      }
    }

    const modelOptions: SceneModelOptions = {
      routingMode: job.routingMode,
      selectedModelId: job.selectedModelId,
      durationSec: clipDurationSec,
      resolution: job.resolution,
      qualityTarget: job.qualityTarget,
      audio: job.audio,
    };
    const genRules = await loadGenRules(job.universeId as string);
    const modelLimits: SceneModelLimits = {
      providersWithKey: await getByokProviderSet(userId),
      isAllowed: (id) => !modelRefusal(genRules, id),
    };

    // Universe canon for every scene's prompt. generation.generate adds this
    // before dispatch, so a job calling dispatchGeneration has to do it itself.
    const useWikiContext = (job.useWikiContext as boolean | undefined) ?? true;
    const wikiContext = useWikiContext
      ? await buildGenerationContext({ universeId: job.universeId as string }).catch((err) => {
          console.warn(`[script-to-episode] ${jobId}: wiki context failed:`, err);
          return null;
        })
      : null;

    const showrunner = job.showrunner as { shotCheck: boolean; maxReshoots: number } | null;
    const canon =
      showrunner?.shotCheck && (await isShowrunnerEnabled())
        ? await loadCanon(job.universeId as string).catch((err) => {
            console.warn(`[script-to-episode] ${jobId}: canon for shot checks failed:`, err);
            return null;
          })
        : null;

    let previousLastFrameUrl: string | null = null;
    let aborted = false;

    for (let i = 0; i < scenes.length; i++) {
      if (aborted) break;
      const scene = scenes[i];

      // Settled before a restart.
      const saved = savedResults[i];
      if (saved.status === 'completed' || saved.status === 'failed') {
        if (mode === 'continuity') previousLastFrameUrl = saved.lastFrameUrl ?? null;
        continue;
      }
      // Paused for the user before a restart: stay paused, don't spend.
      let parked = wasParked && saved.status === 'awaiting_intervention';

      if (!parked) {
        await jobRef.update({
          currentSceneIndex: i,
          [`clipResults.${i}.status`]: 'generating',
          [`clipResults.${i}.retryAttempt`]: 0,
          [`clipResults.${i}.retryStatus`]: null,
          updatedAt: new Date().toISOString(),
        });
      }

      const generateOnce = async (scenePrompt: string, takeTag: string): Promise<Take> => {
        const generationId = randomUUID();
        // A start frame already shows the cast, and ByteDance drops it when
        // identity references are sent too. So references are only for scenes
        // that start fresh.
        const startFrameUrl = previousLastFrameUrl;
        let referenceUrls = startFrameUrl ? [] : (resolvedCastUrls ?? []);
        const model = pickSceneModel(
          modelOptions,
          Boolean(startFrameUrl) || referenceUrls.length > 0,
          modelLimits
        );
        if (!model) throw new Error('No video model available for generation');

        if (!startFrameUrl && useWikiContext && takesIdentityRefs(model)) {
          const wikiRefs = await resolveWikiReferences({
            universeId: job.universeId as string,
            prompt: scenePrompt,
          }).catch((err) => {
            console.warn(`[script-to-episode] ${jobId}: wiki references failed:`, err);
            return [];
          });
          // Cast the user picked for this episode comes first.
          referenceUrls = [...new Set([...referenceUrls, ...wikiRefs.map((ref) => ref.url)])];
        }
        referenceUrls = referenceUrls.slice(0, 5);

        const mode = startFrameUrl ? 'image_to_video' : 'text_to_video';
        const ruled = applyPromptRules(genRules, scenePrompt);
        const input: any = {
          prompt: wikiContext ? `${wikiContext}\n\n${ruled.prompt}` : ruled.prompt,
          negativePrompt: ruled.negativePrompt,
          mode,
          durationSec: clipDurationSec,
          resolution: job.resolution,
          aspectRatio: job.aspectRatio,
          routingMode: job.routingMode,
          audio: Boolean(job.audio) && model.supportsAudio,
          useWikiContext,
          universeId: job.universeId,
        };

        if (startFrameUrl) {
          input.startFrameUrl = startFrameUrl;
          input.imageUrl = startFrameUrl;
        }
        if (job.stylePreset) input.stylePreset = job.stylePreset;
        if (job.cameraPreset) input.cameraPreset = job.cameraPreset;
        if (job.cameraIntensity) input.cameraIntensity = job.cameraIntensity;

        const result = await dispatchGeneration(
          model,
          input,
          referenceUrls.length > 0 ? referenceUrls : undefined,
          userId
        );

        if (result.status === 'failed' || !result.videoUrl) {
          throw new Error(result.error || 'Generation failed — no video URL returned');
        }

        // Persist generation record for analytics
        await saveGenerationRecord({
          id: generationId,
          userId,
          universeId: job.universeId as string,
          routingMode: job.routingMode as 'auto' | 'manual',
          finalModelId: model.id,
          provider: model.provider,
          status: 'completed',
          prompt: scenePrompt,
          mode,
          durationSec: clipDurationSec,
          resolution: job.resolution as string,
          aspectRatio: job.aspectRatio as string,
          providerCostUsd: model.providerCostUsd,
          fiatPriceUsd: model.fiatPriceUsd,
          loarPriceUsd: model.loarPriceUsd,
          creditsCharged: job.creditsPerClip as number,
          marginUsd: model.fiatPriceUsd - model.providerCostUsd,
          routingReasonCode:
            job.routingMode === 'manual' ? 'manual_user_selection' : 'default_draft_model',
          videoUrl: result.videoUrl,
          createdAt: new Date(),
          completedAt: new Date(),
        });

        // Provider URLs expire, and Google's need its key to read at all, so
        // the episode has to point at our own copy.
        const permanentUrl = await persistVideoToStorage({
          generationId,
          videoUrl: result.videoUrl,
          userId,
          modelId: model.id,
          prompt: scenePrompt,
        });
        if ((await jobRef.get()).data()?.runId !== runId) throw new JobTakenOverError();
        const videoUrl = permanentUrl ?? result.videoUrl;
        const lastFrameUrl = await extractLastFrame(videoUrl, `${jobId}-scene-${i}${takeTag}`);
        return { videoUrl, generationId, modelId: model.id, lastFrameUrl };
      };

      const checkShot = (first: Take) =>
        pickBestTake({
          first,
          maxReshoots: showrunner?.maxReshoots ?? 0,
          review: async (take) => {
            try {
              const middle = await extractVideoThumbnail(
                take.videoUrl,
                `shot-check-${take.generationId}`,
                { seekSeconds: clipDurationSec / 2, width: 768, uploaderUid: userId }
              );
              const frameUrls = [middle, take.lastFrameUrl].filter((u): u is string => Boolean(u));
              if (!canon || frameUrls.length === 0) return null;
              return await reviewShot({ canon, userId, scene: scene.prompt, frameUrls });
            } catch (err) {
              console.warn(
                `[script-to-episode] ${jobId}: shot check failed for scene ${i}:`,
                (err as Error).message
              );
              return null;
            }
          },
          reshoot: async (prompt, attempt) => {
            try {
              return await generateOnce(prompt, `-take-${attempt + 1}`);
            } catch (err) {
              if (err instanceof JobTakenOverError) throw err;
              console.warn(
                `[script-to-episode] ${jobId}: reshoot failed for scene ${i}:`,
                (err as Error).message
              );
              return null;
            }
          },
          // Left in place for the loop to act on; this only avoids more spending.
          shouldStop: async () => Boolean((await jobRef.get()).data()?.controlSignal),
          onProgress: async (check) => {
            await jobRef.update({
              [`clipResults.${i}.shotCheck`]: check,
              updatedAt: new Date().toISOString(),
            });
          },
        });

      // ── Retry loop ──────────────────────────────────────────────────
      //
      // In continuity mode, a scene failure blocks the loop — we cannot
      // advance without its last frame. Retry with exponential backoff
      // up to maxRetries. If still failing, transition to
      // `awaiting_intervention` and wait for the user to skip, abort, or
      // hit retry. In independent mode, fall back to the legacy 2-attempt
      // behavior where a failed scene is refunded and the loop moves on.
      //
      // Backoff: 10s → 20s → 40s → ... capped at 5 minutes.
      //
      const hardRetryCap = mode === 'continuity' ? maxRetries : 2;
      const BACKOFF_BASE_MS = 10_000;
      const BACKOFF_CAP_MS = 5 * 60_000;

      let attempt = 0;
      let retried = false;
      let clipDone = false;
      let sceneSkipped = false;
      let lastError: string | undefined = saved.error ?? undefined;

      while (!clipDone && !aborted) {
        if (parked) {
          const decision = await awaitDecision(jobRef, runId);
          if (decision === 'abort') {
            aborted = true;
            break;
          }
          if (decision === 'skip') {
            sceneSkipped = true;
            break;
          }
          // Reset counter so user gets a fresh retry budget.
          parked = false;
          attempt = 0;
          retried = true;
          await jobRef.update({
            status: 'generating',
            [`clipResults.${i}.status`]: 'generating',
            [`clipResults.${i}.retryStatus`]: 'retrying',
            [`clipResults.${i}.retryAttempt`]: 0,
            [`clipResults.${i}.error`]: null,
            awaitingInterventionAt: FieldValue.delete(),
            updatedAt: new Date().toISOString(),
          });
        }

        // Honor any user signal queued before this attempt starts.
        const pre = await consumeControlSignal(jobRef, runId);
        if (pre === 'abort') {
          aborted = true;
          break;
        }
        if (pre === 'skip') {
          sceneSkipped = true;
          break;
        }

        try {
          if (attempt > 0) {
            await jobRef.update({
              [`clipResults.${i}.retryStatus`]: 'retrying',
              [`clipResults.${i}.retryAttempt`]: attempt,
              [`clipResults.${i}.status`]: 'generating',
              updatedAt: new Date().toISOString(),
            });
          }

          let take = await generateOnce(scene.prompt, '');
          let shotCheck: ShotCheck | null = null;
          if (canon) ({ take, check: shotCheck } = await checkShot(take));
          const { videoUrl, generationId, modelId, lastFrameUrl } = take;
          // No frame means the next scene starts fresh, never from a stale one.
          if (mode === 'continuity') previousLastFrameUrl = lastFrameUrl;

          void publishToGallery({
            creatorUid: userId,
            universeId: job.universeId as string,
            mediaUrl: videoUrl,
            mediaType: 'ai-video',
            title: `${job.title as string} — Scene ${i + 1}`,
            description: scene.prompt,
            thumbnailUrl: lastFrameUrl,
            generationId,
            generationModel: modelId,
            tags: ['episode', 'script-to-episode'],
          });

          await jobRef.update({
            [`clipResults.${i}`]: {
              index: i,
              status: 'completed',
              generationId,
              videoUrl,
              lastFrameUrl: lastFrameUrl || null,
              error: null,
              retried,
              retryAttempt: attempt,
              retryStatus: null,
              shotCheck,
            },
            updatedAt: new Date().toISOString(),
          });
          clipDone = true;
        } catch (err) {
          if (err instanceof JobTakenOverError) throw err;
          lastError = (err as Error).message?.slice(0, 300) || 'Unknown error';
          retried = attempt > 0 ? true : retried;
          attempt++;

          // Retrying can't fix a missing key; stop and let the user act.
          if (err instanceof NoKeyAvailableError) attempt = Math.max(attempt, hardRetryCap);

          if (attempt < hardRetryCap) {
            const backoffMs = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
            const retryAt = new Date(Date.now() + backoffMs).toISOString();
            await jobRef.update({
              [`clipResults.${i}.retryAttempt`]: attempt,
              [`clipResults.${i}.retryStatus`]: 'backing_off',
              [`clipResults.${i}.retryAt`]: retryAt,
              [`clipResults.${i}.error`]: lastError,
              updatedAt: new Date().toISOString(),
            });
            // Sleep in 2s ticks so user signals are seen promptly.
            const deadline = Date.now() + backoffMs;
            while (Date.now() < deadline && !aborted) {
              const s = await consumeControlSignal(jobRef, runId);
              if (s === 'abort') {
                aborted = true;
                break;
              }
              if (s === 'skip') {
                sceneSkipped = true;
                break;
              }
              // 'retry' during backoff means "try now" — break out of sleep.
              if (s === 'retry') break;
              await sleep(Math.min(2000, deadline - Date.now()));
            }
            if (sceneSkipped || aborted) break;
            continue;
          }

          // ── Retries exhausted ─────────────────────────────────────
          if (mode === 'independent') {
            // Refund and keep going.
            sceneSkipped = true;
            break;
          }

          // Continuity: park the job and wait for the user.
          const parkedAt = new Date().toISOString();
          await jobRef.update({
            status: 'awaiting_intervention',
            [`clipResults.${i}.status`]: 'awaiting_intervention',
            [`clipResults.${i}.retryAttempt`]: attempt,
            [`clipResults.${i}.retryStatus`]: 'awaiting_intervention',
            [`clipResults.${i}.error`]: lastError,
            awaitingInterventionAt: parkedAt,
            updatedAt: parkedAt,
          });
          parked = true;
        }
      }

      if (sceneSkipped) {
        await jobRef.update({
          [`clipResults.${i}`]: {
            index: i,
            status: 'failed',
            error: lastError || 'Skipped by user',
            retried: true,
            retryAttempt: attempt,
            retryStatus: 'skipped',
          },
          creditsRefunded: FieldValue.increment(job.creditsPerClip as number),
          updatedAt: new Date().toISOString(),
        });
        try {
          await refundCredits(userId, job.creditsPerClip as number);
        } catch (refundErr) {
          console.error(`[script-to-episode] Refund failed for scene ${i}:`, refundErr);
        }
        // Continuity chain is broken for this scene: clear the seed frame so
        // the next scene starts as text_to_video rather than i2v from a
        // frame that no longer matches the narrative beat.
        if (mode === 'continuity') previousLastFrameUrl = null;
      }
    }

    if (aborted) {
      await jobRef.update({
        status: 'aborted',
        abortedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    // ── Assemble episode from completed clips ──────────────────────────

    await jobRef.update({ status: 'assembling', updatedAt: new Date().toISOString() });

    const finalSnap = await jobRef.get();
    const completedResults = listClipResults(finalSnap.data()!.clipResults, scenes.length).filter(
      (r) => r.status === 'completed' && r.videoUrl
    );
    const completedScenes = completedResults.map((r) => scenes[r.index].prompt);
    const completedClips = completedResults.map((r) => ({
      nodeId: r.generationId || `scene-${r.index}`,
      label: (scenes[r.index]?.prompt || `Scene ${r.index + 1}`).slice(0, 80),
      videoUrl: r.videoUrl as string,
      trimStart: 0,
      trimEnd: 0,
    }));

    if (completedClips.length > 0) {
      // Derived from the job, so assembling again after a restart can't duplicate it.
      const episodeId = jobId;
      const now = new Date().toISOString();
      await episodesCol()
        .doc(episodeId)
        .set({
          id: episodeId,
          universeId: job.universeId,
          title: job.title,
          description: `Auto-generated from script (${completedClips.length} clips)`,
          clips: completedClips,
          clipCount: completedClips.length,
          creatorId: userId,
          createdAt: now,
          updatedAt: now,
          exportUrl: null,
          source: 'script_to_episode',
          batchJobId: jobId,
        });

      await jobRef.update({
        status: 'completed',
        episodeId,
        completedAt: now,
        updatedAt: now,
      });
      if (showrunner && (await isShowrunnerEnabled())) {
        void rememberEpisode({
          universeId: job.universeId as string,
          uid: userId,
          episodeId,
          title: job.title as string,
          scenes: completedScenes,
        }).catch((err) =>
          console.warn(`[script-to-episode] ${jobId}: story memory failed:`, (err as Error).message)
        );
      }
      trackQuests(userId, [{ questId: 'script_to_episode' }, { questId: 'first_episode' }]);

      void captureServerEvent('episode:generated', {
        distinctId: userId,
        episodeId,
        universeId: job.universeId,
        clipCount: completedClips.length,
        source: 'script_to_episode',
      });
    } else {
      await jobRef.update({
        status: 'failed',
        error: 'All clip generations failed',
        completedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
  } catch (err: any) {
    if (err instanceof JobTakenOverError) {
      console.warn(`[script-to-episode] Job ${jobId} was taken over by another process`);
      return;
    }
    console.error(`[script-to-episode] Job ${jobId} failed:`, err);
    await jobRef.update({
      status: 'failed',
      error: err.message?.slice(0, 500) || 'Unknown error',
      completedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  } finally {
    clearInterval(heartbeat);
  }
}

const isStale = (job: FirebaseFirestore.DocumentData): boolean =>
  LIVE_SCRIPT_JOB_STATUSES.includes(job.status) &&
  Date.now() - lastHeartbeat(job) >= SCRIPT_JOB_STALE_MS;

const lastHeartbeat = (job: FirebaseFirestore.DocumentData): number =>
  (job.heartbeatAt as number | undefined) ?? (Date.parse(job.updatedAt) || 0);

/**
 * Restart one job if its server process died (redeploy or crash). The claim is
 * a transaction, so replicas can race for it. A job that is too old, keeps
 * dying, or predates heartbeats is failed instead, which also frees the
 * creator's concurrent-job slot.
 */
export async function recoverScriptJob(jobId: string): Promise<'resumed' | 'failed' | null> {
  const ref = scriptJobsCol().doc(jobId);
  const runId = randomUUID();
  const claim = await db.runTransaction(async (tx) => {
    const job = (await tx.get(ref)).data();
    if (!job || !isStale(job)) return null;
    const resumeCount = ((job.resumeCount as number | undefined) ?? 0) + 1;
    const userId = job.userId as string;
    if (
      job.heartbeatAt &&
      Date.now() - lastHeartbeat(job) < SCRIPT_JOB_RESUME_WINDOW_MS &&
      resumeCount <= SCRIPT_JOB_MAX_RESUMES
    ) {
      tx.update(ref, { runId, resumeCount, heartbeatAt: Date.now() });
      return { outcome: 'resumed' as const, userId };
    }
    const now = new Date().toISOString();
    tx.update(ref, {
      runId,
      status: 'failed',
      error: 'Interrupted by a server restart. Finished clips are in your gallery.',
      completedAt: now,
      updatedAt: now,
    });
    return { outcome: 'failed' as const, userId };
  });
  if (claim?.outcome === 'resumed') {
    void runScriptToEpisode(jobId, claim.userId, runId).catch((err) => {
      console.error(`[script-to-episode] Uncaught error in job ${jobId}:`, err);
    });
  }
  return claim?.outcome ?? null;
}

async function recoverStaleScriptJobs(): Promise<void> {
  const live = await scriptJobsCol()
    .where('status', 'in', LIVE_SCRIPT_JOB_STATUSES)
    .limit(200)
    .get();
  for (const doc of live.docs) {
    if (!isStale(doc.data())) continue;
    const outcome = await recoverScriptJob(doc.id).catch((err) => {
      console.warn(`[script-to-episode] Could not recover job ${doc.id}:`, err);
      return null;
    });
    if (outcome) console.log(`[script-to-episode] Interrupted job ${doc.id}: ${outcome}`);
  }
}

let resumeTimer: ReturnType<typeof setInterval> | null = null;

/** Boot hook: sweep shortly after start, then periodically. */
export function startScriptJobResume(): void {
  if (resumeTimer || !db) return;
  const sweep = () =>
    recoverStaleScriptJobs().catch((err) =>
      console.warn('[script-to-episode] recovery sweep failed:', err)
    );
  setTimeout(sweep, 45_000).unref?.();
  resumeTimer = setInterval(sweep, SCRIPT_JOB_STALE_MS);
  resumeTimer.unref?.();
}

/** Throws unless the caller (and, for an API key, its scopes) may change this universe's canon. */
async function assertCanPublishCanon(
  universeId: string,
  user: { uid: string; address?: string; apiKeyPermissions?: string[] }
): Promise<void> {
  if (!hasScope(user.apiKeyPermissions, 'universes.manage')) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'API key lacks required permission: universes.manage',
    });
  }
  // `uid` is lowercased, which breaks case-sensitive Solana owners; prefer the wallet.
  if (!(await canPublishCanon(universeId, user.address ?? user.uid))) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message:
        'Only the universe owner, or a team admin or moderator they added, can publish or edit canon episodes.',
    });
  }
}

/**
 * Canon episodes of the given (featured or approved) universes, newest first.
 *
 * Until Dec 2026 anyone could publish canon into a fun universe, so old canon
 * is not proof of approval: whoever published it (`canonizedBy`, or the author
 * on older docs) must hold canon rights. Episodes with neither come from our
 * own backfill scripts (`episodes.create` always stamps a creator).
 *
 * `autoCanon` is no proof either: that backfill turns every on-chain node into
 * canon, and universes let anyone create nodes by default. An outside author's
 * episode shows once the owner approves it through `publishAsCanon`.
 */
async function loadCuratedEpisodes(universeIds: string[]): Promise<any[]> {
  const perUniverse = await Promise.all(
    universeIds.map(async (universeId) => {
      const snap = await episodesCol()
        .where('universeId', 'in', universeIdQueryKeys(universeId))
        .where('isCanon', '==', true)
        .get();
      const episodes = snap.docs.map((d) => d.data() as any);
      const publisherOf = (e: any) => (e.canonizedBy ?? e.creatorId) as string | undefined;
      const publishers = [
        ...new Set(episodes.map(publisherOf).filter((uid): uid is string => !!uid)),
      ];
      const trusted = new Set<string>();
      await Promise.all(
        publishers.map(async (uid) => {
          if (await canPublishCanon(universeId, uid)) trusted.add(uid);
        })
      );
      return episodes.filter((e) => {
        const publisher = publisherOf(e);
        return !publisher || trusted.has(publisher);
      });
    })
  );
  return perUniverse
    .flat()
    .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
}

// ── Router ──────────────────────────────────────────────────────────────

export const episodesRouter = router({
  /** Create a new episode with an ordered clip list */
  create: protectedProcedure
    .use(requirePermission('entities.create'))
    .input(
      z.object({
        universeId: z.string().min(1),
        title: z.string().min(1).max(200),
        description: z.string().max(2000).default(''),
        clips: z.array(clipSchema).min(1).max(200),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const episodeId = randomUUID();
      const now = new Date().toISOString();

      await episodesCol().doc(episodeId).set({
        id: episodeId,
        universeId: input.universeId,
        title: input.title,
        description: input.description,
        clips: input.clips,
        clipCount: input.clips.length,
        creatorId: ctx.user.uid,
        createdAt: now,
        updatedAt: now,
        exportUrl: null,
        // Episodes start as drafts. `publishAsCanon` is the one-way gesture
        // that flips `isCanon` to true. `canonTipNodeId` records the on-chain
        // anchor (for monetized universes) so a future multi-branch canon
        // model can migrate without an on-chain rewrite.
        isCanon: false,
        canonTipNodeId: null,
        canonizedAt: null,
        canonTxHash: null,
      });
      trackQuests(ctx.user.uid, [{ questId: 'first_episode' }]);

      return { id: episodeId };
    }),

  /**
   * Update clip order, add/remove clips, or change metadata.
   *
   * `versionKind` records a restore point of the resulting state: `manual`
   * (an explicit Save / export) always does, `auto` (background autosave) at
   * most every 10 minutes. Identical consecutive states are never duplicated.
   */
  update: protectedProcedure
    .use(requirePermission('entities.update'))
    .input(
      z.object({
        episodeId: z.string().min(1),
        title: z.string().min(1).max(200).optional(),
        description: z.string().max(2000).optional(),
        clips: z.array(clipSchema).min(1).max(200).optional(),
        overlays: z.array(overlaySchema).max(MAX_OVERLAYS).optional(),
        soundtrack: soundtrackSchema.nullable().optional(),
        audioMix: audioMixSchema.nullable().optional(),
        exportSettings: exportSettingsSchema.optional(),
        versionKind: z.enum(['manual', 'auto']).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const doc = await episodesCol().doc(input.episodeId).get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });
      const before = doc.data()!;
      if (before.creatorId !== ctx.user.uid) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the episode creator' });
      }
      // Editing a canon episode changes canon, so authorship alone isn't enough:
      // otherwise an approved draft could be swapped out after publishing.
      if (before.isCanon && before.universeId) {
        await assertCanPublishCanon(before.universeId, ctx.user);
      }

      const updates: Record<string, any> = { updatedAt: new Date().toISOString() };
      if (input.title) updates.title = input.title;
      if (input.description !== undefined) updates.description = input.description;
      if (input.clips) {
        updates.clips = input.clips;
        updates.clipCount = input.clips.length;
      }
      if (input.overlays) updates.overlays = input.overlays;
      if (input.soundtrack !== undefined) updates.soundtrack = input.soundtrack;
      if (input.audioMix !== undefined) {
        // The untouched default is stored as null (see isDefaultMix).
        updates.audioMix =
          input.audioMix && !isDefaultMix(input.audioMix as StoredMix) ? input.audioMix : null;
      }
      if (input.exportSettings) updates.exportSettings = input.exportSettings;

      // The export is only stale when something it renders actually changed —
      // autosaving an identical cut must not throw away a finished export.
      const changed = (key: 'clips' | 'overlays' | 'soundtrack' | 'audioMix' | 'exportSettings') =>
        key in updates && stableJson(updates[key]) !== stableJson(before[key] ?? null);
      if (
        changed('clips') ||
        changed('overlays') ||
        changed('soundtrack') ||
        changed('audioMix') ||
        changed('exportSettings')
      ) {
        updates.exportUrl = null;
      }

      await episodesCol().doc(input.episodeId).update(updates);

      if (input.versionKind) {
        await recordVersion(input.episodeId, { ...before, ...updates }, input.versionKind).catch(
          (err) => console.error('[episodes.update] version snapshot failed:', err)
        );
      }
      return { ok: true };
    }),

  /** Restore points for an episode, newest first. Creator-only, like `update`. */
  listVersions: protectedProcedure
    .input(z.object({ episodeId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      await assertEpisodeCreator(input.episodeId, ctx.user.uid);
      const snap = await versionsCol(input.episodeId)
        .orderBy('createdAt', 'desc')
        .limit(VERSIONS_KEEP)
        .get();
      return snap.docs.map((d) => {
        const v = d.data();
        return {
          id: d.id,
          createdAt: v.createdAt as string,
          kind: v.kind as 'manual' | 'auto',
          title: (v.title as string) ?? '',
          clipCount: (v.clipCount as number) ?? 0,
        };
      });
    }),

  /** One restore point's full content; the client applies it (undoably) and saves. */
  getVersion: protectedProcedure
    .input(z.object({ episodeId: z.string().min(1), versionId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      await assertEpisodeCreator(input.episodeId, ctx.user.uid);
      const doc = await versionsCol(input.episodeId).doc(input.versionId).get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });
      const v = doc.data()!;
      return {
        id: doc.id,
        createdAt: v.createdAt as string,
        title: (v.title as string) ?? '',
        description: (v.description as string) ?? '',
        clips: (v.clips ?? []) as EpisodeClip[],
        overlays: (v.overlays ?? []) as Array<z.infer<typeof overlaySchema>>,
        soundtrack: (v.soundtrack ?? null) as z.infer<typeof soundtrackSchema> | null,
        audioMix: (v.audioMix ?? null) as z.infer<typeof audioMixSchema> | null,
      };
    }),

  /**
   * Get a single episode.
   *
   * Drafts (isCanon === false) are only visible to the creator, the universe
   * admin (creator or Safe signer), or an active team member. Public viewers
   * only ever see canon episodes.
   */
  get: publicProcedure
    .input(z.object({ episodeId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const doc = await episodesCol().doc(input.episodeId).get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });
      const data = doc.data()!;

      if (data.universeId) {
        const { assertUniverseReadable } = await import('../../lib/universe-access');
        await assertUniverseReadable(String(data.universeId), ctx.user ?? null);
      }

      if (data.isCanon) return data;

      const callerUid = ctx.user?.uid?.toLowerCase();
      if (callerUid && data.creatorId?.toLowerCase?.() === callerUid) return data;

      if (
        data.universeId &&
        (await isUniverseCollaborator(data.universeId as string, ctx.user?.address ?? callerUid))
      ) {
        return data;
      }

      throw new TRPCError({ code: 'NOT_FOUND' });
    }),

  /**
   * List episodes for a universe.
   *
   * Drafts are only returned to the creator, the universe admin, or an active
   * team member. Public viewers receive canon-only listings.
   */
  list: publicProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        limit: z.number().min(1).max(50).default(20),
      })
    )
    .query(async ({ input, ctx }) => {
      const { assertUniverseReadable } = await import('../../lib/universe-access');
      await assertUniverseReadable(input.universeId, ctx.user ?? null);

      const keys = universeIdQueryKeys(input.universeId);
      const canSeeDrafts = await isUniverseCollaborator(
        keys[0] ?? input.universeId,
        ctx.user?.address ?? ctx.user?.uid
      );

      // Equality on each stored casing (lowercase doc id and EIP-55 address).
      // One `in` query would need a different composite index than the
      // universeId + isCanon + createdAt index this listing already uses.
      const snaps = await Promise.all(
        keys.map((universeId) => {
          let query = episodesCol().where('universeId', '==', universeId);
          if (!canSeeDrafts) query = query.where('isCanon', '==', true);
          return query.orderBy('createdAt', 'desc').limit(input.limit).get();
        })
      );

      const byId = new Map<string, FirebaseFirestore.DocumentData>();
      for (const snap of snaps) {
        for (const doc of snap.docs) byId.set(doc.id, doc.data());
      }
      return [...byId.values()]
        .sort((a, b) => episodeCreatedAtMs(b.createdAt) - episodeCreatedAtMs(a.createdAt))
        .slice(0, input.limit);
    }),

  /**
   * Cross-universe feed of canon episodes for the home page rails. Returns
   * each episode hydrated with light universe metadata (name, image, creator)
   * so the client can render Netflix-style cards without a second round-trip.
   * Hidden and private universes are filtered out.
   */
  feed: publicProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(50).default(20),
        /** Cap how many episodes a single universe can occupy in the feed so a
         *  bursty universe (e.g. one that just backfilled dozens of episodes)
         *  doesn't drown out everyone else. Default 3. Set to 0 to disable. */
        perUniverseCap: z.number().min(0).max(50).default(3),
        /** Landing page: admin-featured universes only. Every other caller gets
         *  all approved universes (services/showcase.ts). Either way, episodes
         *  must be published by someone with canon rights there. */
        curatedOnly: z.boolean().default(false),
      })
    )
    .query(async ({ input }) => {
      const episodes = await loadCuratedEpisodes(
        input.curatedOnly
          ? (await getPublicFeatured()).featuredUniverseIds
          : [...(await approvedUniverses()).keys()]
      );
      if (episodes.length === 0) return [] as Array<any>;

      const universeIds = Array.from(
        new Set(
          episodes
            .map((e) => e.universeId as string | undefined)
            .filter((id): id is string => !!id)
            .map(normalizeUniverseId)
        )
      );
      if (universeIds.length === 0) return [] as Array<any>;

      const refs = universeIds.map((id) => db.collection('cinematicUniverses').doc(id));
      const universeDocs = await db.getAll(...refs);
      const universeMap = new Map<
        string,
        { id: string; name: string; imageURL: string; creator: string | null }
      >();
      for (const doc of universeDocs) {
        if (!doc.exists) continue;
        const data = doc.data() as any;
        if (data.isHidden || data.isPrivate) continue;
        universeMap.set(doc.id, {
          id: doc.id,
          name: data.name || data.description?.slice(0, 40) || '',
          imageURL: data.image_url || data.imageURL || data.portrait_image_url || '',
          creator: data.creator || null,
        });
      }

      // Cap per-universe so a single bursty universe (Voidborn-style backfill)
      // can't fill the entire rail. Episodes are already createdAt-desc, so
      // each universe keeps its newest N. Falls back to the legacy uncapped
      // behavior when perUniverseCap is 0.
      const perUniverseCount = new Map<string, number>();
      const cap = input.perUniverseCap;
      const hydrated = episodes
        .map((ep) => {
          const universeKey = normalizeUniverseId((ep.universeId as string) ?? '');
          const u = universeMap.get(universeKey);
          if (!u) return null;
          if (cap > 0) {
            const used = perUniverseCount.get(universeKey) ?? 0;
            if (used >= cap) return null;
            perUniverseCount.set(universeKey, used + 1);
          }
          const firstClip = Array.isArray(ep.clips) ? ep.clips[0] : null;
          return {
            id: ep.id as string,
            universeId: ep.universeId as string,
            title: (ep.title as string) || 'Untitled episode',
            description: (ep.description as string) || '',
            clipCount: (ep.clipCount as number) ?? (Array.isArray(ep.clips) ? ep.clips.length : 0),
            videoUrl: (firstClip?.videoUrl as string | undefined) ?? null,
            thumbnailUrl: (ep.thumbnailUrl as string | undefined) ?? null,
            exportUrl: (ep.exportUrl as string | undefined) ?? null,
            sourceCreator: (ep.sourceCreator as string | null) ?? null,
            createdAt: (ep.createdAt as string | null) ?? null,
            isCanon: !!ep.isCanon,
            universe: u,
          };
        })
        .filter((x): x is NonNullable<typeof x> => !!x);

      // If the cap left us short of `limit` (e.g., only 1–2 universes have
      // canon episodes at all), top up with the dropped overflow rather than
      // returning a near-empty rail.
      if (hydrated.length < input.limit && cap > 0) {
        const seen = new Set(hydrated.map((h) => h.id));
        const overflow = episodes
          .map((ep) => {
            if (seen.has(ep.id)) return null;
            const universeKey = normalizeUniverseId((ep.universeId as string) ?? '');
            const u = universeMap.get(universeKey);
            if (!u) return null;
            const firstClip = Array.isArray(ep.clips) ? ep.clips[0] : null;
            return {
              id: ep.id as string,
              universeId: ep.universeId as string,
              title: (ep.title as string) || 'Untitled episode',
              description: (ep.description as string) || '',
              clipCount:
                (ep.clipCount as number) ?? (Array.isArray(ep.clips) ? ep.clips.length : 0),
              videoUrl: (firstClip?.videoUrl as string | undefined) ?? null,
              thumbnailUrl: (ep.thumbnailUrl as string | undefined) ?? null,
              exportUrl: (ep.exportUrl as string | undefined) ?? null,
              sourceCreator: (ep.sourceCreator as string | null) ?? null,
              createdAt: (ep.createdAt as string | null) ?? null,
              isCanon: !!ep.isCanon,
              universe: u,
            };
          })
          .filter((x): x is NonNullable<typeof x> => !!x);
        hydrated.push(...overflow);
      }

      return hydrated.slice(0, input.limit);
    }),

  /**
   * Top universes ranked by canon-episode count. Used by the home page
   * "Binge-Worthy" rail so we can rank by real episodes (multi-clip groups
   * count once each) rather than raw on-chain node count.
   */
  topUniverses: publicProcedure
    .input(z.object({ limit: z.number().min(1).max(50).default(15) }))
    .query(async ({ input }) => {
      const snap = await episodesCol().where('isCanon', '==', true).get();
      const approved = await approvedUniverses();
      const counts = new Map<string, number>();
      for (const doc of snap.docs) {
        const uid = normalizeUniverseId((doc.data().universeId as string | undefined) ?? '');
        if (!approved.has(uid)) continue;
        counts.set(uid, (counts.get(uid) ?? 0) + 1);
      }
      return Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, input.limit)
        .map(([universeId, count]) => ({ universeId, count }));
    }),

  /**
   * Promote an episode to canon. **One-way** — cannot be reversed.
   *
   * For `fun` universes, canon is a Firestore flag only (off-chain).
   * For `monetized` universes, canon is an on-chain concept. The client must
   * first sign `Universe.setCanonForEpisode(tipNodeId, episodeHash)` and pass
   * the resulting txHash + tipNodeId here; we verify the `EpisodeCanonized`
   * event in the receipt matches and then mirror `isCanon: true` to Firestore.
   * The on-chain event remains the source of truth.
   */
  publishAsCanon: protectedProcedure
    .use(requirePermission('universes.manage'))
    .input(
      z.object({
        episodeId: z.string().min(1),
        /** Required for monetized universes; ignored for fun. */
        txHash: z
          .string()
          .regex(/^0x[a-fA-F0-9]{64}$/)
          .optional(),
        /** On-chain canon tip node id at the moment of canonization. Recorded
         *  for forward-compat with a future multi-branch canon model. */
        canonTipNodeId: z.string().optional(),
        /** Skip the Z.AI vision-based canon-consistency advisory. Use when
         *  the creator has already reviewed the score from the preview
         *  endpoint and wants to override an off-canon-high verdict. */
        bypassCanonCheck: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const ref = episodesCol().doc(input.episodeId);
      const doc = await ref.get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });

      const data = doc.data()!;
      // Backfilled canon nobody has signed off on can still be approved, which
      // is what lets it onto the homepage (see loadCuratedEpisodes).
      const awaitsApproval = data.autoCanon === true && !data.canonizedBy;
      if (data.isCanon && !awaitsApproval) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Episode is already canon',
        });
      }

      const universeId = data.universeId && normalizeUniverseId(data.universeId as string);
      if (!universeId) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Episode is missing universeId',
        });
      }

      await assertCanPublishCanon(universeId, ctx.user);

      const universeDoc = await db.collection('cinematicUniverses').doc(universeId).get();
      if (!universeDoc.exists) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' });
      }
      const universeType =
        (universeDoc.data()?.universeType as 'fun' | 'monetized' | undefined) ?? 'monetized';

      // Physics gate: block canon if the episode content (description +
      // clip labels) trips any `must`-severity law. `should` violations are
      // advisory; universes with no declared laws return zero violations.
      // Concatenate and call once — one Firestore read for laws, and the
      // handler emits at most one violation per law so dedup isn't needed.
      const description = (data.description as string | undefined) ?? '';
      const clipLabels = Array.isArray(data.clips)
        ? (data.clips as Array<{ label?: string }>)
            .map((c) => c?.label ?? '')
            .filter((s) => s.length > 0)
            .join('\n')
        : '';
      const physicsBlob = [description, clipLabels].filter((s) => s.length > 0).join('\n');
      if (physicsBlob.trim().length > 0) {
        const { violations } = await validateAgainstLaws(universeId, physicsBlob);
        const blocking = violations.filter((v) => v.severity === 'must');
        if (blocking.length > 0) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Canon blocked by physics: ${blocking.map((v) => v.name).join(', ')}`,
          });
        }
      }

      // Z.AI canon advisory — vision check on the first clip's frame against
      // the universe lore. Soft-fails to null on infra issues (no key, no
      // playable clip, ffmpeg failure) so it cannot DOS canon. Hard blocks
      // only on verdict="off-canon" with at least one high-severity
      // contradiction; the creator can override by re-calling with
      // bypassCanonCheck=true after reviewing the preview.
      const canonAdvisory = input.bypassCanonCheck
        ? null
        : await runEpisodeCanonCheck(input.episodeId, ctx.user.uid).catch((err) => {
            console.warn('[publishAsCanon] canon advisory failed', err);
            return null;
          });
      if (shouldBlockCanonPublish(canonAdvisory)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Canon blocked by Z.AI consistency review (score ${canonAdvisory?.score}/100): ${canonAdvisory?.summary}. Re-call with bypassCanonCheck=true to override.`,
        });
      }

      const now = new Date().toISOString();

      if (universeType === 'fun') {
        const batch = db.batch();
        batch.update(ref, {
          isCanon: true,
          canonizedAt: data.canonizedAt ?? now,
          canonizedBy: ctx.user.address ?? ctx.user.uid,
          canonTipNodeId: input.canonTipNodeId ?? null,
          updatedAt: now,
        });
        batch.set(db.collection('contentAuditLog').doc(), {
          action: 'episode_canonized',
          universeId,
          episodeId: input.episodeId,
          universeType,
          actorUid: ctx.user.uid,
          actorAddress: ctx.user.address ?? null,
          canonAdvisory: canonAdvisory
            ? {
                score: canonAdvisory.score,
                verdict: canonAdvisory.verdict,
                contradictionCount: canonAdvisory.contradictions.length,
                bypassed: !!input.bypassCanonCheck,
              }
            : null,
          createdAt: now,
        });
        await batch.commit();
        return {
          ok: true,
          isCanon: true,
          universeType,
          canonAdvisory: canonAdvisory ?? null,
        };
      }

      // Monetized: on-chain canon required. The creator must have already
      // called `Universe.setCanonForEpisode(tipNodeId, episodeHash)` and passes
      // the resulting txHash here. We fetch the receipt, verify the
      // `EpisodeCanonized` event matches this episode, then flip the Firestore
      // mirror. The on-chain event is the source of truth; this mirror exists
      // only for fast listing queries.
      if (!input.txHash || !input.canonTipNodeId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            'Monetized universes require txHash + canonTipNodeId from a signed setCanonForEpisode transaction',
        });
      }

      const chainId = universeDoc.data()?.chainId as number | undefined;
      const client = getChainClient(chainId);
      const receipt = await client.getTransactionReceipt({
        hash: input.txHash as `0x${string}`,
      });
      if (receipt.status !== 'success') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Transaction did not succeed on-chain',
        });
      }

      const expectedAddress = getAddress(universeId);
      const expectedEpisodeHash = keccak256(toBytes(input.episodeId));
      let expectedTipNodeId: bigint;
      try {
        expectedTipNodeId = BigInt(input.canonTipNodeId);
      } catch {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'canonTipNodeId is not a valid integer',
        });
      }

      let matched = false;
      let canonizer: string | null = null;
      for (const log of receipt.logs) {
        if (getAddress(log.address) !== expectedAddress) continue;
        try {
          const decoded = decodeEventLog({
            abi: EPISODE_CANONIZED_EVENT_ABI,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName !== 'EpisodeCanonized') continue;
          const args = decoded.args as {
            episodeHash: `0x${string}`;
            tipNodeId: bigint;
            canonizer: `0x${string}`;
          };
          if (
            args.episodeHash.toLowerCase() === expectedEpisodeHash.toLowerCase() &&
            args.tipNodeId === expectedTipNodeId
          ) {
            matched = true;
            canonizer = args.canonizer.toLowerCase();
            break;
          }
        } catch {
          // Not an EpisodeCanonized log; keep scanning.
        }
      }

      if (!matched) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            'Receipt did not contain an EpisodeCanonized event matching this episode and tip node',
        });
      }

      const batch = db.batch();
      batch.update(ref, {
        isCanon: true,
        canonizedAt: now,
        canonizedBy: ctx.user.address ?? ctx.user.uid,
        canonTipNodeId: input.canonTipNodeId,
        canonTxHash: input.txHash,
        canonizer,
        updatedAt: now,
      });
      batch.set(db.collection('contentAuditLog').doc(), {
        action: 'episode_canonized',
        universeId,
        episodeId: input.episodeId,
        universeType,
        txHash: input.txHash,
        canonTipNodeId: input.canonTipNodeId,
        canonizer,
        actorUid: ctx.user.uid,
        actorAddress: ctx.user.address ?? null,
        canonAdvisory: canonAdvisory
          ? {
              score: canonAdvisory.score,
              verdict: canonAdvisory.verdict,
              contradictionCount: canonAdvisory.contradictions.length,
              bypassed: !!input.bypassCanonCheck,
            }
          : null,
        createdAt: now,
      });
      await batch.commit();

      return {
        ok: true,
        isCanon: true,
        universeType,
        txHash: input.txHash,
        canonAdvisory: canonAdvisory ?? null,
      };
    }),

  /** Delete an episode */
  delete: protectedProcedure
    .input(z.object({ episodeId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const doc = await episodesCol().doc(input.episodeId).get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });
      if (doc.data()?.creatorId !== ctx.user.uid) {
        throw new TRPCError({ code: 'FORBIDDEN' });
      }
      await episodesCol().doc(input.episodeId).delete();
      return { ok: true };
    }),

  /**
   * Backfill canon episodes from on-chain video nodes.
   *
   * Walks the input nodes in chronological order and groups consecutive
   * nodes from the same creator into a single multi-clip episode. A new
   * episode starts whenever the creator changes, the gap between two
   * adjacent nodes exceeds {@link BACKFILL_GAP_MS}, or the running group
   * already holds {@link BACKFILL_MAX_CLIPS} clips. Nodes already claimed
   * by an existing Firestore episode are skipped (and act as a group
   * boundary, since they break the contiguous run).
   *
   * For `fun` universes the new episodes are auto-canoned (off-chain
   * flag). For `monetized` universes they stay as drafts — canon requires
   * the on-chain `setCanonForEpisode` gesture.
   *
   * Admin-only: caller must be the universe creator or a Safe signer.
   */
  backfillFromNodes: protectedProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        nodes: z
          .array(
            z.object({
              nodeId: z.string().min(1),
              videoUrl: z.string().url(),
              plot: z.string().default(''),
              creator: z.string().optional(),
              createdAt: z.number().optional(),
            })
          )
          .min(1)
          .max(500),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const universeId = input.universeId.toLowerCase();

      const isAdmin = await isUniverseAdmin(universeId, ctx.user.uid);
      if (!isAdmin) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can backfill episodes',
        });
      }

      const uDoc = await db.collection('cinematicUniverses').doc(universeId).get();
      const universeType =
        (uDoc.data()?.universeType as 'fun' | 'monetized' | undefined) ?? 'monetized';

      // Index existing episodes by nodeId so we don't duplicate. Episodes
      // can hold multiple clips; we dedup on any clip that already points to
      // a given on-chain node.
      const existing = await episodesCol().where('universeId', '==', universeId).get();
      const claimed = new Set<string>();
      for (const doc of existing.docs) {
        const clips = (doc.data().clips || []) as Array<{ nodeId?: string }>;
        for (const c of clips) {
          if (c?.nodeId) claimed.add(String(c.nodeId));
        }
      }

      // Sort chronologically so chain-walk grouping is deterministic. Nodes
      // without `createdAt` sink to the end (treated as newest).
      const sorted = [...input.nodes].sort((a, b) => {
        const ta = a.createdAt ?? Number.MAX_SAFE_INTEGER;
        const tb = b.createdAt ?? Number.MAX_SAFE_INTEGER;
        if (ta !== tb) return ta - tb;
        return Number(a.nodeId) - Number(b.nodeId);
      });

      type Group = {
        creator: string | null;
        nodes: typeof sorted;
      };
      const groups: Group[] = [];
      let skippedClaimed = 0;

      for (const n of sorted) {
        if (claimed.has(String(n.nodeId))) {
          skippedClaimed++;
          continue;
        }
        const creator = (n.creator ?? '').toLowerCase() || null;
        const last = groups[groups.length - 1];
        const lastNode = last?.nodes[last.nodes.length - 1];
        const gapMs =
          last && lastNode && n.createdAt && lastNode.createdAt
            ? (n.createdAt - lastNode.createdAt) * 1000
            : 0;
        const startNew =
          !last ||
          last.creator !== creator ||
          last.nodes.length >= BACKFILL_MAX_CLIPS ||
          gapMs > BACKFILL_GAP_MS;
        if (startNew) {
          groups.push({ creator, nodes: [n] });
        } else {
          last.nodes.push(n);
        }
      }

      const now = new Date().toISOString();
      const batch = db.batch();
      let created = 0;

      for (const group of groups) {
        const head = group.nodes[0];
        const plot = (head.plot || '').trim();
        const firstLine =
          plot
            .split(/[\n.!?]/)[0]
            ?.trim()
            .slice(0, 120) || '';
        const baseTitle = firstLine || `Episode ${head.nodeId}`;
        const title =
          group.nodes.length > 1 ? `${baseTitle} (${group.nodes.length} parts)` : baseTitle;

        const episodeId = randomUUID();
        const ref = episodesCol().doc(episodeId);
        const isFun = universeType === 'fun';

        const clips = group.nodes.map((n, i) => {
          const nPlot = (n.plot || '').trim();
          const nFirst =
            nPlot
              .split(/[\n.!?]/)[0]
              ?.trim()
              .slice(0, 120) || '';
          return {
            nodeId: String(n.nodeId),
            label: nFirst || `Part ${i + 1}`,
            videoUrl: n.videoUrl,
            trimStart: 0,
            trimEnd: 0,
          };
        });

        const description =
          group.nodes
            .map((n) => (n.plot || '').trim())
            .filter(Boolean)
            .join('\n\n') || plot;

        batch.set(ref, {
          id: episodeId,
          universeId,
          title,
          description,
          clips,
          clipCount: clips.length,
          creatorId: ctx.user.uid,
          createdAt: now,
          updatedAt: now,
          exportUrl: null,
          isCanon: isFun,
          canonizedAt: isFun ? now : null,
          canonTipNodeId: null,
          canonTxHash: null,
          sourceNodeId: String(head.nodeId),
          sourceNodeIds: group.nodes.map((n) => String(n.nodeId)),
          sourceCreator: head.creator ?? null,
          sourceCreatedAt: head.createdAt ?? null,
        });
        for (const n of group.nodes) claimed.add(String(n.nodeId));
        created++;
      }

      if (created > 0) await batch.commit();

      return {
        created,
        skipped: skippedClaimed,
        universeType,
        autoCanoned: universeType === 'fun' ? created : 0,
        clipsTotal: groups.reduce((acc, g) => acc + g.nodes.length, 0),
      };
    }),

  /**
   * One-shot retro-canon for fun universes. Mirrors the auto-canon path the
   * event-listener now runs on every new `NodeCreated`, but applied to every
   * pre-existing on-chain node we missed before that handler shipped.
   *
   * Idempotent — uses the same deterministic episode ID as the event-listener
   * (`auto-{universe}-{nodeId}`), so re-running just overwrites with the same
   * payload and never double-creates. Honors existing manually-created
   * episodes too (those nodes are already "claimed" via `clips[].nodeId` and
   * are skipped).
   *
   * Platform-admin only (ADMIN_ADDRESSES). Does NOT touch monetized universes.
   */
  retroBackfillFunUniverses: adminProcedure
    .input(
      z.object({
        universeId: z.string().optional(),
        maxNodesPerUniverse: z.number().int().min(1).max(50000).default(10000),
      })
    )
    .mutation(async ({ input }) => {
      // 1. Resolve target set: a single fun universe (if specified) or all of them.
      let funUniverseIds: string[] = [];
      if (input.universeId) {
        const lc = input.universeId.toLowerCase();
        const doc = await db.collection('cinematicUniverses').doc(lc).get();
        const data = doc.data();
        if (!doc.exists || (data?.universeType as string | undefined) !== 'fun') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Universe is not a fun universe',
          });
        }
        funUniverseIds = [lc];
      } else {
        const snap = await db
          .collection('cinematicUniverses')
          .where('universeType', '==', 'fun')
          .get();
        funUniverseIds = snap.docs.map((d) => d.id);
      }

      let totalCreated = 0;
      let totalSkipped = 0;
      const perUniverse: Array<{ id: string; created: number; skipped: number }> = [];

      for (const universeId of funUniverseIds) {
        // 2. Build the "claimed" node-id set from any existing episodes for this
        // universe. Both manual `backfillFromNodes` and the event-listener
        // auto-canon land here, so this picks up either source.
        const existing = await episodesCol().where('universeId', '==', universeId).get();
        const claimed = new Set<string>();
        for (const d of existing.docs) {
          const clips = (d.data().clips || []) as Array<{ nodeId?: string }>;
          for (const c of clips) {
            if (c?.nodeId) claimed.add(String(c.nodeId));
          }
        }

        // 3. Pull on-chain nodes for this universe from the indexer mirror.
        const nodesSnap = await db
          .collection('indexer_nodes')
          .where('universeAddress', '==', universeId)
          .get();
        const nodes = nodesSnap.docs.map(
          (d) => d.data() as { nodeId: number; creator: string | null; createdAt: number }
        );
        if (nodes.length === 0) {
          perUniverse.push({ id: universeId, created: 0, skipped: 0 });
          continue;
        }

        // 4. Bulk-fetch matching content docs in chunks (Firestore getAll cap).
        const contentMap = new Map<string, { videoLink: string | null; plot: string | null }>();
        for (let i = 0; i < nodes.length; i += 300) {
          const slice = nodes.slice(i, i + 300);
          const refs = slice.map((n) =>
            db.collection('indexer_nodeContents').doc(`${universeId}:${n.nodeId}`)
          );
          const docs = await db.getAll(...refs);
          for (const d of docs) {
            if (!d.exists) continue;
            const cd = d.data() as { videoLink?: string | null; plot?: string | null };
            contentMap.set(d.id, { videoLink: cd.videoLink ?? null, plot: cd.plot ?? null });
          }
        }

        // 5. Write auto-canon episodes in batches of 400 (Firestore batch cap is 500).
        let batch = db.batch();
        let batchCount = 0;
        let created = 0;
        let skipped = 0;
        let processed = 0;

        for (const n of nodes) {
          if (processed >= input.maxNodesPerUniverse) break;
          processed++;
          const nodeId = String(n.nodeId);
          if (claimed.has(nodeId)) {
            skipped++;
            continue;
          }
          const content = contentMap.get(`${universeId}:${nodeId}`);
          if (!content?.videoLink) {
            skipped++;
            continue;
          }
          const plot = (content.plot || '').trim();
          const firstLine =
            plot
              .split(/[\n.!?]/)[0]
              ?.trim()
              .slice(0, 120) || '';
          const title = firstLine || `Episode ${nodeId}`;
          const createdAtIso = new Date(Number(n.createdAt || 0) * 1000).toISOString();
          const episodeId = `auto-${universeId}-${nodeId}`;
          const creator = (n.creator || '').toLowerCase() || null;

          batch.set(episodesCol().doc(episodeId), {
            id: episodeId,
            universeId,
            title,
            description: plot,
            clips: [
              {
                nodeId,
                label: title,
                videoUrl: content.videoLink,
                trimStart: 0,
                trimEnd: 0,
              },
            ],
            clipCount: 1,
            creatorId: creator,
            createdAt: createdAtIso,
            updatedAt: createdAtIso,
            exportUrl: null,
            isCanon: true,
            canonizedAt: createdAtIso,
            canonTipNodeId: null,
            canonTxHash: null,
            sourceNodeId: nodeId,
            sourceNodeIds: [nodeId],
            sourceCreator: creator,
            sourceCreatedAt: Number(n.createdAt || 0),
            autoCanon: true,
            autoCanonRetro: true,
          });
          batchCount++;
          created++;

          if (batchCount >= 400) {
            await batch.commit();
            batch = db.batch();
            batchCount = 0;
          }
        }
        if (batchCount > 0) await batch.commit();

        totalCreated += created;
        totalSkipped += skipped;
        perUniverse.push({ id: universeId, created, skipped });
      }

      return {
        universesProcessed: funUniverseIds.length,
        totalCreated,
        totalSkipped,
        perUniverse,
      };
    }),

  /** Kick off a background export job — concat all clips into one MP4 */
  export: protectedProcedure
    .use(requirePermission('generation.video'))
    .input(z.object({ episodeId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const doc = await episodesCol().doc(input.episodeId).get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });

      const episode = doc.data()!;
      if (episode.creatorId !== ctx.user.uid) {
        throw new TRPCError({ code: 'FORBIDDEN' });
      }

      const clips = episode.clips as EpisodeClip[];
      if (!clips?.length) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Episode has no clips' });
      }

      // Charge credits
      const credits = EXPORT_BASE_CREDITS + clips.length * EXPORT_PER_CLIP_CREDITS;
      await deductCredits(ctx.user.uid, credits);

      // Create export job
      const jobId = randomUUID();
      await exportJobsCol().doc(jobId).set({
        id: jobId,
        episodeId: input.episodeId,
        universeId: episode.universeId,
        userId: ctx.user.uid,
        status: 'queued',
        progress: 0,
        clipCount: clips.length,
        credits,
        createdAt: new Date().toISOString(),
      });

      // Fire and forget
      runExport(jobId, clips, input.episodeId, ctx.user.uid, {
        settings: episode.exportSettings,
        overlays: episode.overlays,
        soundtrack: episode.soundtrack,
        audioMix: parseStoredMix(episode.audioMix),
      }).catch((err) => {
        console.error(`[episode-export] Uncaught error in job ${jobId}:`, err);
      });

      return { jobId, credits };
    }),

  /** Poll export job status. Owner-only — UUIDs are unguessable but a leaked
   *  jobId (logs, screen-share, debug trace) would otherwise expose another
   *  user's outputUrl + error strings. */
  exportStatus: protectedProcedure
    .input(z.object({ jobId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const doc = await exportJobsCol().doc(input.jobId).get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });
      const data = doc.data()!;
      if (data.userId && data.userId !== ctx.user.uid) {
        throw new TRPCError({ code: 'NOT_FOUND' });
      }
      return {
        status: data.status as string,
        progress: data.progress as number,
        outputUrl: data.outputUrl as string | undefined,
        error: data.error as string | undefined,
        warnings: (data.warnings ?? []) as string[],
      };
    }),

  /** Batch-generate video clips from a script and auto-assemble an episode */
  generateFromScript: protectedProcedure
    .use(requirePermission('generation.video'))
    .input(scriptToEpisodeInputSchema)
    .mutation(async ({ input, ctx }) => {
      // Per-user concurrent-job cap so a single account can't park N workers
      // in long-running generation or awaiting_intervention loops. Covers both
      // states that block a worker thread.
      const MAX_CONCURRENT_JOBS_PER_USER = 3;
      const inFlight = await scriptJobsCol()
        .where('userId', '==', ctx.user.uid)
        .where('status', 'in', LIVE_SCRIPT_JOB_STATUSES)
        .limit(MAX_CONCURRENT_JOBS_PER_USER + 1)
        .get();
      if (inFlight.size >= MAX_CONCURRENT_JOBS_PER_USER) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: `You have ${inFlight.size} running jobs. Wait for one to finish or abort it before starting another.`,
        });
      }

      const genRules = await loadGenRules(input.universeId);
      await assertMayGenerate(genRules, input.universeId, ctx.user);

      const scenes = splitScript(input.script, input.clipDurationSec, input.targetDurationSec).map(
        // Per scene: sanitizing caps the length, which would cut a long script short.
        (scene) => sanitizePrompt(scene)
      );
      if (scenes.length > 200) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Maximum 200 scenes. Shorten your script or increase clip duration.',
        });
      }
      if (scenes.length === 0) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Script produced no scenes.' });
      }

      // Resolve the models this job will use, and refuse now if the caller has
      // no key for one: otherwise the job would only fail in the background.
      const modelOptions: SceneModelOptions = {
        routingMode: input.routingMode,
        selectedModelId: input.selectedModelId,
        durationSec: input.clipDurationSec,
        resolution: input.resolution,
        qualityTarget: input.qualityTarget,
        audio: input.audio,
      };
      const providersWithKey = await getByokProviderSet(ctx.user.uid);
      const modelLimits: SceneModelLimits = {
        providersWithKey,
        isAllowed: (id) => !modelRefusal(genRules, id),
      };
      const hasCast = Boolean(input.castMemberIds?.length);
      const firstModel = pickSceneModel(modelOptions, hasCast, modelLimits);
      const chainedModel =
        input.mode === 'continuity' && scenes.length > 1
          ? pickSceneModel(modelOptions, true, modelLimits)
          : firstModel;
      if (!firstModel || !chainedModel) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            input.routingMode === 'manual' && input.selectedModelId
              ? (modelRefusal(genRules, input.selectedModelId) ?? 'Selected model not found')
              : "None of this universe's approved models can generate this episode",
        });
      }
      for (const { provider } of [firstModel, chainedModel]) {
        if (needsUserKey(provider) && !providersWithKey.has(provider)) {
          const cause = new NoKeyAvailableError(provider as ProviderId);
          throw new TRPCError({ code: 'FORBIDDEN', message: cause.message, cause });
        }
      }
      const creditsPerClip = priceForDuration(firstModel, input.clipDurationSec).creditCost;

      const totalCredits = creditsPerClip * scenes.length;

      // Deduct all credits upfront — failed clips get individual refunds
      await deductCredits(ctx.user.uid, totalCredits);

      const jobId = randomUUID();
      const runId = randomUUID();
      const now = new Date().toISOString();

      await scriptJobsCol()
        .doc(jobId)
        .set({
          id: jobId,
          userId: ctx.user.uid,
          universeId: input.universeId,
          title: input.title,
          status: 'pending',
          script: input.script,
          scenes: scenes.map((prompt, i) => ({ index: i, prompt })),
          clipDurationSec: input.clipDurationSec,
          targetDurationSec: input.targetDurationSec || scenes.length * input.clipDurationSec,
          clipCount: scenes.length,
          mode: input.mode,
          maxRetries: input.maxRetries,
          routingMode: input.routingMode,
          selectedModelId: input.selectedModelId || null,
          aspectRatio: input.aspectRatio,
          resolution: input.resolution,
          castMemberIds: input.castMemberIds || [],
          stylePreset: input.stylePreset || null,
          cameraPreset: input.cameraPreset || null,
          cameraIntensity: input.cameraIntensity || null,
          useWikiContext: input.useWikiContext,
          qualityTarget: input.qualityTarget || null,
          creditsPerClip,
          totalCredits,
          creditsRefunded: 0,
          currentSceneIndex: 0,
          audio: input.audio,
          showrunner: input.showrunner ?? null,
          clipResults: initialClipResults(scenes.length),
          runId,
          heartbeatAt: Date.now(),
          createdAt: now,
          updatedAt: now,
        });

      // Fire and forget — same pattern as runExport
      runScriptToEpisode(jobId, ctx.user.uid, runId).catch((err) => {
        console.error(`[script-to-episode] Uncaught error in job ${jobId}:`, err);
      });

      return { jobId, clipCount: scenes.length, totalCredits, creditsPerClip };
    }),

  /** Poll script-to-episode job progress. Owner-only — see exportStatus. */
  scriptJobStatus: protectedProcedure
    .input(z.object({ jobId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const doc = await scriptJobsCol().doc(input.jobId).get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });
      const data = doc.data()!;
      if (data.userId && data.userId !== ctx.user.uid) {
        throw new TRPCError({ code: 'NOT_FOUND' });
      }
      return {
        status: data.status as string,
        currentSceneIndex: data.currentSceneIndex as number,
        clipCount: data.clipCount as number,
        mode: (data.mode as 'continuity' | 'independent') || 'continuity',
        maxRetries: (data.maxRetries as number) || 10,
        clipResults: listClipResults(data.clipResults, data.clipCount as number),
        episodeId: (data.episodeId as string) || undefined,
        creditsRefunded: data.creditsRefunded as number,
        error: (data.error as string) || undefined,
      };
    }),

  /**
   * Send a control signal to a running script-to-episode job.
   * - abort: stop the whole job after the current attempt
   * - skip:  give up on the current scene (breaks continuity chain) and move on
   * - retry: during backoff, try immediately; in awaiting_intervention, resume
   */
  controlJob: protectedProcedure
    .input(
      z.object({
        jobId: z.string().min(1),
        action: z.enum(['abort', 'skip', 'retry']),
      })
    )
    .mutation(async ({ input, ctx }) => {
      checkControlRate(ctx.user.uid);
      const ref = scriptJobsCol().doc(input.jobId);
      const doc = await ref.get();
      if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND' });
      if (doc.data()?.userId !== ctx.user.uid) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the job owner' });
      }
      const status = doc.data()?.status as string;
      if (status === 'completed' || status === 'failed' || status === 'aborted') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Job already ${status} — cannot signal`,
        });
      }
      await ref.update({
        controlSignal: input.action,
        controlSignalAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      return { ok: true };
    }),
});
