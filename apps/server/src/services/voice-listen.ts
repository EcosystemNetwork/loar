/**
 * Turns one short microphone clip into text with whichever speech provider the
 * user picked. Runs on their own key, or on LOAR's inside a credit-paid job.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { resolveProviderKey } from '../lib/byok';
import { getBackend } from './captions-backend';
import { getCartesiaFeatures } from './cartesia-features';
import { recordProviderCost, type CostProvider } from './cost-tracker';
import { getPaidScope, withReservation } from './credits';
import { isNpcVoiceProvider } from './npc-voice-providers';
import { computeModelUsability, getByokProviderSet } from './provider-keys';
import { getModelById, quoteCredits, type TranscriptionModelConfig } from './transcription-models';
import { transcribeWithDeepgram } from './voice-transcribe';

/** One model per provider, quickest to answer first. Only `NPC_VOICE_PROVIDERS` are offered. */
const LISTEN_MODEL_IDS = [
  'nova-3-deepgram',
  'whisper-large-v3-turbo-groq',
  'scribe-v2-elevenlabs',
  'gpt-4o-mini-transcribe-openai',
  'ink-whisper-cartesia',
  'gemini-2-5-flash-transcribe-google',
  'whisper-fal',
  'universal-2-assemblyai',
];

/** About a minute of speech. Charged as one minute, so longer clips are refused. */
export const MAX_CLIP_BYTES = 1024 * 1024;

export const clipInput = {
  audioBase64: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_CLIP_BYTES / 3) * 4),
  mimeType: z
    .string()
    .max(80)
    .regex(/^audio\/[a-z0-9.+-]+$/),
  modelId: z.string().max(100).optional(),
};

export interface ListenOption {
  modelId: string;
  provider: string;
  name: string;
  usable: boolean;
}

async function listenModels(): Promise<TranscriptionModelConfig[]> {
  const cartesia = (await getCartesiaFeatures()).captions;
  return LISTEN_MODEL_IDS.map((id) => getModelById(id)).filter(
    (m): m is TranscriptionModelConfig =>
      !!m &&
      m.isEnabled &&
      isNpcVoiceProvider(m.provider) &&
      (m.provider !== 'cartesia' || cartesia)
  );
}

export async function listenOptions(userId: string): Promise<ListenOption[]> {
  const [models, keys] = await Promise.all([listenModels(), getByokProviderSet(userId)]);
  return models.map((m) => ({
    modelId: m.id,
    provider: m.provider,
    name: m.displayName,
    usable: computeModelUsability(m.provider, keys, m.serverPoolAvailable, true).usableByMe,
  }));
}

export async function hear(opts: {
  userId: string;
  audio: Buffer;
  mimeType: string;
  /** From `listenOptions`. Left out: the first one this user can use. */
  modelId?: string;
}): Promise<{ text: string; modelId: string; provider: string }> {
  if (opts.audio.length === 0 || opts.audio.length > MAX_CLIP_BYTES) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'The recording is empty or too long.' });
  }
  const options = await listenOptions(opts.userId);
  const chosen = opts.modelId
    ? options.find((o) => o.modelId === opts.modelId)
    : options.find((o) => o.usable);
  if (!chosen) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: opts.modelId
        ? 'That speech provider is not available.'
        : 'To talk with this microphone, add a Deepgram, ElevenLabs or Cartesia key in Settings → API Keys.',
    });
  }
  const model = getModelById(chosen.modelId)!;
  const credits = quoteCredits(model.id, 1);

  return withReservation(
    {
      userId: opts.userId,
      modelId: model.id,
      provider: model.provider,
      estimatedCredits: credits,
      // Synchronous: the provider call happens inside the reservation.
      creditsPayable: true,
      meta: { purpose: 'listen' },
    },
    async () => {
      const done = (text: string | undefined) => ({
        result: { text: (text ?? '').trim(), modelId: model.id, provider: model.provider },
        actualCredits: credits,
      });
      // Has its own rules for LOAR's shared key, and records its own cost.
      if (model.provider === 'deepgram') {
        const { text } = await transcribeWithDeepgram({
          userId: opts.userId,
          audioBase64: opts.audio.toString('base64'),
          mimeType: opts.mimeType,
        });
        return done(text);
      }
      const apiKey = await resolveProviderKey(
        opts.userId,
        model.provider as Parameters<typeof resolveProviderKey>[1]
      );
      if (!apiKey) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `${model.displayName} needs your own key. Add it in Settings → API Keys.`,
        });
      }
      const heard = await getBackend(model.id).transcribe({
        audioUrl: '',
        audio: { data: opts.audio, mimeType: opts.mimeType },
        apiKey,
      });
      if (heard.status === 'failed') {
        throw new TRPCError({ code: 'BAD_GATEWAY', message: heard.error ?? 'Not transcribed' });
      }
      if (getPaidScope()) {
        recordProviderCost({
          provider: model.provider as CostProvider,
          kind: 'other',
          model: model.id,
          costUsd: model.providerCostUsdPerMinute,
        }).catch((err) => console.warn('[voice] cost not recorded:', (err as Error).message));
      }
      return done(heard.text);
    }
  );
}
