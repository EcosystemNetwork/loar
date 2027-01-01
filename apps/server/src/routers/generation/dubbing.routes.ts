/**
 * Episode Dubbing Router (script-first)
 *
 * Pro voice pipeline for the Voice Studio: take a written dialogue script
 * per episode/scene, cast a voice to each character, batch-generate the TTS,
 * and composite onto an existing episode video.
 *
 * Collection: dubbingJobs
 *
 * Procedures:
 *   createProject       — create a project with script lines + cast map
 *   update              — patch project metadata (title, baseVideoUrl, castMap)
 *   addLine / updateLine / removeLine — script line CRUD
 *   generateLine        — TTS one line, attach audio + alignment
 *   generateAll         — fan out TTS for all pending lines (capped concurrency)
 *   composite           — merge generated lines onto baseVideoUrl (mux or lipsync)
 *   get / list          — read back
 *
 * Pricing: per-line TTS billed via CHAR_COST (same table as voice.synthesize).
 * Composite is free (server CPU only).
 */

import { router, protectedProcedure, expensiveProcedure, requirePermission } from '../../lib/trpc';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { elevenLabsService, type ElevenLabsVoiceModel } from '../../services/elevenlabs';
import { getStorageManager } from '../../services/storage';
import { resolveProviderKey } from '../../lib/byok';
import { lipSyncService } from '../../services/lipsync';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { assertVoiceUsageAllowed } from '../../lib/likeness-access';
import { TRPCError } from '@trpc/server';
import { getPlatformConfig } from '../../services/platformConfig';
import { withReservation } from '../../services/credits';
import { assertFeatureEnabledOrForbidden } from '../../lib/feature-guards';
import {
  quoteVoiceTtsCredits,
  resolveVoiceRoute,
  synthesizeWithRoute,
} from '../../services/voice-provider';
import { auraVoiceForSpeaker } from '../../services/deepgram';

// ── Pricing ──────────────────────────────────────────────────────────

const LOAR_TO_USD = 0.01;
const CHAR_COST: Record<ElevenLabsVoiceModel, number> = {
  eleven_flash_v2_5: 0.000024,
  eleven_multilingual_v2: 0.00003,
  eleven_turbo_v2: 0.00003,
  eleven_v3: 0.00004,
};

async function getMargins() {
  const cfg = await getPlatformConfig();
  return { fiatMargin: cfg.fiatMargin, loarMargin: cfg.loarMargin };
}
function withFiat(usd: number, m: number) {
  return Math.round(usd * m * 100) / 100;
}
function toCredits(usd: number, m: number) {
  return Math.ceil(withFiat(usd, m) / LOAR_TO_USD);
}

// ── Collections ──────────────────────────────────────────────────────

const dubbingJobsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('dubbingJobs');
};

// ── Schemas ──────────────────────────────────────────────────────────

const voiceModelSchema = z.enum([
  'eleven_flash_v2_5',
  'eleven_multilingual_v2',
  'eleven_turbo_v2',
  'eleven_v3',
]);

const scriptLineSchema = z.object({
  id: z.string(),
  characterId: z.string().optional(),
  characterName: z.string().optional(),
  voiceId: z.string().min(1),
  text: z.string().min(1).max(2000),
  startSec: z.number().min(0).optional(),
  endSec: z.number().min(0).optional(),
  model: voiceModelSchema.optional(),
  stability: z.number().min(0).max(1).optional(),
  style: z.number().min(0).max(1).optional(),
  audioUrl: z.string().url().optional(),
  audioDurationSec: z.number().optional(),
  status: z.enum(['pending', 'generating', 'ready', 'failed']).default('pending'),
  error: z.string().optional(),
  /** Audio is a cheap Deepgram draft, not the cast voice. Server-written. */
  draft: z.boolean().optional(),
});

type ScriptLine = z.infer<typeof scriptLineSchema>;

const castMapSchema = z.record(z.string(), z.string()); // characterId -> voiceId

async function uploadAudio(buffer: Buffer, filename: string): Promise<string> {
  const manifest = await getStorageManager().upload(buffer, filename);
  return manifest.uploads[0]?.url ?? '';
}

// ── ffmpeg helpers ───────────────────────────────────────────────────

/**
 * Download a user-influenced URL to a local file through `safeFetch` (SSRF
 * validation + IP pinning, no redirects) with a hard size cap. ffmpeg must
 * only ever read local paths here — handing it an http(s) URL let it reach
 * internal hosts (audit R4-4).
 */
async function downloadToFile(url: string, path: string, maxBytes: number): Promise<void> {
  const { safeFetch } = await import('../../lib/url-validator');
  const { writeFile } = await import('fs/promises');
  const res = await safeFetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Media download failed (${res.status})`);
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new Error('Media file too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) throw new Error('Media file too large');
  await writeFile(path, buf);
}

const MAX_DUB_VIDEO_BYTES = 500 * 1024 * 1024;
const MAX_DUB_AUDIO_BYTES = 50 * 1024 * 1024;

/**
 * Replace the audio track of a video with a given audio URL using ffmpeg.
 * Both inputs are downloaded via `downloadToFile` first, so ffmpeg runs with
 * `-protocol_whitelist file` and never opens a network connection.
 */
async function muxAudioOntoVideo(videoUrl: string, audioUrl: string): Promise<Buffer> {
  const { execFile } = await import('child_process');
  const { promisify } = await import('util');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { readFile, unlink } = await import('fs/promises');
  const execFileAsync = promisify(execFile);

  const id = randomUUID();
  const videoPath = join(tmpdir(), `dub-${id}-in.mp4`);
  const audioPath = join(tmpdir(), `dub-${id}-in.mp3`);
  try {
    await downloadToFile(videoUrl, videoPath, MAX_DUB_VIDEO_BYTES);
    await downloadToFile(audioUrl, audioPath, MAX_DUB_AUDIO_BYTES);
  } catch (err) {
    unlink(videoPath).catch(() => {});
    unlink(audioPath).catch(() => {});
    throw err;
  }

  const outPath = join(tmpdir(), `dub-${randomUUID()}.mp4`);
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-protocol_whitelist',
      'file',
      '-i',
      videoPath,
      '-i',
      audioPath,
      '-c:v',
      'copy',
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-shortest',
      outPath,
    ],
    { timeout: 120_000 }
  );

  const out = await readFile(outPath);
  for (const f of [outPath, videoPath, audioPath]) unlink(f).catch(() => {});
  return out;
}

/**
 * Concatenate per-line audio buffers with silence between, sized to honor
 * scriptLine.startSec when provided. If startSec is omitted, lines are
 * concatenated back-to-back with a small (200ms) gap.
 *
 * Returns a single mp3 buffer.
 *
 * NOTE: This is a coarse v1 — it uses ffmpeg concat demuxer. Per-line
 * crossfading + precise timing belongs in the multi-track editor's
 * client-driven composite step (out of scope here).
 */
async function concatLinesToMp3(lines: ScriptLine[]): Promise<Buffer> {
  const { execFile } = await import('child_process');
  const { promisify } = await import('util');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { writeFile, readFile, unlink } = await import('fs/promises');
  const execFileAsync = promisify(execFile);

  const workdir = join(tmpdir(), `dub-concat-${randomUUID()}`);
  const { mkdir } = await import('fs/promises');
  await mkdir(workdir, { recursive: true });

  const inputList: string[] = [];
  let prevEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.audioUrl) continue;

    // Gap before this line (silence)
    const targetStart = line.startSec ?? prevEnd + 0.2;
    const gap = Math.max(0, targetStart - prevEnd);
    if (gap > 0.01) {
      const silencePath = join(workdir, `silence-${i}.mp3`);
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          `anullsrc=channel_layout=mono:sample_rate=44100`,
          '-t',
          gap.toFixed(3),
          '-q:a',
          '9',
          silencePath,
        ],
        { timeout: 30_000 }
      );
      inputList.push(`file '${silencePath}'`);
    }

    // Download line audio to local file
    const linePath = join(workdir, `line-${i}.mp3`);
    await downloadToFile(line.audioUrl, linePath, MAX_DUB_AUDIO_BYTES);
    if (line.draft) {
      // Aura mp3s are not 44.1 kHz, and the concat below stream-copies.
      const normalizedPath = join(workdir, `line-${i}-44k.mp3`);
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-protocol_whitelist',
          'file',
          '-i',
          linePath,
          '-ar',
          '44100',
          '-ac',
          '1',
          normalizedPath,
        ],
        { timeout: 30_000 }
      );
      unlink(linePath).catch(() => {});
      inputList.push(`file '${normalizedPath}'`);
    } else {
      inputList.push(`file '${linePath}'`);
    }

    prevEnd = targetStart + (line.audioDurationSec ?? 0);
  }

  const listPath = join(workdir, 'inputs.txt');
  await writeFile(listPath, inputList.join('\n'));
  const outPath = join(workdir, 'out.mp3');
  await execFileAsync(
    'ffmpeg',
    ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outPath],
    { timeout: 120_000 }
  );

  const out = await readFile(outPath);
  // Best-effort cleanup
  for (const f of inputList) {
    const path = f.replace(/^file '/, '').replace(/'$/, '');
    unlink(path).catch(() => {});
  }
  unlink(listPath).catch(() => {});
  unlink(outPath).catch(() => {});
  return out;
}

// ── Authorization helper ─────────────────────────────────────────────

async function loadJobOwned(jobId: string, uid: string) {
  const ref = dubbingJobsCol().doc(jobId);
  const snap = await ref.get();
  if (!snap.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Dubbing job not found' });
  const data = snap.data() as Record<string, unknown>;
  if (data.userId !== uid) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Not your dubbing job' });
  }
  return { ref, data };
}

/** ElevenLabs voice → gender, from the shared library, so drafts roughly match. */
async function libraryVoiceGender(voiceId: string): Promise<string | undefined> {
  const snap = await db
    .collection('voiceLibrary')
    .where('voiceId', '==', voiceId)
    .limit(1)
    .get()
    .catch(() => null);
  return snap?.docs[0]?.data()?.gender as string | undefined;
}

/**
 * Draft take: the line read by a stand-in Deepgram voice, to check timing and
 * writing before paying for the cast voice. The speaker always gets the same
 * stand-in. A failure leaves any existing take in place.
 */
async function generateDraftLine(
  args: GenerateLineArgs,
  ref: FirebaseFirestore.DocumentReference,
  line: ScriptLine
) {
  const route = await resolveVoiceRoute(args.userId, 'standard');
  if (route.provider !== 'deepgram') {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Draft voices need Deepgram. Add a Deepgram key in Settings.',
    });
  }
  const text = sanitizePrompt(line.text);
  const credits = quoteVoiceTtsCredits('standard', text.length);

  return withReservation(
    {
      userId: args.userId,
      modelId: route.modelId,
      provider: 'deepgram',
      estimatedCredits: credits,
      creditsPayable: true,
      byok: route.byok,
      meta: { generationId: args.jobId, lineId: args.lineId, draft: true },
    },
    async () => {
      const speaker = line.characterId || line.characterName || line.voiceId;
      const tts = await synthesizeWithRoute({
        route,
        text,
        voiceId: auraVoiceForSpeaker(speaker, await libraryVoiceGender(line.voiceId)),
      });
      const audioUrl = await uploadAudio(
        tts.audioBuffer,
        `dubbing/${args.jobId}/${line.id}-draft-${randomUUID()}.mp3`
      );
      await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        const lines = ((cur.data()?.scriptLines as ScriptLine[]) ?? []).map((l) => {
          // Text edited while this was generating: the take is already stale.
          if (l.id !== line.id || l.text !== line.text) return l;
          const { error: _error, ...rest } = l;
          return { ...rest, audioUrl, status: 'ready' as const, draft: true };
        });
        tx.update(ref, { scriptLines: lines, updatedAt: new Date() });
      });
      return { result: { audioUrl, creditsCharged: credits } };
    }
  );
}

// ── Line generation helper (shared by generateLine + generateAll) ───

interface GenerateLineArgs {
  userId: string;
  callerAddress: string | null;
  jobId: string;
  lineId: string;
  overrideModel?: ElevenLabsVoiceModel;
  overrideStability?: number;
  overrideStyle?: number;
  draft?: boolean;
}

async function generateLineInternal(args: GenerateLineArgs) {
  const { ref, data } = await loadJobOwned(args.jobId, args.userId);
  const lines = (data.scriptLines as ScriptLine[]) ?? [];
  const idx = lines.findIndex((l) => l.id === args.lineId);
  if (idx === -1) throw new TRPCError({ code: 'NOT_FOUND', message: 'Line not found' });
  const line = lines[idx];

  if (args.draft) return generateDraftLine(args, ref, line);

  // Likeness Marketplace access gate — block before any billable work if the
  // caller is dubbing with a marketplace-listed voice they don't own/license.
  const dubKey = await resolveProviderKey(args.userId, 'elevenlabs');
  await assertVoiceUsageAllowed({
    elevenLabsVoiceId: line.voiceId,
    callerUid: args.userId,
    callerAddress: args.callerAddress,
    apiKey: dubKey,
  });

  const model = args.overrideModel ?? line.model ?? 'eleven_flash_v2_5';
  const stability = args.overrideStability ?? line.stability ?? 0.5;
  const style = args.overrideStyle ?? line.style ?? 0;
  const text = sanitizePrompt(line.text);

  const { fiatMargin } = await getMargins();
  const credits = Math.max(2, toCredits(CHAR_COST[model] * text.length, fiatMargin));

  // Mark generating (best effort — concurrent writes resolved by final tx)
  await ref.update({ updatedAt: new Date() });

  try {
    return await withReservation(
      {
        userId: args.userId,
        modelId: model,
        provider: 'elevenlabs',
        estimatedCredits: credits,
        creditsPayable: true,
        byok: false,
        meta: { generationId: args.jobId, lineId: args.lineId },
      },
      async () => {
        const { resolveProviderKey } = await import('../../lib/byok');
        const apiKey = await resolveProviderKey(args.userId, 'elevenlabs');

        const tts = await elevenLabsService.textToSpeech({
          text,
          voiceId: line.voiceId,
          modelId: model,
          stability,
          similarityBoost: 0.75,
          style,
          useSpeakerBoost: true,
          apiKey,
        });

        const audioUrl = await uploadAudio(
          tts.audioBuffer,
          `dubbing/${args.jobId}/${line.id}-${randomUUID()}.mp3`
        );

        // Best-effort word-level alignment for the multi-track editor.
        let wordTimings: Array<{ word: string; start: number; end: number }> | undefined;
        try {
          const align = await elevenLabsService.forcedAlignment(tts.audioBuffer, text, { apiKey });
          wordTimings = align.words;
        } catch (alignErr) {
          console.warn('forcedAlignment failed for line', line.id, alignErr);
        }

        await db.runTransaction(async (tx) => {
          const cur = await tx.get(ref);
          const curLines = ((cur.data()?.scriptLines as ScriptLine[]) ?? []).slice();
          const j = curLines.findIndex((l) => l.id === line.id);
          if (j !== -1) {
            curLines[j] = {
              ...curLines[j],
              audioUrl,
              status: 'ready',
              error: undefined,
              draft: false,
              ...(wordTimings ? { wordTimings } : {}),
            };
          }
          tx.update(ref, { scriptLines: curLines, updatedAt: new Date() });
        });

        return { result: { audioUrl, creditsCharged: credits } };
      }
    );
  } catch (err) {
    // withReservation already cancelled the reservation (full refund).
    await db.runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      const curLines = ((cur.data()?.scriptLines as ScriptLine[]) ?? []).slice();
      const j = curLines.findIndex((l) => l.id === line.id);
      if (j !== -1) {
        curLines[j] = {
          ...curLines[j],
          status: 'failed',
          error: err instanceof Error ? err.message : 'Unknown error',
        };
      }
      tx.update(ref, { scriptLines: curLines, updatedAt: new Date() });
    });
    throw err;
  }
}

// ── Router ───────────────────────────────────────────────────────────

export const dubbingRouter = router({
  createProject: protectedProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.object({
        episodeId: z.string().optional(),
        universeId: z.string().optional(),
        title: z.string().max(120).optional(),
        baseVideoUrl: z.string().url().optional(),
        castMap: castMapSchema.optional(),
        scriptLines: z.array(scriptLineSchema.partial({ id: true, status: true })).default([]),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const jobId = randomUUID();
      const now = new Date();

      const lines: ScriptLine[] = input.scriptLines.map((l) => ({
        id: l.id || randomUUID(),
        characterId: l.characterId,
        characterName: l.characterName,
        voiceId: l.voiceId,
        text: l.text,
        startSec: l.startSec,
        endSec: l.endSec,
        model: l.model,
        stability: l.stability,
        style: l.style,
        status: 'pending',
      }));

      await dubbingJobsCol()
        .doc(jobId)
        .set({
          id: jobId,
          userId: ctx.user.uid,
          episodeId: input.episodeId ?? null,
          universeId: input.universeId ?? null,
          title: input.title ?? 'Untitled dubbing project',
          baseVideoUrl: input.baseVideoUrl ?? null,
          castMap: input.castMap ?? {},
          scriptLines: lines,
          status: 'draft',
          createdAt: now,
          updatedAt: now,
        });

      return { jobId };
    }),

  update: protectedProcedure
    .input(
      z.object({
        jobId: z.string(),
        title: z.string().max(120).optional(),
        baseVideoUrl: z.string().url().nullable().optional(),
        castMap: castMapSchema.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { ref } = await loadJobOwned(input.jobId, ctx.user.uid);
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      if (input.title !== undefined) patch.title = input.title;
      if (input.baseVideoUrl !== undefined) patch.baseVideoUrl = input.baseVideoUrl;
      if (input.castMap !== undefined) patch.castMap = input.castMap;
      await ref.update(patch);
      return { ok: true };
    }),

  addLine: protectedProcedure
    .input(
      z.object({
        jobId: z.string(),
        line: scriptLineSchema.partial({ id: true, status: true }),
        afterLineId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { ref, data } = await loadJobOwned(input.jobId, ctx.user.uid);
      const lines = (data.scriptLines as ScriptLine[]) ?? [];
      const newLine: ScriptLine = {
        id: input.line.id || randomUUID(),
        voiceId: input.line.voiceId,
        text: input.line.text,
        characterId: input.line.characterId,
        characterName: input.line.characterName,
        startSec: input.line.startSec,
        endSec: input.line.endSec,
        model: input.line.model,
        stability: input.line.stability,
        style: input.line.style,
        status: 'pending',
      };

      let next: ScriptLine[];
      if (input.afterLineId) {
        const idx = lines.findIndex((l) => l.id === input.afterLineId);
        next =
          idx === -1
            ? [...lines, newLine]
            : [...lines.slice(0, idx + 1), newLine, ...lines.slice(idx + 1)];
      } else {
        next = [...lines, newLine];
      }
      await ref.update({ scriptLines: next, updatedAt: new Date() });
      return { lineId: newLine.id };
    }),

  updateLine: protectedProcedure
    .input(
      z.object({
        jobId: z.string(),
        lineId: z.string(),
        // audioUrl / status / duration / error are server-written by
        // generateLine only — letting the client set audioUrl + status:'ready'
        // fed an arbitrary URL into composite's downloader (audit R4-4).
        patch: scriptLineSchema.partial().omit({
          id: true,
          audioUrl: true,
          audioDurationSec: true,
          status: true,
          error: true,
          draft: true,
        }),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { ref, data } = await loadJobOwned(input.jobId, ctx.user.uid);
      const lines = (data.scriptLines as ScriptLine[]) ?? [];
      const idx = lines.findIndex((l) => l.id === input.lineId);
      if (idx === -1) throw new TRPCError({ code: 'NOT_FOUND', message: 'Line not found' });
      const merged: ScriptLine = { ...lines[idx], ...input.patch };
      // Editing text invalidates the cached audio
      if (input.patch.text && input.patch.text !== lines[idx].text) {
        merged.audioUrl = undefined;
        merged.audioDurationSec = undefined;
        merged.status = 'pending';
      }
      const next = [...lines.slice(0, idx), merged, ...lines.slice(idx + 1)];
      await ref.update({ scriptLines: next, updatedAt: new Date() });
      return { ok: true };
    }),

  removeLine: protectedProcedure
    .input(z.object({ jobId: z.string(), lineId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const { ref, data } = await loadJobOwned(input.jobId, ctx.user.uid);
      const lines = (data.scriptLines as ScriptLine[]) ?? [];
      const next = lines.filter((l) => l.id !== input.lineId);
      await ref.update({ scriptLines: next, updatedAt: new Date() });
      return { ok: true };
    }),

  /**
   * Generate TTS for a single line. Idempotent on the line — re-running
   * regenerates and replaces audioUrl.
   */
  generateLine: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.object({
        jobId: z.string(),
        lineId: z.string(),
        overrideModel: voiceModelSchema.optional(),
        overrideStability: z.number().min(0).max(1).optional(),
        overrideStyle: z.number().min(0).max(1).optional(),
        /** Cheap Deepgram stand-in instead of the cast voice. */
        draft: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (input.draft) await assertFeatureEnabledOrForbidden('draftVoices');
      return generateLineInternal({
        userId: ctx.user.uid,
        callerAddress: ctx.user.address ?? null,
        jobId: input.jobId,
        lineId: input.lineId,
        overrideModel: input.overrideModel,
        overrideStability: input.overrideStability,
        overrideStyle: input.overrideStyle,
        draft: input.draft,
      });
    }),

  /**
   * Fan out generateLine for every pending/failed line. Capped concurrency
   * keeps ElevenLabs from rate-limiting us; failures don't stop other lines.
   */
  generateAll: protectedProcedure
    .input(
      z.object({
        jobId: z.string(),
        concurrency: z.number().min(1).max(8).default(4),
        draft: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (input.draft) await assertFeatureEnabledOrForbidden('draftVoices');
      const { data } = await loadJobOwned(input.jobId, ctx.user.uid);
      const lines = (data.scriptLines as ScriptLine[]) ?? [];
      // A final pass also replaces draft takes; a draft pass never replaces finals.
      const pending = lines.filter(
        (l) => l.status !== 'ready' || !l.audioUrl || (!input.draft && l.draft)
      );
      if (pending.length === 0) return { generated: 0, failed: 0 };

      let generated = 0;
      let failed = 0;
      const queue = [...pending];
      const workers = Array.from({ length: input.concurrency }, async () => {
        while (queue.length) {
          const line = queue.shift();
          if (!line) return;
          try {
            await generateLineInternal({
              userId: ctx.user.uid,
              callerAddress: ctx.user.address ?? null,
              jobId: input.jobId,
              lineId: line.id,
              draft: input.draft,
            });
            generated += 1;
          } catch (err) {
            console.warn('generateAll: line failed', line.id, err);
            failed += 1;
          }
        }
      });
      await Promise.all(workers);

      return { generated, failed };
    }),

  /**
   * Concatenate generated lines into a single audio track and (optionally)
   * mux it onto the project's baseVideoUrl. Two modes:
   *   mode='mux'     — straight ffmpeg replace-audio (fast, no lip-sync)
   *   mode='lipsync' — call FAL lip-sync service (slower, mouth-aware)
   */
  composite: protectedProcedure
    .input(
      z.object({
        jobId: z.string(),
        mode: z.enum(['mux', 'lipsync']).default('mux'),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { ref, data } = await loadJobOwned(input.jobId, ctx.user.uid);
      const lines = (data.scriptLines as ScriptLine[]) ?? [];
      const ready = lines.filter((l) => l.status === 'ready' && l.audioUrl);
      if (ready.length === 0) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'No generated lines to composite' });
      }
      const baseVideoUrl = data.baseVideoUrl as string | undefined;

      await ref.update({ status: 'compositing', updatedAt: new Date() });

      try {
        // Step 1: merge dialogue lines into one mp3 (timing-aware via startSec).
        const merged = await concatLinesToMp3(ready);
        const mergedUrl = await uploadAudio(
          merged,
          `dubbing/${input.jobId}/merged-${randomUUID()}.mp3`
        );

        let finalVideoUrl: string | undefined;
        if (baseVideoUrl) {
          if (input.mode === 'lipsync') {
            const sync = await lipSyncService.sync({
              videoUrl: baseVideoUrl,
              audioUrl: mergedUrl,
              apiKey: await resolveProviderKey(ctx.user.uid, 'fal'),
            });
            if (sync.status !== 'completed' || !sync.videoUrl) {
              throw new Error(sync.error || 'Lip-sync failed');
            }
            finalVideoUrl = sync.videoUrl;
          } else {
            const out = await muxAudioOntoVideo(baseVideoUrl, mergedUrl);
            finalVideoUrl = await uploadAudio(
              out,
              `dubbing/${input.jobId}/composite-${randomUUID()}.mp4`
            );
          }
        }

        await ref.update({
          status: 'complete',
          mergedAudioUrl: mergedUrl,
          finalVideoUrl: finalVideoUrl ?? null,
          compositeMode: input.mode,
          updatedAt: new Date(),
        });

        return { mergedAudioUrl: mergedUrl, finalVideoUrl };
      } catch (err) {
        await ref.update({
          status: 'failed',
          failureReason: err instanceof Error ? err.message : 'Unknown',
          updatedAt: new Date(),
        });
        throw err;
      }
    }),

  get: protectedProcedure.input(z.object({ jobId: z.string() })).query(async ({ input, ctx }) => {
    const { data } = await loadJobOwned(input.jobId, ctx.user.uid);
    return data;
  }),

  list: protectedProcedure
    .input(
      z
        .object({
          episodeId: z.string().optional(),
          limit: z.number().min(1).max(100).default(20),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      const params = input ?? { limit: 20 };
      const limit = params.limit ?? 20;
      // Firestore index ceiling: only the [userId, createdAt] composite exists.
      // Bound on userId + indexed orderBy(createdAt), raise the read window, then
      // filter the optional episodeId in memory and slice to the limit.
      const READ_CAP = 500;
      const snap = await dubbingJobsCol()
        .where('userId', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(READ_CAP)
        .get();
      let docs = snap.docs;
      if (params.episodeId) {
        docs = docs.filter(
          (d) => (d.data() as Record<string, unknown>).episodeId === params.episodeId
        );
      }
      docs = docs.slice(0, limit);
      return docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  delete: protectedProcedure
    .input(z.object({ jobId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const { ref } = await loadJobOwned(input.jobId, ctx.user.uid);
      await ref.delete();
      return { ok: true };
    }),
});
