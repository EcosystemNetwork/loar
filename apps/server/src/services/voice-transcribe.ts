/**
 * Shared Deepgram transcription used by `voice.transcribe` and
 * `sceneAudio.transcribeAudio`. Fetches remote audio through the SSRF-safe
 * client, then returns timed captions plus WebVTT/SRT.
 */
import { TRPCError } from '@trpc/server';
import { assertSafeExternalUrl } from '../lib/safe-fetch-url';
import { validateUploadUrl, safeFetch, readResponseCapped } from '../lib/url-validator';
import { deepgramClient, defaultSttModel, type DeepgramSttResult } from './deepgram';
import {
  assertPaidFor,
  resolveDeepgramKey,
  quoteVoiceSttCredits,
  STANDARD_STT_MODEL_ID,
} from './voice-provider';
import { recordProviderCost } from './cost-tracker';
import { getModelById } from './transcription-models';

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;

export interface TranscribeAudioInput {
  userId: string;
  audioUrl?: string;
  audioBase64?: string;
  mimeType?: string;
  language?: string;
  model?: string;
  diarize?: boolean;
}

export interface TranscribeAudioOutput extends DeepgramSttResult {
  credits: number;
  byok: boolean;
}

function decodeBase64Audio(audioBase64: string): Buffer {
  const cleaned = audioBase64.includes(',') ? audioBase64.split(',').pop()! : audioBase64;
  let buf: Buffer;
  try {
    buf = Buffer.from(cleaned, 'base64');
  } catch {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'audioBase64 is not valid base64' });
  }
  if (buf.length === 0) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Audio payload is empty' });
  }
  if (buf.length > MAX_AUDIO_BYTES) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Audio exceeds 25MB' });
  }
  return buf;
}

async function fetchAudioUrl(audioUrl: string): Promise<{ buffer: Buffer; mimeType: string }> {
  try {
    assertSafeExternalUrl(audioUrl);
    await validateUploadUrl(audioUrl);
  } catch (err) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: err instanceof Error ? err.message : 'audioUrl rejected',
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await safeFetch(audioUrl, { signal: controller.signal, redirect: 'error' });
    if (!res.ok) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Failed to fetch audio (${res.status})`,
      });
    }
    const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'audio/mpeg';
    if (
      mimeType &&
      !mimeType.startsWith('audio/') &&
      !mimeType.startsWith('video/') &&
      mimeType !== 'application/octet-stream'
    ) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Source URL did not return an audio or video content-type',
      });
    }
    const buffer = await readResponseCapped(res, MAX_AUDIO_BYTES);
    if (buffer.length === 0) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Source audio is empty' });
    }
    return { buffer, mimeType };
  } finally {
    clearTimeout(timer);
  }
}

export async function transcribeWithDeepgram(
  input: TranscribeAudioInput
): Promise<TranscribeAudioOutput> {
  const key = await resolveDeepgramKey(input.userId);
  if (!key) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Transcription needs credits, or your own Deepgram key in Settings.',
    });
  }

  assertPaidFor(key.byok);

  let audioBuffer: Buffer | undefined;
  let mimeType = input.mimeType;
  if (input.audioBase64) {
    audioBuffer = decodeBase64Audio(input.audioBase64);
  } else if (input.audioUrl) {
    const fetched = await fetchAudioUrl(input.audioUrl);
    audioBuffer = fetched.buffer;
    mimeType = mimeType || fetched.mimeType;
  } else {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Provide audioUrl or audioBase64',
    });
  }

  let result: DeepgramSttResult;
  try {
    result = await deepgramClient.listen({
      audioBuffer,
      mimeType,
      language: input.language,
      model: input.model || defaultSttModel(),
      diarize: input.diarize,
      apiKey: key.apiKey,
    });
  } catch (err) {
    throw new TRPCError({
      code: 'BAD_GATEWAY',
      message: err instanceof Error ? err.message : 'Transcription failed',
    });
  }

  const minutes = Math.max(1 / 60, (result.durationSec || 1) / 60);
  const credits = quoteVoiceSttCredits(minutes, key.byok);
  if (!key.byok) {
    recordProviderCost({
      provider: 'deepgram',
      kind: 'other',
      model: result.model,
      costUsd: minutes * (getModelById(STANDARD_STT_MODEL_ID)?.providerCostUsdPerMinute ?? 0.0043),
      extra: { durationSec: result.durationSec },
    }).catch((err) => console.warn('[voice] recordProviderCost(deepgram) failed:', err));
  }
  return { ...result, credits, byok: key.byok };
}

const MAX_TRANSCRIBE_MINUTES = 240;

/**
 * Load the clip and measure its duration before any provider call, so the
 * credit reservation can cover the real length.
 */
export async function measureTranscriptionMinutes(input: {
  audioUrl?: string;
  audioBase64?: string;
  mimeType?: string;
}): Promise<number> {
  let audioBuffer: Buffer;
  if (input.audioBase64) {
    audioBuffer = decodeBase64Audio(input.audioBase64);
  } else if (input.audioUrl) {
    audioBuffer = (await fetchAudioUrl(input.audioUrl)).buffer;
  } else {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Provide audioUrl or audioBase64' });
  }

  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { probeLocalDurationSec } = await import('./ffmpeg/probe');
  const dir = await mkdtemp(join(tmpdir(), 'stt-'));
  const path = join(dir, 'clip.bin');
  try {
    await writeFile(path, audioBuffer);
    const seconds = await probeLocalDurationSec(path);
    if (!(seconds > 0)) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Could not measure audio duration',
      });
    }
    const minutes = seconds / 60;
    if (minutes > MAX_TRANSCRIBE_MINUTES) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Audio is longer than ${MAX_TRANSCRIBE_MINUTES} minutes`,
      });
    }
    return minutes;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
