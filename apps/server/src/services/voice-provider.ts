/**
 * Standard (Deepgram), Pro Voice (ElevenLabs) and Cartesia routing.
 *
 * Default is Standard whenever a Deepgram key is available (user BYOK or
 * DEEPGRAM_API_KEY). Pro Voice stays selectable. If only one provider is
 * configured, requests fall back to that provider. Cartesia is only used when
 * asked for: its voice ids mean nothing to the other two, so it never falls back.
 */
import { TRPCError } from '@trpc/server';
import { resolveProviderKey } from '../lib/byok';
import { creditsEnabled, getPaidScope } from './credits';
import { isFeatureEnabled } from './platformConfig';
import { getTtsModelById, quoteTtsCredits } from './tts-models';
import { quoteCredits } from './transcription-models';
import {
  auraVoiceForGender,
  deepgramClient,
  platformDeepgramKey,
  type DeepgramTtsResult,
} from './deepgram';
import { cartesiaService, type CartesiaDelivery } from './cartesia';
import { assertCartesiaFeature, getCartesiaFeatures } from './cartesia-features';
import { creditsOn, NoKeyAvailableError } from './provider-keys/dispatcher';
import { recordProviderCost } from './cost-tracker';
import { elevenLabsService, type ElevenLabsVoiceModel } from './elevenlabs';

export type VoiceTier = 'standard' | 'pro' | 'cartesia';

export const STANDARD_TTS_MODEL_ID = 'aura-2-deepgram';
export const PRO_TTS_MODEL_ID = 'eleven-flash-v25';
export const CARTESIA_TTS_MODEL_ID = 'sonic-3-6-cartesia';
export const STANDARD_STT_MODEL_ID = 'nova-3-deepgram';

export interface ResolvedVoiceKey {
  apiKey: string;
  byok: boolean;
}

export interface VoiceRoute {
  tier: VoiceTier;
  provider: 'deepgram' | 'elevenlabs' | 'cartesia';
  modelId: string;
  apiKey: string;
  byok: boolean;
  fallback: boolean;
}

/**
 * LOAR's own Deepgram key. Never free: it exists only while credits are on
 * (`CREDITS_ENABLED`), so every job run on it is paid for, and an admin can
 * restrict Deepgram to BYOK entirely.
 */
export async function sharedDeepgramKey(): Promise<string | undefined> {
  const key = creditsEnabled() ? platformDeepgramKey() : undefined;
  return key && (await isFeatureEnabled('sharedDeepgramKey')) ? key : undefined;
}

/**
 * Last check before LOAR's key is spent: the caller must be inside a
 * credit-paid reservation. Catches a route that forgot `creditsPayable`.
 */
export function assertPaidFor(byok: boolean): void {
  if (byok || getPaidScope()) return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'This needs credits, or your own API key in Settings.',
  });
}

export async function resolveDeepgramKey(userId: string): Promise<ResolvedVoiceKey | null> {
  const byok = await resolveProviderKey(userId, 'deepgram');
  if (byok) return { apiKey: byok, byok: true };
  const platform = await sharedDeepgramKey();
  if (platform) return { apiKey: platform, byok: false };
  return null;
}

export async function resolveElevenLabsKey(userId: string): Promise<ResolvedVoiceKey | null> {
  const byok = await resolveProviderKey(userId, 'elevenlabs');
  if (byok) return { apiKey: byok, byok: true };
  return null;
}

/**
 * The user's own key, else LOAR's when credits are on. `byok: false` means the
 * caller must run the job through `withReservation`, which charges for it.
 */
export async function resolveCartesiaKey(userId: string): Promise<ResolvedVoiceKey | null> {
  const byok = await resolveProviderKey(userId, 'cartesia');
  if (byok) return { apiKey: byok, byok: true };
  const platform = process.env.CARTESIA_API_KEY;
  if (platform && creditsOn()) return { apiKey: platform, byok: false };
  return null;
}

export async function voiceProviderAvailability(userId: string | null | undefined): Promise<{
  deepgram: boolean;
  elevenlabs: boolean;
  cartesia: boolean;
  defaultTier: VoiceTier | null;
}> {
  const deepgram = userId ? !!(await resolveDeepgramKey(userId)) : !!(await sharedDeepgramKey());
  const elevenlabs = userId
    ? !!(await resolveElevenLabsKey(userId))
    : !!process.env.ELEVENLABS_API_KEY;
  const cartesia =
    userId && (await getCartesiaFeatures()).voices ? !!(await resolveCartesiaKey(userId)) : false;
  const defaultTier: VoiceTier | null = deepgram
    ? 'standard'
    : elevenlabs
      ? 'pro'
      : cartesia
        ? 'cartesia'
        : null;
  return { deepgram, elevenlabs, cartesia, defaultTier };
}

export async function resolveVoiceRoute(
  userId: string,
  requestedTier: VoiceTier = 'standard'
): Promise<VoiceRoute> {
  if (requestedTier === 'cartesia') {
    await assertCartesiaFeature('voices');
    const cartesia = await resolveCartesiaKey(userId);
    if (!cartesia) {
      const cause = new NoKeyAvailableError('cartesia');
      throw new TRPCError({ code: 'FORBIDDEN', message: cause.message, cause });
    }
    return {
      tier: 'cartesia',
      provider: 'cartesia',
      modelId: CARTESIA_TTS_MODEL_ID,
      apiKey: cartesia.apiKey,
      byok: cartesia.byok,
      fallback: false,
    };
  }

  const [deepgram, elevenlabs] = await Promise.all([
    resolveDeepgramKey(userId),
    resolveElevenLabsKey(userId),
  ]);

  if (requestedTier === 'pro') {
    if (elevenlabs) {
      return {
        tier: 'pro',
        provider: 'elevenlabs',
        modelId: PRO_TTS_MODEL_ID,
        apiKey: elevenlabs.apiKey,
        byok: elevenlabs.byok,
        fallback: false,
      };
    }
    if (deepgram) {
      return {
        tier: 'standard',
        provider: 'deepgram',
        modelId: STANDARD_TTS_MODEL_ID,
        apiKey: deepgram.apiKey,
        byok: deepgram.byok,
        fallback: true,
      };
    }
  } else {
    if (deepgram) {
      return {
        tier: 'standard',
        provider: 'deepgram',
        modelId: STANDARD_TTS_MODEL_ID,
        apiKey: deepgram.apiKey,
        byok: deepgram.byok,
        fallback: false,
      };
    }
    if (elevenlabs) {
      return {
        tier: 'pro',
        provider: 'elevenlabs',
        modelId: PRO_TTS_MODEL_ID,
        apiKey: elevenlabs.apiKey,
        byok: elevenlabs.byok,
        fallback: true,
      };
    }
  }

  throw new TRPCError({
    code: 'BAD_REQUEST',
    message:
      'No voice provider is configured. Add your own Deepgram key for Standard voice, or an ElevenLabs key for Pro Voice, in Settings.',
  });
}

const TIER_MODEL_IDS: Record<VoiceTier, string> = {
  standard: STANDARD_TTS_MODEL_ID,
  pro: PRO_TTS_MODEL_ID,
  cartesia: CARTESIA_TTS_MODEL_ID,
};

export function quoteVoiceTtsCredits(tier: VoiceTier, chars: number): number {
  return quoteTtsCredits(TIER_MODEL_IDS[tier], chars);
}

export function quoteVoiceSttCredits(minutes: number, byok: boolean): number {
  return quoteCredits(STANDARD_STT_MODEL_ID, minutes, byok);
}

export function ttsCreditSavingsPer1k(): { standard: number; pro: number; saved: number } {
  const standard = getTtsModelById(STANDARD_TTS_MODEL_ID)?.creditCostPer1kChars ?? 1;
  const pro = getTtsModelById('eleven-v3')?.creditCostPer1kChars ?? 1;
  return { standard, pro, saved: Math.max(0, pro - standard) };
}

export async function synthesizeWithRoute(opts: {
  route: VoiceRoute;
  text: string;
  voiceId?: string;
  gender?: string | null;
  elevenModelId?: ElevenLabsVoiceModel;
  stability?: number;
  similarityBoost?: number;
  style?: number;
  /** Cartesia only. */
  delivery?: CartesiaDelivery;
  /** Cartesia only: language of the text. */
  language?: string;
  userId?: string;
  /** See `assertSharedVoiceUsable`. */
  profileCreatorUid?: string | null;
}): Promise<{ audioBuffer: Buffer; contentType: string; modelId: string; provider: string }> {
  const { assertSharedVoiceUsable } = await import('../lib/shared-voice-access');
  if (
    opts.voiceId &&
    (opts.route.provider === 'elevenlabs' || opts.route.provider === 'cartesia')
  ) {
    await assertSharedVoiceUsable({
      voiceId: opts.voiceId,
      callerUid: opts.userId,
      apiKey: opts.route.apiKey,
      provider: opts.route.provider,
      profileCreatorUid: opts.profileCreatorUid,
    });
  }
  if (opts.route.provider === 'deepgram') {
    assertPaidFor(opts.route.byok);
    const model =
      opts.voiceId && opts.voiceId.startsWith('aura')
        ? opts.voiceId
        : auraVoiceForGender(opts.gender);
    const result: DeepgramTtsResult = await deepgramClient.speak({
      text: opts.text,
      model,
      apiKey: opts.route.apiKey,
    });
    if (!opts.route.byok) {
      recordProviderCost({
        provider: 'deepgram',
        kind: 'audio_gen',
        model: result.model,
        costUsd:
          (opts.text.length / 1_000_000) *
          (getTtsModelById(STANDARD_TTS_MODEL_ID)?.providerCostUsdPerMillionChars ?? 30),
        extra: { characterCount: opts.text.length },
      }).catch((err) => console.warn('[voice] recordProviderCost(deepgram) failed:', err));
    }
    return {
      audioBuffer: result.audioBuffer,
      contentType: result.contentType,
      modelId: result.model,
      provider: 'deepgram',
    };
  }

  if (opts.route.provider === 'cartesia') {
    assertPaidFor(opts.route.byok);
    if (!opts.voiceId) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a Cartesia voice first' });
    }
    const result = await cartesiaService.textToSpeech({
      apiKey: opts.route.apiKey,
      text: opts.text,
      voiceId: opts.voiceId,
      model: getTtsModelById(opts.route.modelId)?.providerModelId,
      language: opts.language,
      ...opts.delivery,
    });
    return {
      audioBuffer: result.audioBuffer,
      contentType: result.contentType,
      modelId: opts.route.modelId,
      provider: 'cartesia',
    };
  }

  if (!opts.voiceId) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a Pro Voice first' });
  }
  const result = await elevenLabsService.textToSpeech({
    text: opts.text,
    voiceId: opts.voiceId,
    modelId: opts.elevenModelId ?? 'eleven_flash_v2_5',
    stability: opts.stability,
    similarityBoost: opts.similarityBoost,
    style: opts.style,
    apiKey: opts.route.apiKey,
  });
  return {
    audioBuffer: result.audioBuffer,
    contentType: result.contentType,
    modelId: opts.elevenModelId ?? 'eleven_flash_v2_5',
    provider: 'elevenlabs',
  };
}
