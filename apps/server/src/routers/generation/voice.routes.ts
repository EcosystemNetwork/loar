/**
 * Voice Generation Router
 *
 * Studio OS voice and sound layer powered by ElevenLabs.
 * All audio outputs are uploaded to Firebase Storage and returned as URLs.
 *
 * Capabilities:
 *   voice.synthesize      — TTS with routed model selection and credit billing
 *   voice.soundEffect     — Generate a sound effect from a text description
 *   voice.designVoice     — Design a new original voice for a character
 *   voice.cloneVoice      — Instant voice clone from audio samples
 *   voice.listVoices      — Browse available ElevenLabs voices
 *   voice.estimateCost    — Pre-flight cost estimate
 *
 * Voice model pricing per character:
 *   eleven_flash_v2_5      $0.000024/char (fast, low latency)
 *   eleven_multilingual_v2 $0.000030/char (stable, 29 languages)
 *   eleven_turbo_v2        $0.000030/char (turbo quality)
 *   eleven_v3              $0.000040/char (expressive, best emotion)
 *
 * Sound effects: ~$0.08/effect
 * Voice design:  ~$0.08 flat fee
 * Instant clone: ~$0.09 flat fee
 */
import {
  router,
  protectedProcedure,
  publicProcedure,
  requirePermission,
  expensiveProcedure,
} from '../../lib/trpc';
import { PLATFORM_MARKUP, creditsAtMarkup } from '../../services/credits/pricing';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { elevenLabsService, type ElevenLabsVoiceModel } from '../../services/elevenlabs';
import { cartesiaService } from '../../services/cartesia';
import { cartesiaDeliverySchema } from '../../lib/cartesia-schemas';
import { assertCartesiaFeature } from '../../services/cartesia-features';
import { DEEPGRAM_AURA_VOICES } from '../../services/deepgram';
import {
  quoteVoiceSttCredits,
  quoteVoiceTtsCredits,
  resolveCartesiaKey,
  resolveVoiceRoute,
  synthesizeWithRoute,
  ttsCreditSavingsPer1k,
  voiceProviderAvailability,
  type VoiceTier,
} from '../../services/voice-provider';
import { transcribeWithDeepgram } from '../../services/voice-transcribe';
import { clipInput, hear, listenOptions } from '../../services/voice-listen';
import { assertFeatureEnabledOrForbidden } from '../../lib/feature-guards';
import { getStorageManager } from '../../services/storage';
import { trackQuests } from '../../services/quest-tracker';
import { validateUploadUrl, safeFetch } from '../../lib/url-validator';
import { createAttachment } from '../media/media.handlers';
import { assertVoiceUsageAllowed } from '../../lib/likeness-access';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { reserveClientToken } from '../../lib/jobIdempotency';
import { fireJobWebhook, validateWebhookUrl, webhookUrlSchema } from '../../lib/webhooks';
import { publishToGallery } from '../../lib/gallery-publish';
import { TRPCError } from '@trpc/server';
import { assessKidsPrompt } from '../../lib/kids-safety';
import { applyVoicePreset, SUPER_PRESET_IDS } from '../../lib/super-presets';
import { assertSafeExternalUrl } from '../../lib/safe-fetch-url';
import { withReservation } from '../../services/credits';

// Idempotency token regex shared across voice procedures.
const clientTokenSchema = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, 'clientToken must match [A-Za-z0-9_-]{16,128}')
  .optional();

// ── Pricing — loaded from platform config (admin-configurable) ────────

import { getPlatformConfig } from '../../services/platformConfig';

// Provider cost per character (USD)
const CHAR_COST: Record<ElevenLabsVoiceModel, number> = {
  eleven_flash_v2_5: 0.000024,
  eleven_multilingual_v2: 0.00003,
  eleven_turbo_v2: 0.00003,
  eleven_v3: 0.00004,
};

/** Providers with one flat per-character rate (USD). */
const TIER_CHAR_COST = { deepgram: 0.00003, cartesia: 0.00005 } as const;

const SOUND_EFFECT_COST_USD = 0.08;
const VOICE_DESIGN_COST_USD = 0.08;
const INSTANT_CLONE_COST_USD = 0.09;
const VOICE_MODIFY_COST_USD = 0.08;

async function getMargins() {
  const cfg = await getPlatformConfig();
  return { fiatMargin: cfg.fiatMargin, loarMargin: cfg.loarMargin };
}
function withFiat(usd: number, fiatMargin = PLATFORM_MARKUP) {
  return Math.round(usd * fiatMargin * 100) / 100;
}
function withLoar(usd: number, loarMargin = PLATFORM_MARKUP) {
  return Math.round(usd * loarMargin * 100) / 100;
}
function toCredits(usd: number, fiatMargin = PLATFORM_MARKUP) {
  // Rounds up from the exact price: rounding to cents first could drop the margin.
  return creditsAtMarkup(usd, fiatMargin);
}

// ── Collections ───────────────────────────────────────────────────────

const voiceGenerationsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('voiceGenerations');
};
// Bound reads + sort in Firestore via the userId+createdAt index; secondary filters applied in memory to avoid extra composite indexes.
const HISTORY_READ_CAP = 500;

// ── Storage upload helper ─────────────────────────────────────────────

async function uploadAudio(buffer: Buffer, contentType: string, filename: string): Promise<string> {
  const manifest = await getStorageManager().upload(buffer, filename, contentType);
  return manifest.uploads[0]?.url ?? '';
}

// ── Fetch with timeout ───────────────────────────────────────────────

const FETCH_TIMEOUT_MS = 30_000; // 30 seconds

async function fetchWithTimeout(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // safeFetch: SSRF validation + IP pinning through the TCP connect, so DNS
    // cannot rebind to an internal address between the check and the request.
    // `redirect: 'error'` still blocks a post-connect 3xx bounce.
    const res = await safeFetch(url, { signal: controller.signal, redirect: 'error' });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

// ── Auto-attach helper ───────────────────────────────────────────────

async function autoAttachAudio(opts: {
  creator: string;
  entityId: string | undefined;
  generationId: string;
  audioUrl: string;
  label: string;
  category: 'sound' | 'music' | 'video';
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
      contentHash: `gen:${opts.generationId}:audio`,
      originalFilename: `generation-${opts.generationId}.mp3`,
      mimeType: 'audio/mpeg',
      size: 0,
      url: opts.audioUrl,
      targetType: 'entity',
      targetId: opts.entityId,
      targetName,
      category: opts.category,
      label: opts.label,
      generationId: opts.generationId,
    });
  } catch (err) {
    console.error('Failed to auto-attach audio:', err);
  }
}

// ── Router ────────────────────────────────────────────────────────────

const voiceModelSchema = z.enum([
  'eleven_flash_v2_5',
  'eleven_multilingual_v2',
  'eleven_turbo_v2',
  'eleven_v3',
]);

export const voiceRouter = router({
  // ── TTS with billing ──────────────────────────────────────────────────

  // INF-6: ElevenLabs TTS — cost scales with character count ($0.00004/char).
  synthesize: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.preprocess(
        (raw) => {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
          return applyVoicePreset(raw as Record<string, unknown>);
        },
        z.object({
          text: z.string().min(1).max(5000),
          voiceId: z.string().min(1),
          preset: z.enum(SUPER_PRESET_IDS).optional(),
          safetyProfile: z.enum(['standard', 'kids']).optional(),
          /** Standard = Deepgram Aura (lower credits). Pro = ElevenLabs. Cartesia = Sonic. */
          tier: z.enum(['standard', 'pro', 'cartesia']).default('standard'),
          modelId: voiceModelSchema.default('eleven_flash_v2_5'),
          stability: z.number().min(0).max(1).optional(),
          similarityBoost: z.number().min(0).max(1).optional(),
          style: z.number().min(0).max(1).optional(),
          /** Cartesia tier only: emotion, speed and volume. */
          delivery: cartesiaDeliverySchema.optional(),
          entityId: z.string().optional(),
          universeId: z.string().optional(),
          clientToken: clientTokenSchema,
          webhookUrl: webhookUrlSchema.optional(),
        })
      )
    )
    .mutation(async ({ input, ctx }) => {
      input.text = sanitizePrompt(input.text);
      if (input.delivery) await assertCartesiaFeature('delivery');
      if (input.safetyProfile === 'kids') {
        const verdict = assessKidsPrompt(input.text);
        if (!verdict.ok) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: verdict.message });
        }
      }
      const genId = randomUUID();

      // Validate webhookUrl early — fail before any billable work.
      let validatedWebhookUrl: string | undefined;
      if (input.webhookUrl) {
        const check = validateWebhookUrl(input.webhookUrl);
        if (!check.ok) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: check.reason });
        }
        validatedWebhookUrl = check.url;
      }

      // ── Idempotency (clientToken) ───────────────────────────────────
      if (input.clientToken) {
        const reservation = await reserveClientToken({
          ownerUid: ctx.user.uid,
          clientToken: input.clientToken,
          jobId: genId,
          procedure: 'voice.synthesize',
        });
        if (reservation?.existing) {
          const existingSnap = await voiceGenerationsCol().doc(reservation.existing.jobId).get();
          const d = existingSnap.exists ? (existingSnap.data() as any) : {};
          return {
            generationId: reservation.existing.jobId,
            status: (d.status ?? 'queued') as 'queued' | 'running' | 'completed' | 'failed',
            audioUrl: (d.audioUrl ?? null) as string | null,
            modelId: (d.modelId ?? input.modelId) as string,
            characterCount: (d.characterCount ?? input.text.length) as number,
            creditsCharged: (d.creditsCharged ?? 0) as number,
            fiatPriceUsd: (d.fiatPriceUsd ?? 0) as number,
            idempotentReplay: true as const,
          };
        }
      }

      const startTime = Date.now();

      // Likeness Marketplace gate — if the caller is trying to synthesize with
      // a marketplace-listed voice they don't own, they must hold an active
      // deal. Fired BEFORE any billing so the user isn't charged on denial.
      const route = await resolveVoiceRoute(ctx.user.uid, input.tier as VoiceTier);

      if (route.provider === 'elevenlabs') {
        await assertVoiceUsageAllowed({
          elevenLabsVoiceId: input.voiceId,
          callerUid: ctx.user.uid,
          callerAddress: ctx.user.address ?? null,
          apiKey: route.apiKey,
        });
      }

      const { fiatMargin, loarMargin } = await getMargins();
      // Only ElevenLabs lets the caller pick the model.
      const billedModelId = route.provider === 'elevenlabs' ? input.modelId : route.modelId;
      const charCost =
        route.provider === 'elevenlabs' ? CHAR_COST[input.modelId] : TIER_CHAR_COST[route.provider];
      const providerCost = charCost * input.text.length;
      const fiatPrice = withFiat(providerCost, fiatMargin);
      const loarPrice = withLoar(providerCost, loarMargin);
      const credits = quoteVoiceTtsCredits(route.tier, input.text.length);

      // Save initial record
      await voiceGenerationsCol()
        .doc(genId)
        .set({
          id: genId,
          userId: ctx.user.uid,
          entityId: input.entityId || null,
          universeId: input.universeId || null,
          type: 'tts',
          provider: route.provider,
          tier: route.tier,
          modelId: billedModelId,
          voiceId: input.voiceId,
          characterCount: input.text.length,
          providerCostUsd: providerCost,
          fiatPriceUsd: fiatPrice,
          loarPriceUsd: loarPrice,
          creditsCharged: credits,
          status: 'queued',
          createdAt: new Date(),
          ...(validatedWebhookUrl ? { webhookUrl: validatedWebhookUrl } : {}),
          ...(input.clientToken ? { clientToken: input.clientToken } : {}),
        });

      try {
        return await withReservation(
          {
            userId: ctx.user.uid,
            modelId: billedModelId,
            provider: route.provider,
            estimatedCredits: credits,
            creditsPayable: true,
            byok: route.byok,
            meta: {
              generationId: genId,
              entityId: input.entityId ?? null,
              universeId: input.universeId ?? null,
            },
          },
          async () => {
            await voiceGenerationsCol().doc(genId).update({ status: 'running' });

            const result = await synthesizeWithRoute({
              route,
              userId: ctx.user.uid,
              text: input.text,
              voiceId: input.voiceId,
              elevenModelId: input.modelId,
              stability: input.stability,
              similarityBoost: input.similarityBoost,
              style: input.style,
              delivery: input.delivery,
            });

            if (!result.audioBuffer || result.audioBuffer.length === 0) {
              throw new Error('Provider returned empty audio — generation failed silently');
            }

            const filename = `voice-tts-${genId}.mp3`;
            const audioUrl = await uploadAudio(result.audioBuffer, result.contentType, filename);
            const latencyMs = Date.now() - startTime;

            trackQuests(ctx.user.uid, [{ questId: 'first_voice_generation' }]);

            await voiceGenerationsCol().doc(genId).update({
              status: 'completed',
              audioUrl,
              latencyMs,
              completedAt: new Date(),
            });

            // Auto-attach TTS audio to entity
            autoAttachAudio({
              creator: ctx.user.uid,
              entityId: input.entityId,
              generationId: genId,
              audioUrl,
              label: `TTS — ${input.text.slice(0, 60)}`,
              category: 'sound',
            });

            void publishToGallery({
              creatorUid: ctx.user.uid,
              mediaUrl: audioUrl,
              mediaType: 'audio',
              title: input.text.slice(0, 100) || 'Generated Voice',
              description: input.text,
              universeId: input.universeId || null,
              generationId: genId,
              generationModel: `${route.provider}:${billedModelId}`,
            });

            fireJobWebhook({
              ownerUid: ctx.user.uid,
              webhookUrl: validatedWebhookUrl,
              clientToken: input.clientToken,
              event: 'job.completed',
              jobId: genId,
              kind: 'voice',
              payload: {
                status: 'completed',
                audioUrl,
                modelId: billedModelId,
                characterCount: input.text.length,
                creditsCharged: credits,
              },
            });

            return {
              result: {
                generationId: genId,
                status: 'completed' as const,
                audioUrl: audioUrl as string | null,
                modelId: billedModelId as string,
                characterCount: input.text.length,
                provider: route.provider,
                tier: route.tier,
                fallback: route.fallback,
                creditsCharged: credits,
                fiatPriceUsd: fiatPrice,
                idempotentReplay: false as const,
              },
            };
          }
        );
      } catch (error) {
        await voiceGenerationsCol()
          .doc(genId)
          .update({
            status: 'failed',
            failureReason: error instanceof Error ? error.message : 'Unknown error',
            completedAt: new Date(),
          });
        fireJobWebhook({
          ownerUid: ctx.user.uid,
          webhookUrl: validatedWebhookUrl,
          clientToken: input.clientToken,
          event: 'job.failed',
          jobId: genId,
          kind: 'voice',
          payload: {
            status: 'failed',
            errorMessage: error instanceof Error ? error.message : 'Unknown error',
            creditsRefunded: true,
          },
        });
        throw error;
      }
    }),

  // ── TTS on the caller's own GPU (free) ────────────────────────────────
  // Kokoro (preset voices) or Chatterbox (copies a voice sample), run by
  // `loar gpu start` on the caller's machine. Never sent to a shared GPU.
  localVoices: protectedProcedure.query(async ({ ctx }) => {
    const { gpuStore, KOKORO_VOICES, LOCAL_MODELS } = await import('../../services/gpu-agent');
    const agents = await gpuStore().listAgents(ctx.user.uid);
    const ready = new Set(agents.filter((a) => a.online).flatMap((a) => a.workflows as string[]));
    return {
      models: LOCAL_MODELS.filter((m) => m.kind === 'voice').map((m) => ({
        id: m.id,
        label: m.label,
        ready: ready.has(m.id),
      })),
      kokoroVoices: KOKORO_VOICES,
    };
  }),

  synthesizeLocal: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z
        .object({
          text: z.string().trim().min(1).max(5000),
          modelId: z.enum(['kokoro-82m', 'chatterbox']),
          /** Kokoro preset id. */
          voice: z.string().max(40).optional(),
          speed: z.number().min(0.5).max(2).default(1),
          /** Chatterbox: how emotional, 0.25 to 2. */
          exaggeration: z.number().min(0.25).max(2).default(0.5),
          /** Chatterbox: an uploaded clip of the voice to copy. */
          referenceAudioUrl: z.string().url().optional(),
          /** Required with a reference clip. */
          voiceConsent: z.boolean().optional(),
          safetyProfile: z.enum(['standard', 'kids']).optional(),
          entityId: z.string().optional(),
          universeId: z.string().optional(),
        })
        .refine((v) => !v.referenceAudioUrl || v.voiceConsent === true, {
          message: 'Confirm you have the right to use this voice.',
          path: ['voiceConsent'],
        })
    )
    .mutation(async ({ input, ctx }) => {
      const text = sanitizePrompt(input.text);
      if (input.safetyProfile === 'kids') {
        const verdict = assessKidsPrompt(text);
        if (!verdict.ok) throw new TRPCError({ code: 'BAD_REQUEST', message: verdict.message });
      }
      const { runOwnGpuJob, GpuAgentError, KOKORO_VOICES, ownGpuRefusal } =
        await import('../../services/gpu-agent');
      const kokoro = input.modelId === 'kokoro-82m';
      const voice = kokoro ? (input.voice ?? KOKORO_VOICES[0].id) : '';
      if (kokoro && !KOKORO_VOICES.some((v) => v.id === voice)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Unknown Kokoro voice: ${voice}` });
      }
      const referenceAudioUrl = kokoro ? undefined : input.referenceAudioUrl;
      if (referenceAudioUrl) {
        try {
          await validateUploadUrl(referenceAudioUrl);
        } catch (err) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: (err as Error).message });
        }
      }
      const refusal = await ownGpuRefusal(ctx.user.uid, input.modelId);
      if (refusal) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: refusal });

      const genId = randomUUID();
      await voiceGenerationsCol()
        .doc(genId)
        .set({
          id: genId,
          userId: ctx.user.uid,
          entityId: input.entityId || null,
          universeId: input.universeId || null,
          type: 'tts',
          provider: 'own-gpu',
          modelId: input.modelId,
          voiceId: voice || (referenceAudioUrl ? 'cloned' : 'default'),
          characterCount: text.length,
          providerCostUsd: 0,
          fiatPriceUsd: 0,
          loarPriceUsd: 0,
          creditsCharged: 0,
          status: 'running',
          createdAt: new Date(),
        });

      try {
        const { url: audioUrl } = await runOwnGpuJob(
          ctx.user.uid,
          input.modelId,
          {
            text,
            voice,
            speed: input.speed,
            exaggeration: input.exaggeration,
            seed: Math.floor(Math.random() * 2 ** 31),
          },
          // About a minute of speech a minute on a mid-range card, with room for loading.
          { imageUrl: referenceAudioUrl, timeoutMs: (3 + Math.ceil(text.length / 500)) * 60_000 }
        );
        await voiceGenerationsCol()
          .doc(genId)
          .update({ status: 'completed', audioUrl, completedAt: new Date() });
        autoAttachAudio({
          creator: ctx.user.uid,
          entityId: input.entityId,
          generationId: genId,
          audioUrl,
          label: `TTS — ${text.slice(0, 60)}`,
          category: 'sound',
        });
        trackQuests(ctx.user.uid, [{ questId: 'first_voice_generation' }]);
        return {
          generationId: genId,
          status: 'completed' as const,
          audioUrl,
          modelId: input.modelId,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        await voiceGenerationsCol()
          .doc(genId)
          .update({ status: 'failed', failureReason: message, completedAt: new Date() });
        if (err instanceof GpuAgentError) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message });
        }
        throw err;
      }
    }),

  // ── Sound effects ─────────────────────────────────────────────────────

  // INF-6: ElevenLabs SFX (~$0.08 per call).
  soundEffect: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.object({
        text: z.string().min(1).max(500),
        durationSeconds: z.number().min(0.5).max(22).optional(),
        entityId: z.string().optional(),
        clientToken: clientTokenSchema,
        webhookUrl: webhookUrlSchema.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      input.text = sanitizePrompt(input.text);
      const genId = randomUUID();

      // Validate webhookUrl early.
      let validatedWebhookUrl: string | undefined;
      if (input.webhookUrl) {
        const check = validateWebhookUrl(input.webhookUrl);
        if (!check.ok) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: check.reason });
        }
        validatedWebhookUrl = check.url;
      }

      // ── Idempotency (clientToken) ───────────────────────────────────
      if (input.clientToken) {
        const reservation = await reserveClientToken({
          ownerUid: ctx.user.uid,
          clientToken: input.clientToken,
          jobId: genId,
          procedure: 'voice.soundEffect',
        });
        if (reservation?.existing) {
          const existingSnap = await voiceGenerationsCol().doc(reservation.existing.jobId).get();
          const d = existingSnap.exists ? (existingSnap.data() as any) : {};
          return {
            generationId: reservation.existing.jobId,
            status: (d.status ?? 'queued') as 'queued' | 'running' | 'completed' | 'failed',
            audioUrl: (d.audioUrl ?? null) as string | null,
            creditsCharged: (d.creditsCharged ?? 0) as number,
            fiatPriceUsd: (d.fiatPriceUsd ?? 0) as number,
            idempotentReplay: true as const,
          };
        }
      }

      const { fiatMargin, loarMargin } = await getMargins();
      const credits = toCredits(SOUND_EFFECT_COST_USD, fiatMargin);

      await voiceGenerationsCol()
        .doc(genId)
        .set({
          id: genId,
          userId: ctx.user.uid,
          entityId: input.entityId || null,
          type: 'sound_effect',
          prompt: input.text,
          providerCostUsd: SOUND_EFFECT_COST_USD,
          fiatPriceUsd: withFiat(SOUND_EFFECT_COST_USD, fiatMargin),
          loarPriceUsd: withLoar(SOUND_EFFECT_COST_USD, loarMargin),
          creditsCharged: credits,
          status: 'queued',
          createdAt: new Date(),
          ...(validatedWebhookUrl ? { webhookUrl: validatedWebhookUrl } : {}),
          ...(input.clientToken ? { clientToken: input.clientToken } : {}),
        });

      try {
        return await withReservation(
          {
            userId: ctx.user.uid,
            modelId: 'elevenlabs-sound-effect',
            provider: 'elevenlabs',
            estimatedCredits: credits,
            creditsPayable: true,
            byok: false,
            meta: { generationId: genId, entityId: input.entityId ?? null },
          },
          async () => {
            await voiceGenerationsCol().doc(genId).update({ status: 'running' });

            const { resolveProviderKey: resolveSfxKey } = await import('../../lib/byok');
            const apiKey = await resolveSfxKey(ctx.user.uid, 'elevenlabs');
            const result = await elevenLabsService.soundEffect({
              text: input.text,
              durationSeconds: input.durationSeconds,
              apiKey,
            });

            if (!result.audioBuffer || result.audioBuffer.length === 0) {
              throw new Error(
                'Provider returned empty audio — sound effect generation failed silently'
              );
            }

            const filename = `voice-sfx-${genId}.mp3`;
            const audioUrl = await uploadAudio(result.audioBuffer, result.contentType, filename);

            await voiceGenerationsCol().doc(genId).update({
              status: 'completed',
              audioUrl,
              completedAt: new Date(),
            });

            // Auto-attach sound effect to entity
            autoAttachAudio({
              creator: ctx.user.uid,
              entityId: input.entityId,
              generationId: genId,
              audioUrl,
              label: `SFX — ${input.text.slice(0, 60)}`,
              category: 'sound',
            });

            void publishToGallery({
              creatorUid: ctx.user.uid,
              mediaUrl: audioUrl,
              mediaType: 'audio',
              title: input.text.slice(0, 100) || 'Generated SFX',
              description: input.text,
              generationId: genId,
              generationModel: 'elevenlabs:sound_effect',
              tags: ['sfx'],
            });

            fireJobWebhook({
              ownerUid: ctx.user.uid,
              webhookUrl: validatedWebhookUrl,
              clientToken: input.clientToken,
              event: 'job.completed',
              jobId: genId,
              kind: 'voice',
              payload: {
                status: 'completed',
                audioUrl,
                creditsCharged: credits,
              },
            });

            return {
              result: {
                generationId: genId,
                status: 'completed' as const,
                audioUrl: audioUrl as string | null,
                creditsCharged: credits,
                fiatPriceUsd: withFiat(SOUND_EFFECT_COST_USD, fiatMargin),
                idempotentReplay: false as const,
              },
            };
          }
        );
      } catch (error) {
        await voiceGenerationsCol()
          .doc(genId)
          .update({
            status: 'failed',
            failureReason: error instanceof Error ? error.message : 'Unknown error',
            completedAt: new Date(),
          });
        fireJobWebhook({
          ownerUid: ctx.user.uid,
          webhookUrl: validatedWebhookUrl,
          clientToken: input.clientToken,
          event: 'job.failed',
          jobId: genId,
          kind: 'voice',
          payload: {
            status: 'failed',
            errorMessage: error instanceof Error ? error.message : 'Unknown error',
            creditsRefunded: true,
          },
        });
        throw error;
      }
    }),

  // ── Voice design ──────────────────────────────────────────────────────

  // INF-6: ElevenLabs voice design (~$0.08 per call).
  designVoice: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.object({
        name: z.string().min(1).max(100),
        description: z.string().min(1).max(500),
        previewText: z.string().min(10).max(300),
        gender: z.enum(['male', 'female', 'neutral']).optional(),
        age: z.enum(['young', 'middle_aged', 'old']).optional(),
        accent: z.string().optional(),
        accentStrength: z.number().min(0.3).max(2.0).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { fiatMargin, loarMargin } = await getMargins();
      const genId = randomUUID();
      const credits = toCredits(VOICE_DESIGN_COST_USD, fiatMargin);

      await voiceGenerationsCol()
        .doc(genId)
        .set({
          id: genId,
          userId: ctx.user.uid,
          type: 'voice_design',
          name: input.name,
          providerCostUsd: VOICE_DESIGN_COST_USD,
          fiatPriceUsd: withFiat(VOICE_DESIGN_COST_USD, fiatMargin),
          loarPriceUsd: withLoar(VOICE_DESIGN_COST_USD, loarMargin),
          creditsCharged: credits,
          status: 'queued',
          createdAt: new Date(),
        });

      try {
        return await withReservation(
          {
            userId: ctx.user.uid,
            modelId: 'elevenlabs-voice-design',
            provider: 'elevenlabs',
            estimatedCredits: credits,
            creditsPayable: true,
            byok: false,
            meta: { generationId: genId },
          },
          async () => {
            await voiceGenerationsCol().doc(genId).update({ status: 'running' });

            const { resolveProviderKey: resolveDesignKey } = await import('../../lib/byok');
            const apiKey = await resolveDesignKey(ctx.user.uid, 'elevenlabs');
            const result = await elevenLabsService.designVoice({
              name: input.name,
              description: input.description,
              text: input.previewText,
              gender: input.gender,
              age: input.age,
              accent: input.accent,
              accentStrength: input.accentStrength,
              apiKey,
            });

            if (!result.audioBuffer || result.audioBuffer.length === 0 || !result.voiceId) {
              throw new Error('Provider returned empty response — voice design failed silently');
            }

            const { recordSharedVoice, isPlatformProviderKey } =
              await import('../../lib/shared-voice-access');
            if (!apiKey || isPlatformProviderKey(apiKey, 'ELEVENLABS_API_KEY')) {
              await recordSharedVoice({
                voiceId: result.voiceId,
                ownerUid: ctx.user.uid,
                provider: 'elevenlabs',
                source: 'design',
              });
            }

            const filename = `voice-design-preview-${genId}.mp3`;
            const audioUrl = await uploadAudio(result.audioBuffer, result.contentType, filename);

            await voiceGenerationsCol().doc(genId).update({
              status: 'completed',
              voiceId: result.voiceId,
              audioUrl,
              completedAt: new Date(),
            });

            return {
              result: {
                generationId: genId,
                status: 'completed' as const,
                voiceId: result.voiceId,
                audioUrl,
                name: input.name,
                creditsCharged: credits,
                fiatPriceUsd: withFiat(VOICE_DESIGN_COST_USD, fiatMargin),
              },
            };
          }
        );
      } catch (error) {
        await voiceGenerationsCol()
          .doc(genId)
          .update({
            status: 'failed',
            failureReason: error instanceof Error ? error.message : 'Unknown error',
            completedAt: new Date(),
          });
        throw error;
      }
    }),

  // ── Instant voice clone ───────────────────────────────────────────────

  // INF-6: ElevenLabs voice cloning — uploads samples + trains.
  cloneVoice: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.object({
        name: z.string().min(1).max(100),
        description: z.string().optional(),
        audioUrls: z.array(z.string().url()).min(1).max(25),
        // Voice Studio: when true, the cloned voice is registered into
        // `userVoices/{uid}/voices` so it shows up in My Voices. Default true
        // — existing callers (pre-Voice-Studio) get the better behavior for free.
        saveToMyVoices: z.boolean().default(true),
        // Optional: render a short TTS preview using the new clone and
        // attach the URL to the user-voices entry.
        previewText: z.string().max(280).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { fiatMargin, loarMargin } = await getMargins();
      const genId = randomUUID();
      const credits = toCredits(INSTANT_CLONE_COST_USD, fiatMargin);

      await voiceGenerationsCol()
        .doc(genId)
        .set({
          id: genId,
          userId: ctx.user.uid,
          type: 'instant_clone',
          name: input.name,
          providerCostUsd: INSTANT_CLONE_COST_USD,
          fiatPriceUsd: withFiat(INSTANT_CLONE_COST_USD, fiatMargin),
          loarPriceUsd: withLoar(INSTANT_CLONE_COST_USD, loarMargin),
          creditsCharged: credits,
          status: 'queued',
          createdAt: new Date(),
        });

      try {
        return await withReservation(
          {
            userId: ctx.user.uid,
            modelId: 'elevenlabs-instant-clone',
            provider: 'elevenlabs',
            estimatedCredits: credits,
            creditsPayable: true,
            byok: false,
            meta: { generationId: genId },
          },
          async () => {
            await voiceGenerationsCol().doc(genId).update({ status: 'running' });

            // Fetch audio buffers from URLs (validate SSRF + enforce 30s timeout per URL)
            const audioBuffers = await Promise.all(
              input.audioUrls.map(async (url) => {
                await validateUploadUrl(url);
                const res = await fetchWithTimeout(url);
                if (!res.ok) throw new Error(`Failed to fetch audio from ${url}`);
                return Buffer.from(await res.arrayBuffer());
              })
            );

            const { resolveProviderKey: resolveCloneKey } = await import('../../lib/byok');
            const apiKey = await resolveCloneKey(ctx.user.uid, 'elevenlabs');
            const result = await elevenLabsService.instantCloneVoice({
              name: input.name,
              description: input.description,
              audioBuffers,
              apiKey,
            });

            if (!result.voiceId) {
              throw new Error('Provider returned empty response — voice clone failed silently');
            }

            const { recordSharedVoice, isPlatformProviderKey } =
              await import('../../lib/shared-voice-access');
            if (!apiKey || isPlatformProviderKey(apiKey, 'ELEVENLABS_API_KEY')) {
              await recordSharedVoice({
                voiceId: result.voiceId,
                ownerUid: ctx.user.uid,
                provider: 'elevenlabs',
                source: 'clone',
              });
            }

            await voiceGenerationsCol().doc(genId).update({
              status: 'completed',
              voiceId: result.voiceId,
              completedAt: new Date(),
            });

            // ── Voice Studio: register clone in userVoices + render preview ─────
            // Best-effort — failures here MUST NOT fail the clone (credits are
            // already charged and the ElevenLabs voice already exists).
            let myVoiceId: string | undefined;
            let previewUrl: string | undefined;
            if (input.saveToMyVoices) {
              try {
                if (input.previewText) {
                  const tts = await elevenLabsService.textToSpeech({
                    text: input.previewText,
                    voiceId: result.voiceId,
                    modelId: 'eleven_flash_v2_5',
                  });
                  previewUrl = await uploadAudio(
                    tts.audioBuffer,
                    tts.contentType,
                    `voice-previews/${ctx.user.uid}/${genId}.mp3`
                  );
                }
                myVoiceId = randomUUID();
                await db
                  .collection('userVoices')
                  .doc(ctx.user.uid)
                  .collection('voices')
                  .doc(myVoiceId)
                  .set({
                    id: myVoiceId,
                    userId: ctx.user.uid,
                    source: 'clone',
                    rightsClass: 'owned',
                    voiceId: result.voiceId,
                    name: input.name,
                    description: input.description ?? null,
                    tags: [],
                    previewUrl: previewUrl ?? null,
                    sourceSampleUrls: input.audioUrls,
                    cloneGenerationId: genId,
                    createdAt: new Date(),
                  });
              } catch (regErr) {
                console.error('cloneVoice: userVoices registration failed:', regErr);
              }
            }

            return {
              result: {
                generationId: genId,
                status: 'completed' as const,
                voiceId: result.voiceId,
                name: result.name,
                creditsCharged: credits,
                myVoiceId,
                previewUrl,
              },
            };
          }
        );
      } catch (error) {
        await voiceGenerationsCol()
          .doc(genId)
          .update({
            status: 'failed',
            failureReason: error instanceof Error ? error.message : 'Unknown error',
            completedAt: new Date(),
          });
        throw error;
      }
    }),

  // ── Voice modify (swap + effect) ──────────────────────────────────────

  // INF-6: ElevenLabs voice modification (~$0.08 per call).
  modify: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.object({
        audioUrl: z.string().url(),
        targetVoiceId: z
          .string()
          .min(10)
          .max(64)
          .regex(/^[A-Za-z0-9_-]+$/, 'voiceId must be alphanumeric'),
        modelId: z
          .enum(['eleven_multilingual_sts_v2', 'eleven_english_sts_v2'])
          .default('eleven_multilingual_sts_v2'),
        stability: z.number().min(0).max(1).optional(),
        similarityBoost: z.number().min(0).max(1).optional(),
        style: z.number().min(0).max(1).optional(),
        removeBackgroundNoise: z.boolean().optional(),
        presetId: z.string().optional(), // for analytics: which Effects preset was picked
        entityId: z.string().optional(),
        universeId: z.string().optional(),
        parentGenerationId: z.string().optional(),
        clientToken: clientTokenSchema,
        webhookUrl: webhookUrlSchema.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        assertSafeExternalUrl(input.audioUrl);
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'audioUrl rejected',
        });
      }
      // C1 + C2 + H8: source-asset IDOR, voice allowlist, and (below) content-type check
      const { assertEditSourceAuthorized } = await import('../../lib/edit-source-authz');
      const { assertVoiceIdAllowed } = await import('../../lib/voice-authz');
      await assertEditSourceAuthorized({
        uid: ctx.user.uid,
        mediaUrl: input.audioUrl,
        sourceGenerationId: input.parentGenerationId,
      });
      await assertVoiceIdAllowed(ctx.user.uid, input.targetVoiceId);
      const { resolveProviderKey: resolveModifyKey } = await import('../../lib/byok');
      const modifyKey = await resolveModifyKey(ctx.user.uid, 'elevenlabs');
      const { assertSharedVoiceUsable } = await import('../../lib/shared-voice-access');
      await assertSharedVoiceUsable({
        voiceId: input.targetVoiceId,
        callerUid: ctx.user.uid,
        apiKey: modifyKey,
        provider: 'elevenlabs',
      });
      const genId = randomUUID();

      let validatedWebhookUrl: string | undefined;
      if (input.webhookUrl) {
        const check = validateWebhookUrl(input.webhookUrl);
        if (!check.ok) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: check.reason });
        }
        validatedWebhookUrl = check.url;
      }

      if (input.clientToken) {
        const reservation = await reserveClientToken({
          ownerUid: ctx.user.uid,
          clientToken: input.clientToken,
          jobId: genId,
          procedure: 'voice.modify',
        });
        if (reservation?.existing) {
          const existingSnap = await voiceGenerationsCol().doc(reservation.existing.jobId).get();
          const d = existingSnap.exists ? (existingSnap.data() as any) : {};
          return {
            generationId: reservation.existing.jobId,
            status: (d.status ?? 'queued') as 'queued' | 'running' | 'completed' | 'failed',
            audioUrl: (d.audioUrl ?? null) as string | null,
            creditsCharged: (d.creditsCharged ?? 0) as number,
            fiatPriceUsd: (d.fiatPriceUsd ?? 0) as number,
            idempotentReplay: true as const,
          };
        }
      }

      const startTime = Date.now();
      const { fiatMargin, loarMargin } = await getMargins();
      const credits = toCredits(VOICE_MODIFY_COST_USD, fiatMargin);

      await voiceGenerationsCol()
        .doc(genId)
        .set({
          id: genId,
          userId: ctx.user.uid,
          entityId: input.entityId || null,
          universeId: input.universeId || null,
          type: 'voice_modify',
          modelId: input.modelId,
          voiceId: input.targetVoiceId,
          sourceAudioUrl: input.audioUrl,
          parentGenerationId: input.parentGenerationId || null,
          presetId: input.presetId || null,
          providerCostUsd: VOICE_MODIFY_COST_USD,
          fiatPriceUsd: withFiat(VOICE_MODIFY_COST_USD, fiatMargin),
          loarPriceUsd: withLoar(VOICE_MODIFY_COST_USD, loarMargin),
          creditsCharged: credits,
          status: 'queued',
          createdAt: new Date(),
          ...(validatedWebhookUrl ? { webhookUrl: validatedWebhookUrl } : {}),
          ...(input.clientToken ? { clientToken: input.clientToken } : {}),
        });

      try {
        return await withReservation(
          {
            userId: ctx.user.uid,
            modelId: input.modelId,
            provider: 'elevenlabs',
            estimatedCredits: credits,
            creditsPayable: true,
            byok: false,
            meta: {
              generationId: genId,
              entityId: input.entityId ?? null,
              universeId: input.universeId ?? null,
            },
          },
          async () => {
            await voiceGenerationsCol().doc(genId).update({ status: 'running' });

            // Fetch source audio (SSRF-validated + timed out)
            await validateUploadUrl(input.audioUrl);
            const sourceRes = await fetchWithTimeout(input.audioUrl);
            if (!sourceRes.ok) {
              throw new Error('Failed to fetch source audio');
            }
            // H8: verify the fetched resource is actually audio before we forward
            // it to the voice-changer. Rejecting here prevents us paying for a
            // provider call that'll 4xx on obviously-wrong payloads (JSON, HTML,
            // binary garbage) and avoids arbitrary-MIME smuggling.
            const sourceContentType =
              sourceRes.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
            if (!sourceContentType || !sourceContentType.startsWith('audio/')) {
              throw new Error('Source URL did not return an audio content-type');
            }
            const sourceBuffer = Buffer.from(await sourceRes.arrayBuffer());
            if (sourceBuffer.length === 0) {
              throw new Error('Source audio is empty');
            }
            // Cap the pulled payload at 50 MB — longer clips have never been a
            // legitimate input to voice-modify and bloat ElevenLabs cost.
            if (sourceBuffer.length > 50 * 1024 * 1024) {
              throw new Error('Source audio exceeds 50MB');
            }

            const { resolveProviderKey: resolveChangerKey } = await import('../../lib/byok');
            const apiKey = await resolveChangerKey(ctx.user.uid, 'elevenlabs');
            const result = await elevenLabsService.voiceChanger({
              audioBuffer: sourceBuffer,
              voiceId: input.targetVoiceId,
              modelId: input.modelId,
              stability: input.stability,
              similarityBoost: input.similarityBoost,
              style: input.style,
              removeBackgroundNoise: input.removeBackgroundNoise,
              apiKey,
            });

            if (!result.audioBuffer || result.audioBuffer.length === 0) {
              throw new Error('Provider returned empty audio — voice modify failed silently');
            }

            const filename = `voice-modify-${genId}.mp3`;
            const audioUrl = await uploadAudio(result.audioBuffer, result.contentType, filename);
            const latencyMs = Date.now() - startTime;

            await voiceGenerationsCol().doc(genId).update({
              status: 'completed',
              audioUrl,
              latencyMs,
              completedAt: new Date(),
            });

            autoAttachAudio({
              creator: ctx.user.uid,
              entityId: input.entityId,
              generationId: genId,
              audioUrl,
              label: `Voice modify — ${input.presetId || input.targetVoiceId.slice(0, 8)}`,
              category: 'sound',
            });

            void publishToGallery({
              creatorUid: ctx.user.uid,
              mediaUrl: audioUrl,
              mediaType: 'audio',
              title: input.presetId ? `Voice: ${input.presetId}` : `Voice modify`,
              description: input.presetId || '',
              universeId: input.universeId || null,
              generationId: genId,
              generationModel: `elevenlabs:${input.modelId}`,
              tags: ['voice-modify', ...(input.presetId ? [input.presetId] : [])],
            });

            fireJobWebhook({
              ownerUid: ctx.user.uid,
              webhookUrl: validatedWebhookUrl,
              clientToken: input.clientToken,
              event: 'job.completed',
              jobId: genId,
              kind: 'voice',
              payload: {
                status: 'completed',
                audioUrl,
                modelId: input.modelId,
                creditsCharged: credits,
              },
            });

            return {
              result: {
                generationId: genId,
                status: 'completed' as const,
                audioUrl: audioUrl as string | null,
                modelId: input.modelId as string,
                creditsCharged: credits,
                fiatPriceUsd: withFiat(VOICE_MODIFY_COST_USD, fiatMargin),
                idempotentReplay: false as const,
              },
            };
          }
        );
      } catch (error) {
        await voiceGenerationsCol()
          .doc(genId)
          .update({
            status: 'failed',
            failureReason: error instanceof Error ? error.message : 'Unknown error',
            completedAt: new Date(),
          });
        fireJobWebhook({
          ownerUid: ctx.user.uid,
          webhookUrl: validatedWebhookUrl,
          clientToken: input.clientToken,
          event: 'job.failed',
          jobId: genId,
          kind: 'voice',
          payload: {
            status: 'failed',
            errorMessage: error instanceof Error ? error.message : 'Unknown error',
            creditsRefunded: true,
          },
        });
        throw error;
      }
    }),

  // ── Browse voices ─────────────────────────────────────────────────────

  capabilities: publicProcedure.query(async ({ ctx }) => {
    const availability = await voiceProviderAvailability(ctx.user?.uid);
    return {
      ...availability,
      savings: ttsCreditSavingsPer1k(),
      standardVoices: DEEPGRAM_AURA_VOICES,
    };
  }),

  listVoices: publicProcedure
    .input(z.object({ tier: z.enum(['standard', 'pro', 'cartesia']).optional() }).optional())
    .query(async ({ input, ctx }) => {
      const availability = await voiceProviderAvailability(ctx.user?.uid);
      const tier = input?.tier ?? availability.defaultTier ?? 'standard';
      if (tier === 'standard' && availability.deepgram) {
        return DEEPGRAM_AURA_VOICES.map((v) => ({
          voice_id: v.id,
          id: v.id,
          name: v.name,
          gender: v.gender,
          language: v.language,
        }));
      }
      if (tier === 'cartesia') {
        const key =
          ctx.user && availability.cartesia ? await resolveCartesiaKey(ctx.user.uid) : null;
        if (!key) return [];
        try {
          const voices = await cartesiaService.listVoices(key.apiKey);
          return (
            voices
              // On LOAR's key, "owned" voices are LOAR's private ones.
              .filter((v) => key.byok || !v.isOwner)
              .map((v) => ({ voice_id: v.id, ...v }))
          );
        } catch (err) {
          console.warn('[voice.listVoices] Cartesia catalog unavailable:', err);
          return [];
        }
      }
      if (!elevenLabsService.isConfigured() && !availability.elevenlabs) return [];
      // Catalog browse is best-effort: a bad/expired platform key must not 500
      // the create page — the picker just shows no voices until it's fixed.
      try {
        const voices = await elevenLabsService.listVoices();
        const { filterSharedElevenLabsCatalog } = await import('../../lib/shared-voice-access');
        return await filterSharedElevenLabsCatalog(voices, ctx.user?.uid);
      } catch (err) {
        console.warn('[voice.listVoices] ElevenLabs catalog unavailable:', err);
        return [];
      }
    }),

  transcribe: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z
        .object({
          audioUrl: z.string().url().optional(),
          audioBase64: z.string().min(1).max(35_000_000).optional(),
          mimeType: z.string().max(80).optional(),
          language: z.string().max(10).optional(),
          model: z.enum(['nova-3', 'nova-2']).optional(),
          diarize: z.boolean().optional(),
          purpose: z.enum(['captions', 'prompt']).default('captions'),
        })
        .refine((v) => !!v.audioUrl || !!v.audioBase64, {
          message: 'Provide audioUrl or audioBase64',
        })
    )
    .mutation(async ({ input, ctx }) => {
      if (input.purpose === 'prompt') await assertFeatureEnabledOrForbidden('voiceDictation');
      const { measureTranscriptionMinutes } = await import('../../services/voice-transcribe');
      const minutes = await measureTranscriptionMinutes(input);
      const previewCredits = quoteVoiceSttCredits(minutes, false);
      return withReservation(
        {
          userId: ctx.user.uid,
          modelId: input.model === 'nova-2' ? 'nova-2-deepgram' : 'nova-3-deepgram',
          provider: 'deepgram',
          estimatedCredits: previewCredits,
          creditsPayable: true,
          byok: false,
          meta: { purpose: input.purpose },
        },
        async () => {
          const result = await transcribeWithDeepgram({
            userId: ctx.user.uid,
            audioUrl: input.audioUrl,
            audioBase64: input.audioBase64,
            mimeType: input.mimeType,
            language: input.language,
            model: input.model,
            diarize: input.diarize,
          });
          return {
            result: {
              text: result.text,
              words: result.words,
              utterances: result.utterances,
              segments: result.segments,
              language: result.language ?? null,
              durationSec: result.durationSec,
              vtt: result.vtt,
              srt: result.srt,
              model: result.model,
              credits: result.credits,
            },
            actualCredits: result.credits,
          };
        }
      );
    }),

  // ── Listen: one short microphone clip to text, with any speech provider ──

  listenOptions: protectedProcedure.query(({ ctx }) => listenOptions(ctx.user.uid)),

  hear: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(z.object(clipInput))
    .mutation(({ input, ctx }) =>
      hear({
        userId: ctx.user.uid,
        audio: Buffer.from(input.audioBase64, 'base64'),
        mimeType: input.mimeType,
        modelId: input.modelId,
      })
    ),

  // ── Cost estimate ─────────────────────────────────────────────────────

  estimateCost: publicProcedure
    .input(
      z.object({
        type: z.enum([
          'tts',
          'sound_effect',
          'voice_design',
          'instant_clone',
          'voice_modify',
          'transcribe',
        ]),
        characterCount: z.number().min(1).optional(), // for TTS
        modelId: voiceModelSchema.optional(),
        tier: z.enum(['standard', 'pro', 'cartesia']).optional(),
        minutes: z.number().positive().max(240).optional(),
      })
    )
    .query(async ({ input }) => {
      const { fiatMargin, loarMargin } = await getMargins();
      let providerCost: number;

      switch (input.type) {
        case 'tts': {
          const chars = input.characterCount || 100;
          if ((input.tier ?? 'standard') === 'standard') {
            providerCost = TIER_CHAR_COST.deepgram * chars;
            const credits = quoteVoiceTtsCredits('standard', chars);
            return {
              providerCostUsd: providerCost,
              fiatPriceUsd: withFiat(providerCost, fiatMargin),
              loarPriceUsd: withLoar(providerCost, loarMargin),
              credits,
              tier: 'standard' as const,
              savings: ttsCreditSavingsPer1k(),
            };
          }
          if (input.tier === 'cartesia') {
            providerCost = TIER_CHAR_COST.cartesia * chars;
            return {
              providerCostUsd: providerCost,
              fiatPriceUsd: withFiat(providerCost, fiatMargin),
              loarPriceUsd: withLoar(providerCost, loarMargin),
              credits: quoteVoiceTtsCredits('cartesia', chars),
              tier: 'cartesia' as const,
            };
          }
          const model = input.modelId || 'eleven_flash_v2_5';
          providerCost = CHAR_COST[model as ElevenLabsVoiceModel] * chars;
          break;
        }
        case 'transcribe': {
          const minutes = input.minutes ?? 1;
          const credits = quoteVoiceSttCredits(minutes, false);
          providerCost = 0.0043 * minutes;
          return {
            providerCostUsd: providerCost,
            fiatPriceUsd: withFiat(providerCost, fiatMargin),
            loarPriceUsd: withLoar(providerCost, loarMargin),
            credits,
            tier: 'standard' as const,
          };
        }
        case 'sound_effect':
          providerCost = SOUND_EFFECT_COST_USD;
          break;
        case 'voice_design':
          providerCost = VOICE_DESIGN_COST_USD;
          break;
        case 'instant_clone':
          providerCost = INSTANT_CLONE_COST_USD;
          break;
        case 'voice_modify':
          providerCost = VOICE_MODIFY_COST_USD;
          break;
      }

      return {
        providerCostUsd: providerCost,
        fiatPriceUsd: withFiat(providerCost, fiatMargin),
        loarPriceUsd: withLoar(providerCost, loarMargin),
        credits: toCredits(providerCost, fiatMargin),
      };
    }),

  // ── History ───────────────────────────────────────────────────────────

  history: protectedProcedure
    .input(
      z.object({ limit: z.number().min(1).max(100).default(20), entityId: z.string().optional() })
    )
    .query(async ({ input, ctx }) => {
      const snapshot = await voiceGenerationsCol()
        .where('userId', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(HISTORY_READ_CAP)
        .get();

      let rows = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Record<string, any>);

      if (input.entityId) {
        rows = rows.filter((d) => d.entityId === input.entityId);
      }

      return rows.slice(0, input.limit);
    }),
});
