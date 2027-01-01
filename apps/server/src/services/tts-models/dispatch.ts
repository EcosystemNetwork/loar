/**
 * TTS dispatcher — normalizes synthesis across every supported provider
 * to a single shape: `{ audioBuffer: Buffer; contentType: string }`.
 *
 * Resolves the provider key via the BYOK system + falls back to the
 * server pool; caller supplies a `userId` so the dispatcher can pick the
 * right key. Each branch handles provider-specific request shapes
 * (output format strings, voice_id semantics, instructions field).
 *
 * For Deepgram + Groq we ship a tiny inline client here rather than
 * bouncing through a dedicated service file — the TTS surface is small
 * enough to keep co-located.
 */
import { TRPCError } from '@trpc/server';
import { resolveProviderKey } from '../../lib/byok';
import { redactSecrets } from '../../lib/redact-secrets';
import { withProviderRateLimit } from '../../lib/rate-limit';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { pcmToWav } from '../../lib/wav';
import {
  recordProviderCost,
  withSpendHold,
  assertCostCeiling,
  type CostProvider,
} from '../cost-tracker';
import { getPaidScope, meterCost } from '../credits';
import type { TTSOptions } from '../elevenlabs';
import { getTtsModelById } from './registry';
import type { WordTiming } from './timings';
import type { TtsModelConfig } from './types';

/** TtsModelConfig.provider → CostProvider for the ledger. */
function ttsCostProviderFor(p: TtsModelConfig['provider']): CostProvider {
  switch (p) {
    case 'openai':
      return 'openai';
    case 'google':
      return 'gemini';
    case 'zai':
      return 'zai';
    case 'bytedance':
      return 'bytedance';
    case 'groq':
      return 'groq';
    case 'elevenlabs':
      return 'elevenlabs';
    case 'deepgram':
      return 'deepgram';
    case 'cartesia':
      return 'cartesia';
    case 'fal':
      return 'fal';
  }
}

/**
 * Cost in USD for a TTS call. TTS providers all bill per character (some
 * per million chars, some per 1k chars) — both flavours map cleanly to
 * `providerCostUsdPerMillionChars`.
 */
function computeTtsCostUsd(model: TtsModelConfig, charCount: number): number {
  return (charCount / 1_000_000) * model.providerCostUsdPerMillionChars;
}

async function recordTtsDispatchCost(
  model: TtsModelConfig,
  charCount: number,
  latencyMs?: number
): Promise<void> {
  if (charCount === 0) return;
  const costUsd = computeTtsCostUsd(model, charCount);
  // Outside a paid scope it ran on the user's own key.
  if (getPaidScope()) meterCost(costUsd);
  await recordProviderCost({
    provider: ttsCostProviderFor(model.provider),
    model: model.id,
    kind: 'audio_gen',
    costUsd,
    extra: { tts: true, chars: charCount, latencyMs: latencyMs ?? null },
  }).catch((err) => {
    console.warn('[tts-dispatch] cost record failed:', (err as Error).message);
  });
}

export interface TtsDispatchInput {
  modelId: string;
  /** Text to synthesize. */
  text: string;
  /** Provider-specific voice id. Falls back to the model's first preset. */
  voiceId?: string;
  /** Free-form steering ("speak warmly with a slight British accent"). */
  instructions?: string;
  /** ISO 639-1 (when the provider accepts a hint). */
  language?: string;
  /** 0.25–4.0 — only respected by tts-1 / tts-1-hd / ElevenLabs. */
  speed?: number;
  /** Output container. Defaults to mp3. */
  format?: 'mp3' | 'wav' | 'pcm' | 'opus' | 'flac';
  /**
   * Also return when each word is said. ElevenLabs and Cartesia only; Cartesia
   * then returns WAV, whatever `format` says.
   */
  timings?: boolean;
  /** Caller uid for BYOK key resolution. */
  userId?: string | null;
}

export interface TtsDispatchResult {
  audioBuffer: Buffer;
  contentType: string;
  modelId: string;
  provider: TtsModelConfig['provider'];
  /** Null or missing when not asked for, or when the provider gives none. */
  timings?: WordTiming[] | null;
}

function defaultVoiceFor(model: TtsModelConfig, requested?: string): string {
  if (requested) return requested;
  const first = model.voices[0];
  if (!first) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Model ${model.id} has no default voice — pass voiceId explicitly`,
    });
  }
  return first.id;
}

function audioMime(format: TtsDispatchInput['format']): string {
  switch (format) {
    case 'wav':
      return 'audio/wav';
    case 'pcm':
      return 'audio/pcm';
    case 'opus':
      return 'audio/opus';
    case 'flac':
      return 'audio/flac';
    case 'mp3':
    default:
      return 'audio/mpeg';
  }
}

export async function dispatchTts(input: TtsDispatchInput): Promise<TtsDispatchResult> {
  const model = getTtsModelById(input.modelId);
  if (!model) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Unknown TTS model: ${input.modelId}`,
    });
  }
  if (!model.isEnabled) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `TTS model ${model.id} is disabled`,
    });
  }

  // Centralized prompt-injection sanitization — direct callers bypassing
  // the tts.routes wrapper are still defended. Mirrors the dispatchLlm
  // pattern. `instructions` is steerable for gpt-4o-mini-tts / Gemini TTS,
  // so voice-cloning impersonation attempts hit the same filter.
  const sanitized: TtsDispatchInput = {
    ...input,
    text: sanitizePrompt(input.text),
    instructions: input.instructions ? sanitizePrompt(input.instructions) : undefined,
  };

  // Per-call cost ceiling — refuse if MAX_AUDIO_CALL_USD is set and exceeded.
  const charCount = sanitized.text.length;
  const estimatedUsd = computeTtsCostUsd(model, charCount);
  assertCostCeiling('audio_gen', estimatedUsd);

  // Kill-switch + HARD cost-cap reservation: books the estimated cost against
  // every applicable daily cap before the call goes out, throwing
  // ProviderPausedError / CostCapExceededError if it doesn't fit. The hold is
  // released after the actual cost is recorded.
  const costProvider = ttsCostProviderFor(model.provider);
  return withSpendHold({ provider: costProvider, estimatedUsd }, async () => {
    // Per-provider concurrency gate.
    const startedAt = Date.now();
    const result = await withProviderRateLimit(costProvider, () =>
      dispatchTtsInner(model, sanitized)
    );
    await recordTtsDispatchCost(model, charCount, Date.now() - startedAt);
    return result;
  });
}

async function dispatchTtsInner(
  model: TtsModelConfig,
  input: TtsDispatchInput
): Promise<TtsDispatchResult> {
  const format = input.format ?? 'mp3';

  // ── ElevenLabs ─────────────────────────────────────────────────────
  if (model.provider === 'elevenlabs') {
    const apiKey = await resolveProviderKey(input.userId ?? null, 'elevenlabs');
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'ElevenLabs key missing — set ELEVENLABS_API_KEY or BYOK',
      });
    }
    const { elevenLabsService } = await import('../elevenlabs');
    const voiceId = defaultVoiceFor(model, input.voiceId);
    const { assertSharedVoiceUsable } = await import('../../lib/shared-voice-access');
    await assertSharedVoiceUsable({
      voiceId,
      callerUid: input.userId,
      apiKey,
      provider: 'elevenlabs',
    });
    const options: TTSOptions = {
      apiKey,
      text: input.text,
      voiceId,
      modelId: model.providerModelId as
        | 'eleven_flash_v2_5'
        | 'eleven_multilingual_v2'
        | 'eleven_turbo_v2'
        | 'eleven_v3',
      outputFormat:
        format === 'mp3' ? 'mp3_44100_128' : format === 'pcm' ? 'pcm_24000' : 'mp3_44100_128',
    };
    const result = input.timings
      ? await elevenLabsService.textToSpeechTimed(options)
      : { ...(await elevenLabsService.textToSpeech(options)), timings: null };
    return {
      audioBuffer: result.audioBuffer,
      contentType: result.contentType,
      modelId: model.id,
      provider: model.provider,
      timings: result.timings,
    };
  }

  // ── OpenAI ─────────────────────────────────────────────────────────
  if (model.provider === 'openai') {
    const apiKey = await resolveProviderKey(input.userId ?? null, 'openai');
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'OpenAI key missing — set OPENAI_API_KEY or BYOK',
      });
    }
    const { openAIService } = await import('../openai');
    const result = await openAIService.tts({
      apiKey,
      model: model.providerModelId as 'gpt-4o-mini-tts' | 'tts-1' | 'tts-1-hd',
      voice: defaultVoiceFor(model, input.voiceId) as
        | 'alloy'
        | 'ash'
        | 'ballad'
        | 'coral'
        | 'echo'
        | 'fable'
        | 'nova'
        | 'onyx'
        | 'sage'
        | 'shimmer'
        | 'verse'
        | 'marin'
        | 'cedar',
      input: input.text,
      instructions: input.instructions,
      speed: input.speed,
      format,
    });
    return {
      audioBuffer: Buffer.from(result.audio),
      contentType: audioMime(format),
      modelId: model.id,
      provider: model.provider,
    };
  }

  // ── Deepgram Aura-2 ────────────────────────────────────────────────
  if (model.provider === 'deepgram') {
    const { assertPaidFor, resolveDeepgramKey } = await import('../voice-provider');
    const resolved = input.userId ? await resolveDeepgramKey(input.userId) : null;
    const apiKey = resolved?.apiKey;
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Deepgram key missing — set DEEPGRAM_API_KEY or BYOK',
      });
    }
    assertPaidFor(resolved!.byok);
    // Voice goes in the model param itself (`aura-2-<voice>-<lang>`).
    const voice = defaultVoiceFor(model, input.voiceId);
    const encoding = format === 'wav' ? 'linear16' : 'mp3';
    try {
      const { deepgramClient } = await import('../deepgram');
      const result = await deepgramClient.speak({
        text: input.text,
        model: voice,
        encoding,
        apiKey,
      });
      return {
        audioBuffer: result.audioBuffer,
        contentType: result.contentType,
        modelId: model.id,
        provider: model.provider,
      };
    } catch (err) {
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: `Deepgram TTS failed: ${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 200)}`,
      });
    }
  }

  // ── Cartesia Sonic ─────────────────────────────────────────────────
  if (model.provider === 'cartesia') {
    const { assertCartesiaFeature } = await import('../cartesia-features');
    await assertCartesiaFeature('voices');
    const apiKey = await resolveProviderKey(input.userId ?? null, 'cartesia');
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Cartesia key missing — add one at /settings/api-keys',
      });
    }
    const { cartesiaService } = await import('../cartesia');
    const cartesiaVoiceId = defaultVoiceFor(model, input.voiceId);
    const { assertSharedVoiceUsable } = await import('../../lib/shared-voice-access');
    await assertSharedVoiceUsable({
      voiceId: cartesiaVoiceId,
      callerUid: input.userId,
      apiKey,
      provider: 'cartesia',
    });
    try {
      const options = {
        apiKey,
        text: input.text,
        voiceId: cartesiaVoiceId,
        model: model.providerModelId,
        language: input.language,
        speed: input.speed,
      };
      const result = input.timings
        ? await cartesiaService.textToSpeechTimed(options)
        : {
            ...(await cartesiaService.textToSpeech({
              ...options,
              // No opus/flac output: those requests get mp3.
              format: format === 'wav' || format === 'pcm' ? format : 'mp3',
            })),
            timings: null,
          };
      return {
        audioBuffer: result.audioBuffer,
        contentType: result.contentType,
        modelId: model.id,
        provider: model.provider,
        timings: result.timings,
      };
    } catch (err) {
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: err instanceof Error ? err.message : 'Cartesia TTS failed',
        cause: err,
      });
    }
  }

  // ── Groq (Orpheus / PlayAI) ────────────────────────────────────────
  if (model.provider === 'groq') {
    const apiKey = await resolveProviderKey(input.userId ?? null, 'groq');
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Groq key missing — set GROQ_API_KEY or BYOK',
      });
    }
    const voice = defaultVoiceFor(model, input.voiceId);
    const res = await fetch('https://api.groq.com/openai/v1/audio/speech', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: model.providerModelId,
        voice,
        input: input.text,
        response_format: format,
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: `Groq TTS ${res.status}: ${redactSecrets(err).slice(0, 200)}`,
      });
    }
    return {
      audioBuffer: Buffer.from(await res.arrayBuffer()),
      contentType: res.headers.get('content-type') ?? audioMime(format),
      modelId: model.id,
      provider: model.provider,
    };
  }

  // ── ByteDance Doubao Seed-TTS ──────────────────────────────────────
  if (model.provider === 'bytedance') {
    const apiKey = await resolveProviderKey(input.userId ?? null, 'bytedance');
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'ByteDance key missing — set BYTEDANCE_API_KEY or BYOK',
      });
    }
    const { bytedanceService } = await import('../bytedance');
    // ByteDance Seed-TTS only accepts mp3/wav/pcm — clamp opus/flac → mp3.
    const seedFormat: 'mp3' | 'wav' | 'pcm' = format === 'wav' || format === 'pcm' ? format : 'mp3';
    const result = await bytedanceService.generateSpeech({
      apiKey,
      text: input.text,
      voice: defaultVoiceFor(model, input.voiceId),
      model: model.providerModelId as 'seed-tts-1.0' | 'seed-tts-2.0',
      format: seedFormat,
    });
    if (result.status === 'failed') {
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: `ByteDance Seed-TTS failed: ${result.error ?? 'unknown'}`,
      });
    }
    let audioBuffer: Buffer;
    if (result.audioBase64) {
      audioBuffer = Buffer.from(result.audioBase64, 'base64');
    } else if (result.audioUrl) {
      const res = await fetch(result.audioUrl, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) {
        throw new TRPCError({
          code: 'BAD_GATEWAY',
          message: `Failed to fetch ByteDance audio: ${res.status}`,
        });
      }
      audioBuffer = Buffer.from(await res.arrayBuffer());
    } else {
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: 'ByteDance returned no audio payload',
      });
    }
    return {
      audioBuffer,
      contentType: audioMime((result.format as TtsDispatchInput['format']) ?? format),
      modelId: model.id,
      provider: model.provider,
    };
  }

  // ── Google Gemini TTS (preview) — via generateContent with audio config ─
  if (model.provider === 'google') {
    const apiKey = await resolveProviderKey(input.userId ?? null, 'google');
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Google key missing — set GOOGLE_API_KEY or BYOK',
      });
    }
    // Gemini TTS uses the generateContent endpoint with responseModalities=AUDIO.
    const body = {
      contents: [{ role: 'user', parts: [{ text: input.text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: defaultVoiceFor(model, input.voiceId),
            },
          },
        },
      },
    };
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model.providerModelId)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      }
    );
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: `Gemini TTS ${res.status}: ${redactSecrets(err).slice(0, 200)}`,
      });
    }
    interface GeminiTtsResp {
      candidates?: Array<{
        content?: {
          parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
        };
      }>;
    }
    const data = (await res.json()) as GeminiTtsResp;
    const inline = data.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inline?.data) {
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: 'Gemini TTS returned no audio payload',
      });
    }
    const raw = Buffer.from(inline.data, 'base64');
    const mime = inline.mimeType ?? '';
    // Gemini TTS always returns headerless little-endian 16-bit PCM
    // (e.g. "audio/L16;codec=pcm;rate=24000"). A bare PCM blob won't play in
    // a browser <audio> tag, so wrap it in a minimal WAV container. Sample
    // rate is parsed from the mime when present, else defaults to 24kHz mono.
    if (/L16|pcm/i.test(mime)) {
      const rate = Number(/rate=(\d+)/i.exec(mime)?.[1]) || 24_000;
      return {
        audioBuffer: pcmToWav(raw, rate, 1),
        contentType: 'audio/wav',
        modelId: model.id,
        provider: model.provider,
      };
    }
    return {
      audioBuffer: raw,
      contentType: mime || audioMime(format),
      modelId: model.id,
      provider: model.provider,
    };
  }

  // ── Z.AI GLM-TTS ───────────────────────────────────────────────────
  if (model.provider === 'zai') {
    const apiKey = await resolveProviderKey(input.userId ?? null, 'zai');
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Z.AI key missing — set ZAI_API_KEY or BYOK',
      });
    }
    // GLM-TTS lives at /api/paas/v4/audio/speech, Bearer auth, OpenAI-shaped.
    const body: Record<string, unknown> = {
      model: model.providerModelId,
      input: input.text,
      voice: defaultVoiceFor(model, input.voiceId),
      response_format: format === 'opus' || format === 'flac' ? 'mp3' : format,
    };
    if (input.speed != null) body.speed = input.speed;
    const res = await fetch('https://api.z.ai/api/paas/v4/audio/speech', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: `Z.AI TTS ${res.status}: ${redactSecrets(err).slice(0, 200)}`,
      });
    }
    return {
      audioBuffer: Buffer.from(await res.arrayBuffer()),
      contentType: res.headers.get('content-type') ?? audioMime(format),
      modelId: model.id,
      provider: model.provider,
    };
  }

  // ── FAL passthrough TTS (MiniMax speech) ───────────────────────────
  if (model.provider === 'fal') {
    const apiKey = await resolveProviderKey(input.userId ?? null, 'fal');
    if (!apiKey) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'fal.ai key missing — add one at /settings/api-keys',
      });
    }
    // MiniMax emits mp3 / pcm / flac. WAV isn't native: take PCM and wrap it.
    const falFormat =
      format === 'wav' || format === 'pcm' ? 'pcm' : format === 'flac' ? 'flac' : 'mp3';
    const sampleRate = 32000;
    try {
      const { falService } = await import('../fal');
      const out = await falService.textToSpeech({
        apiKey,
        endpoint: `fal-ai/${model.providerModelId}`,
        text: input.text,
        voiceId: input.voiceId,
        // FAL accepts 0.5–2.0 (the shared field allows 0.25–4.0).
        speed: input.speed != null ? Math.min(2, Math.max(0.5, input.speed)) : undefined,
        format: falFormat,
        sampleRate,
      });
      const { safeFetch } = await import('../../lib/url-validator');
      const res = await safeFetch(out.audioUrl, {
        signal: AbortSignal.timeout(60_000),
        redirect: 'error',
      });
      if (!res.ok) {
        throw new Error(`fetching generated audio failed: HTTP ${res.status}`);
      }
      const raw = Buffer.from(await res.arrayBuffer());
      if (raw.length === 0) throw new Error('FAL returned an empty audio file');
      const audioBuffer = format === 'wav' ? pcmToWav(raw, sampleRate, 1) : raw;
      return {
        audioBuffer,
        contentType: audioMime(format === 'opus' ? 'mp3' : format),
        modelId: model.id,
        provider: model.provider,
      };
    } catch (err) {
      if (err instanceof TRPCError) throw err;
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: `FAL TTS failed: ${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 200)}`,
      });
    }
  }

  // Exhaustiveness guard
  throw new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: `No TTS dispatcher for provider ${model.provider}`,
  });
}
