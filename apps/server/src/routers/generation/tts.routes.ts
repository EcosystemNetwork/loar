/**
 * TTS Router — modern entrypoint backed by the unified `dispatchTts`.
 *
 * Existing voice routes (`voice.routes.ts`, `voiceLibrary.routes.ts`,
 * `studio.routes.ts`, `dubbing.routes.ts`, etc.) still call
 * `elevenLabsService.textToSpeech` directly. This router is the new
 * provider-agnostic surface — new code should hit `tts.synthesize` so
 * users can pick OpenAI gpt-4o-mini-tts, Deepgram Aura-2, Doubao
 * Seed-TTS, Z.AI GLM-TTS, etc., not just ElevenLabs.
 */
import { router, publicProcedure, expensiveProcedure, requirePermission } from '../../lib/trpc';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { firebaseStorageService } from '../../services/firebase-storage';
import { dispatchTts, getVisibleTtsModels, getTtsModelById } from '../../services/tts-models';
import type { WordTiming } from '../../services/tts-models/timings';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { isNpcVoiceProvider } from '../../services/npc-voice-providers';
import { getCartesiaFeatures } from '../../services/cartesia-features';
import { withReservation } from '../../services/credits';
import { TRPCError } from '@trpc/server';
import { getByokProviderSet, computeModelUsability } from '../../services/provider-keys';

export interface TtsSynthesizeOutput {
  modelId: string;
  provider: string;
  contentType: string;
  url: string | null;
  audioBase64: string | null;
  /** When each word is said, if asked for and the provider gives it. */
  timings: WordTiming[] | null;
}

async function uploadAudio(buffer: Buffer, filename: string): Promise<string> {
  const key = await firebaseStorageService.upload(buffer, filename);
  return firebaseStorageService.getPublicUrl(key);
}

const synthesizeSchema = z.object({
  /** Registry id from `tts-models/registry` (e.g. 'eleven-flash-v25', 'gpt-4o-mini-tts'). */
  modelId: z.string(),
  /** Text to synthesize (max 10k chars, sanitized for prompt-injection patterns). */
  text: z.string().min(1).max(10_000),
  /** Provider-specific voice id. Defaults to the model's first preset. */
  voiceId: z.string().optional(),
  /** Free-form style instructions (gpt-4o-mini-tts; Gemini TTS). */
  instructions: z.string().max(500).optional(),
  /** ISO 639-1 hint. */
  language: z.string().length(2).optional(),
  /** Output format. */
  format: z.enum(['mp3', 'wav', 'pcm', 'opus', 'flac']).default('mp3'),
  /** Persist the result to storage and return a URL (default true). */
  persist: z.boolean().default(true),
  /** Also return when each word is said (ElevenLabs, Cartesia). Cartesia then returns WAV. */
  timings: z.boolean().default(false),
});

export const ttsRouter = router({
  // ── Discoverable model list (public — no key required to browse) ────
  listModels: publicProcedure.query(async ({ ctx }) => {
    const byokProviders = await getByokProviderSet(ctx.user?.uid);
    const { voices: cartesiaOn } = await getCartesiaFeatures();
    const models = getVisibleTtsModels().filter((m) => m.provider !== 'cartesia' || cartesiaOn);
    return models.map((m) => ({
      id: m.id,
      provider: m.provider,
      displayName: m.displayName,
      shortDescription: m.shortDescription,
      firstAudioLatencyMs: m.firstAudioLatencyMs,
      maxChars: m.maxChars,
      supportedFormats: m.supportedFormats,
      supportedLanguages: m.supportedLanguages,
      voices: m.voices,
      /** Whether NPCs can speak with it. */
      forNpcs: isNpcVoiceProvider(m.provider),
      supportsVoiceClone: m.supportsVoiceClone,
      supportsStyleSteer: m.supportsStyleSteer,
      supportsStreaming: m.supportsStreaming,
      qualityTier: m.qualityTier,
      speedTier: m.speedTier,
      priceTier: m.priceTier,
      fiatPriceUsdPerMillionChars: m.fiatPriceUsdPerMillionChars,
      loarPriceUsdPerMillionChars: m.loarPriceUsdPerMillionChars,
      creditCostPer1kChars: m.creditCostPer1kChars,
      tags: m.tags,
      bestFor: m.bestFor,
      ...computeModelUsability(m.provider, byokProviders, m.serverPoolAvailable, true),
    }));
  }),

  // ── Get one row's full config ─────────────────────────────────────
  getModel: publicProcedure.input(z.object({ modelId: z.string() })).query(({ input }) => {
    const m = getTtsModelById(input.modelId);
    if (!m) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Unknown TTS model: ${input.modelId}` });
    }
    return m;
  }),

  // ── Synthesize ────────────────────────────────────────────────────
  synthesize: expensiveProcedure
    .use(requirePermission('generation.audio'))
    .input(synthesizeSchema)
    .mutation(async ({ input, ctx }) => {
      const text = sanitizePrompt(input.text);
      const model = getTtsModelById(input.modelId);
      if (!model) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Unknown TTS model: ${input.modelId}` });
      }
      if (!model.isEnabled) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `TTS model is disabled: ${input.modelId}`,
        });
      }

      // Reserve credits by character count (TTS providers all bill per char).
      // `creditCostPer1kChars` lives on the registry row; charged via withReservation.
      const kchars = Math.max(1, Math.ceil(text.length / 1000));
      const estimatedCredits = kchars * model.creditCostPer1kChars;

      return await withReservation(
        {
          userId: ctx.user.uid,
          modelId: model.id,
          provider: model.provider,
          estimatedCredits,
          // Synchronous: every provider call happens inside the reservation.
          creditsPayable: true,
          meta: {
            chars: text.length,
            format: input.format,
            persist: input.persist,
          },
        },
        async (): Promise<{ result: TtsSynthesizeOutput; actualCredits: number }> => {
          const result = await dispatchTts({
            modelId: input.modelId,
            text,
            voiceId: input.voiceId,
            instructions: input.instructions,
            language: input.language,
            format: input.format,
            timings: input.timings,
            userId: ctx.user.uid,
          });

          let url: string | null = null;
          let audioBase64: string | null = null;
          if (input.persist) {
            const wav = input.format === 'wav' || result.contentType === 'audio/wav';
            const ext = wav ? 'wav' : input.format === 'opus' ? 'opus' : 'mp3';
            url = await uploadAudio(
              result.audioBuffer,
              `tts/${ctx.user.uid}/${randomUUID()}.${ext}`
            );
          } else {
            audioBase64 = result.audioBuffer.toString('base64');
          }

          return {
            result: {
              modelId: result.modelId,
              provider: result.provider,
              contentType: result.contentType,
              url,
              audioBase64,
              timings: result.timings ?? null,
            },
            actualCredits: estimatedCredits,
          };
        }
      );
    }),
});
