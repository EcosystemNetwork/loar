/**
 * 9:16 Auto-Cutdown Router
 *
 * Takes existing landscape (16:9) video content and generates vertical (9:16)
 * short-form cuts using AI-powered reframing. Analyzes audio via Whisper to
 * identify highlight moments, computes center-crop parameters for the target
 * aspect ratio, and returns segment/caption metadata the frontend uses to
 * render the short.
 *
 * Firestore collection: `cutdowns`
 */
import { protectedProcedure, router, requirePermission } from '../../lib/trpc';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { trackQuests } from '../../services/quest-tracker';
import { emitActivity } from '../../services/activity';
import { TRPCError } from '@trpc/server';
import { assertSafeExternalUrl } from '../../lib/safe-fetch-url';
import { reserveClientToken } from '../../lib/jobIdempotency';
import { fireJobWebhook, validateWebhookUrl, webhookUrlSchema } from '../../lib/webhooks';
import { withReservation } from '../../services/credits';
import { resolveProviderKey } from '../../lib/byok';
import { transcriptionService } from '../../services/transcription';
import { probeVideo } from '../../services/ffmpeg/probe';

const clientTokenSchema = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, 'clientToken must match [A-Za-z0-9_-]{16,128}')
  .optional();

// ── Firestore helpers ────────────────────────────────────────────────────

const cutdownsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('cutdowns');
};

// ── Credit pricing ───────────────────────────────────────────────────────

const CUTDOWN_COST = 8; // credits per cutdown generation

// ── Aspect ratio helpers ─────────────────────────────────────────────────

/** Compute center-crop rectangle to convert 16:9 source to target ratio. */
function computeCropParams(
  sourceWidth: number,
  sourceHeight: number,
  targetRatio: '9:16' | '1:1' | '4:5'
): { x: number; y: number; width: number; height: number } {
  const ratioMap: Record<string, number> = {
    '9:16': 9 / 16,
    '1:1': 1,
    '4:5': 4 / 5,
  };
  const target = ratioMap[targetRatio];

  // Fit within source dimensions
  let cropWidth: number;
  let cropHeight: number;

  if (sourceWidth / sourceHeight > target) {
    // Source is wider than target ratio — crop width
    cropHeight = sourceHeight;
    cropWidth = Math.round(sourceHeight * target);
  } else {
    // Source is taller — crop height
    cropWidth = sourceWidth;
    cropHeight = Math.round(sourceWidth / target);
  }

  // Center the crop
  const x = Math.round((sourceWidth - cropWidth) / 2);
  const y = Math.round((sourceHeight - cropHeight) / 2);

  return { x, y, width: cropWidth, height: cropHeight };
}

/** Generate highlight segments from transcription data. */
function pickHighlightSegments(
  transcription: Array<{ start: number; end: number; text: string }>,
  maxDurationSec: number,
  mode: 'auto' | 'highlight' | 'full'
): Array<{ startSec: number; endSec: number; importance: number }> {
  if (!transcription.length) {
    // No speech — return a single segment from the start
    return [{ startSec: 0, endSec: Math.min(maxDurationSec, 60), importance: 1.0 }];
  }

  if (mode === 'full') {
    // Reframe the entire video up to maxDuration
    const totalDuration = transcription[transcription.length - 1].end;
    return [{ startSec: 0, endSec: Math.min(totalDuration, maxDurationSec), importance: 1.0 }];
  }

  if (mode === 'highlight') {
    // Take segments from the beginning up to maxDuration
    let accumulated = 0;
    const segments: Array<{ startSec: number; endSec: number; importance: number }> = [];
    for (const seg of transcription) {
      const segDuration = seg.end - seg.start;
      if (accumulated + segDuration > maxDurationSec) break;
      segments.push({ startSec: seg.start, endSec: seg.end, importance: 0.8 });
      accumulated += segDuration;
    }
    return segments.length
      ? segments
      : [{ startSec: 0, endSec: Math.min(maxDurationSec, 30), importance: 0.5 }];
  }

  // mode === 'auto': score segments by word density and pick the densest ones
  const scored = transcription.map((seg) => {
    const duration = seg.end - seg.start;
    const wordCount = seg.text.trim().split(/\s+/).length;
    const density = duration > 0 ? wordCount / duration : 0;
    return { ...seg, density, duration };
  });

  // Sort by density descending
  scored.sort((a, b) => b.density - a.density);

  // Greedily pick non-overlapping segments up to maxDuration
  const picked: Array<{ startSec: number; endSec: number; importance: number }> = [];
  let totalDuration = 0;

  for (const seg of scored) {
    if (totalDuration + seg.duration > maxDurationSec) continue;

    // Check overlap with already picked
    const overlaps = picked.some((p) => seg.start < p.endSec && seg.end > p.startSec);
    if (overlaps) continue;

    picked.push({
      startSec: seg.start,
      endSec: seg.end,
      importance: Math.min(seg.density / 3, 1.0), // normalize to 0–1
    });
    totalDuration += seg.duration;

    if (totalDuration >= maxDurationSec) break;
  }

  // Sort chronologically
  picked.sort((a, b) => a.startSec - b.startSec);

  return picked.length
    ? picked
    : [{ startSec: 0, endSec: Math.min(maxDurationSec, 30), importance: 0.5 }];
}

// ── Whisper transcription ────────────────────────────────────────────────

/**
 * Transcribe the source video's audio track via the shared FAL Whisper
 * service. Returns segment-level timestamps.
 *
 * A provider failure (missing BYOK fal key, upstream error) THROWS so the
 * reservation is refunded and the job is marked failed — returning an empty
 * transcript here would have billed the user for a fabricated "first 30s"
 * highlight. A video with no speech is the one legitimate empty case.
 */
async function transcribeVideo(
  videoUrl: string,
  apiKey: string | undefined
): Promise<Array<{ start: number; end: number; text: string }>> {
  const result = await transcriptionService.transcribe({ audioUrl: videoUrl, apiKey });
  if (result.status === 'failed') {
    // The service reports "no speech" as a failure with this prefix.
    if (result.error?.startsWith('No transcription returned')) return [];
    throw new Error(`Transcription failed: ${result.error ?? 'unknown error'}`);
  }
  if (result.segments?.length) {
    return result.segments.map(({ start, end, text }) => ({ start, end, text }));
  }
  return result.text ? [{ start: 0, end: 0, text: result.text }] : [];
}

/** Clamp segments to the real video duration, dropping any that fall outside it. */
function clampSegmentsToDuration<T extends { startSec: number; endSec: number }>(
  segments: T[],
  durationSec: number
): T[] {
  if (!(durationSec > 0)) return segments;
  const clamped = segments
    .map((s) => ({
      ...s,
      startSec: Math.min(s.startSec, durationSec),
      endSec: Math.min(s.endSec, durationSec),
    }))
    .filter((s) => s.endSec > s.startSec);
  return clamped.length ? clamped : [{ ...segments[0], startSec: 0, endSec: durationSec }];
}

// ── Router ───────────────────────────────────────────────────────────────

export const cutdownRouter = router({
  /**
   * Generate a vertical cutdown from landscape source video.
   *
   * Pipeline:
   *   1. Save cutdown record as 'queued'
   *   2. Deduct credits (8)
   *   3. Transcribe audio via Whisper for highlight detection
   *   4. Compute highlight segments based on mode
   *   5. Compute crop parameters for target aspect ratio
   *   6. Generate caption overlay data
   *   7. Save completed record and return metadata
   */
  generate: protectedProcedure
    .input(
      z.object({
        sourceVideoUrl: z.string().url(),
        sourceContentId: z.string().optional(),
        universeAddress: z.string().optional(),
        targetAspectRatio: z.enum(['9:16', '1:1', '4:5']).default('9:16'),
        mode: z.enum(['auto', 'highlight', 'full']).default('auto'),
        maxDurationSec: z.number().min(5).max(90).default(60),
        addCaptions: z.boolean().default(true),
        captionStyle: z.enum(['default', 'bold', 'minimal', 'karaoke']).default('default'),
        title: z.string().max(200).optional(),
        clientToken: clientTokenSchema,
        webhookUrl: webhookUrlSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        assertSafeExternalUrl(input.sourceVideoUrl);
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'sourceVideoUrl rejected',
        });
      }
      const cutdownId = randomUUID();
      const userId = ctx.user.uid;
      const now = new Date();

      // Idempotency check.
      if (input.clientToken) {
        const reservation = await reserveClientToken({
          ownerUid: userId,
          clientToken: input.clientToken,
          jobId: cutdownId,
          procedure: 'cutdown.generate',
        });
        if (reservation?.existing) {
          const existing = await cutdownsCol().doc(reservation.existing.jobId).get();
          const d = existing.exists ? (existing.data() as any) : {};
          return {
            cutdownId: reservation.existing.jobId,
            status: (d.status ?? 'queued') as 'queued' | 'processing' | 'completed' | 'failed',
            sourceVideoUrl: input.sourceVideoUrl,
            segments: (d.segments ?? []) as any[],
            cropParams: (d.cropParams ?? null) as any,
            captions: d.captions as any,
            totalDurationSec: (d.totalDurationSec ?? 0) as number,
            creditsCharged: (d.creditsCharged ?? CUTDOWN_COST) as number,
            idempotentReplay: true as const,
          };
        }
      }

      // Validate webhookUrl.
      let validatedWebhookUrl: string | undefined;
      if (input.webhookUrl) {
        const check = validateWebhookUrl(input.webhookUrl);
        if (!check.ok) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: check.reason });
        }
        validatedWebhookUrl = check.url;
      }

      // 1. Save initial record
      await cutdownsCol()
        .doc(cutdownId)
        .set({
          cutdownId,
          userId,
          status: 'queued',
          sourceVideoUrl: input.sourceVideoUrl,
          sourceContentId: input.sourceContentId ?? null,
          universeAddress: input.universeAddress ?? null,
          targetAspectRatio: input.targetAspectRatio,
          mode: input.mode,
          maxDurationSec: input.maxDurationSec,
          addCaptions: input.addCaptions,
          captionStyle: input.captionStyle,
          title: input.title ?? null,
          creditsCharged: CUTDOWN_COST,
          createdAt: now,
          updatedAt: now,
          ...(validatedWebhookUrl ? { webhookUrl: validatedWebhookUrl } : {}),
          ...(input.clientToken ? { clientToken: input.clientToken } : {}),
        });

      // 2. Update status to processing
      await cutdownsCol().doc(cutdownId).update({ status: 'processing', updatedAt: new Date() });

      try {
        return await withReservation(
          {
            userId,
            modelId: 'fal-cutdown',
            provider: 'fal',
            estimatedCredits: CUTDOWN_COST,
            byok: false,
            meta: {
              generationId: cutdownId,
              universeAddress: input.universeAddress ?? null,
            },
          },
          async () => {
            const falKey = await resolveProviderKey(userId, 'fal');
            // 3. Probe the source (real dimensions + duration) and transcribe audio
            const [source, transcription] = await Promise.all([
              probeVideo(input.sourceVideoUrl).catch((err) => {
                throw new Error(`Could not read source video: ${(err as Error).message}`);
              }),
              transcribeVideo(input.sourceVideoUrl, falKey),
            ]);

            // 4. Pick highlight segments, bounded by the real duration
            const segments = clampSegmentsToDuration(
              pickHighlightSegments(transcription, input.maxDurationSec, input.mode),
              source.durationSec
            );

            // 5. Compute crop parameters from the probed source dimensions
            const cropParams = computeCropParams(
              source.width,
              source.height,
              input.targetAspectRatio
            );

            // 6. Generate captions if requested
            let captions: Array<{ start: number; end: number; text: string }> | undefined;
            if (input.addCaptions && transcription.length > 0) {
              // Filter transcription to only include segments within the selected time ranges
              captions = transcription.filter((t) =>
                segments.some((s) => t.start >= s.startSec && t.end <= s.endSec)
              );
              // If strict filtering yields nothing, include all transcription within the time window
              if (captions.length === 0) {
                const minStart = segments[0]?.startSec ?? 0;
                const maxEnd = segments[segments.length - 1]?.endSec ?? input.maxDurationSec;
                captions = transcription.filter((t) => t.start >= minStart && t.end <= maxEnd);
              }
            }

            // 7. Compute total duration of selected segments
            const totalDurationSec = segments.reduce((sum, s) => sum + (s.endSec - s.startSec), 0);

            // 8. Save completed record
            const completedData = {
              status: 'completed' as const,
              segments,
              cropParams,
              captions: captions ?? null,
              captionStyle: input.captionStyle,
              totalDurationSec,
              updatedAt: new Date(),
            };
            await cutdownsCol().doc(cutdownId).update(completedData);

            // Fire-and-forget: track quests and emit activity
            trackQuests(userId, [
              { questId: 'create_cutdown' },
              { questId: 'create_short_content' },
            ]);

            emitActivity({
              eventType: 'created_content',
              actorUid: userId,
              targetType: 'cutdown',
              targetId: cutdownId,
              targetTitle: input.title || `${input.targetAspectRatio} cutdown`,
              metadata: {
                universeAddress: input.universeAddress ?? '',
              },
            }).catch(() => {}); // swallow

            fireJobWebhook({
              ownerUid: userId,
              webhookUrl: validatedWebhookUrl,
              clientToken: input.clientToken,
              event: 'job.completed',
              jobId: cutdownId,
              kind: 'video',
              payload: {
                operation: 'cutdown',
                status: 'completed',
                sourceVideoUrl: input.sourceVideoUrl,
                totalDurationSec,
                segmentCount: segments.length,
                creditsCharged: CUTDOWN_COST,
              },
            });

            return {
              result: {
                cutdownId,
                status: 'completed' as const,
                sourceVideoUrl: input.sourceVideoUrl,
                segments,
                cropParams,
                captions: captions ?? undefined,
                totalDurationSec,
                creditsCharged: CUTDOWN_COST,
                idempotentReplay: false as const,
              },
            };
          }
        );
      } catch (err) {
        // withReservation already cancelled the reservation (full refund).
        // We still need to update the Firestore record + emit the webhook.
        await cutdownsCol()
          .doc(cutdownId)
          .update({
            status: 'failed',
            error: (err as Error).message,
            updatedAt: new Date(),
          });
        fireJobWebhook({
          ownerUid: userId,
          webhookUrl: validatedWebhookUrl,
          clientToken: input.clientToken,
          event: 'job.failed',
          jobId: cutdownId,
          kind: 'video',
          payload: {
            operation: 'cutdown',
            status: 'failed',
            errorMessage: (err as Error).message,
            creditsRefunded: true,
          },
        });
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Cutdown generation failed: ${(err as Error).message}`,
        });
      }
    }),

  /**
   * List cutdown history for the authenticated user.
   */
  list: protectedProcedure
    .input(
      z.object({
        universeAddress: z.string().optional(),
        limit: z.number().min(1).max(100).default(20),
      })
    )
    .query(async ({ ctx, input }) => {
      // Firestore index ceiling: only the [userId, createdAt] composite exists.
      // Bound on userId + indexed orderBy(createdAt), raise the read window, then
      // filter the optional universeAddress in memory and slice to the limit.
      const READ_CAP = 500;
      const snap = await cutdownsCol()
        .where('userId', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(READ_CAP)
        .get();

      let docs = snap.docs;
      if (input.universeAddress) {
        docs = docs.filter(
          (doc) => (doc.data() as Record<string, unknown>).universeAddress === input.universeAddress
        );
      }
      docs = docs.slice(0, input.limit);

      return docs.map((doc) => {
        const data = doc.data();
        return {
          cutdownId: data.cutdownId,
          status: data.status,
          sourceVideoUrl: data.sourceVideoUrl,
          sourceContentId: data.sourceContentId ?? null,
          universeAddress: data.universeAddress ?? null,
          targetAspectRatio: data.targetAspectRatio,
          mode: data.mode,
          title: data.title ?? null,
          totalDurationSec: data.totalDurationSec ?? null,
          creditsCharged: data.creditsCharged,
          createdAt: data.createdAt?.toDate?.() ?? data.createdAt,
        };
      });
    }),

  /**
   * Get full cutdown details including segments and captions.
   */
  get: protectedProcedure
    .input(z.object({ cutdownId: z.string() }))
    .query(async ({ input, ctx }) => {
      const doc = await cutdownsCol().doc(input.cutdownId).get();
      if (!doc.exists || doc.data()!.userId !== ctx.user.uid) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Cutdown not found' });
      }

      const data = doc.data()!;
      return {
        cutdownId: data.cutdownId,
        status: data.status,
        sourceVideoUrl: data.sourceVideoUrl,
        sourceContentId: data.sourceContentId ?? null,
        universeAddress: data.universeAddress ?? null,
        targetAspectRatio: data.targetAspectRatio,
        mode: data.mode,
        title: data.title ?? null,
        maxDurationSec: data.maxDurationSec,
        addCaptions: data.addCaptions,
        captionStyle: data.captionStyle,
        segments: data.segments ?? [],
        cropParams: data.cropParams ?? null,
        captions: data.captions ?? null,
        totalDurationSec: data.totalDurationSec ?? null,
        creditsCharged: data.creditsCharged,
        createdAt: data.createdAt?.toDate?.() ?? data.createdAt,
        updatedAt: data.updatedAt?.toDate?.() ?? data.updatedAt,
        error: data.error ?? null,
      };
    }),

  /**
   * Manually adjust AI-selected segments for a cutdown.
   * Only the owner can update segments.
   */
  updateSegments: protectedProcedure
    .input(
      z.object({
        cutdownId: z.string(),
        segments: z
          .array(
            z.object({
              startSec: z.number().min(0),
              endSec: z.number().min(0),
            })
          )
          .min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const doc = await cutdownsCol().doc(input.cutdownId).get();
      if (!doc.exists) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Cutdown not found' });
      }

      const data = doc.data()!;
      if (data.userId !== ctx.user.uid) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'You can only edit your own cutdowns' });
      }

      if (data.status !== 'completed') {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Can only update segments on completed cutdowns',
        });
      }

      // Validate segments don't exceed maxDurationSec
      const totalDuration = input.segments.reduce((sum, s) => sum + (s.endSec - s.startSec), 0);
      if (totalDuration > (data.maxDurationSec ?? 90)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Total segment duration (${totalDuration}s) exceeds max (${data.maxDurationSec}s)`,
        });
      }

      // Add importance scores (user-selected = high importance)
      const segments = input.segments.map((s) => ({
        startSec: s.startSec,
        endSec: s.endSec,
        importance: 1.0,
      }));

      await cutdownsCol().doc(input.cutdownId).update({
        segments,
        totalDurationSec: totalDuration,
        updatedAt: new Date(),
      });

      return {
        cutdownId: input.cutdownId,
        segments,
        totalDurationSec: totalDuration,
      };
    }),
});
