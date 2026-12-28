/**
 * Cartesia REST client: Sonic text-to-speech, voices (list, clone, re-accent),
 * infill (re-recording part of a clip) and Ink transcription.
 *
 * The caller resolves the key (the user's own, or LOAR's inside a credit-paid
 * job) and passes it in; this client never reads the environment.
 *
 * Docs: https://docs.cartesia.ai/api-reference/tts/bytes
 */
import { redactSecrets } from '../lib/redact-secrets';
import { pcmToWav } from '../lib/wav';
import type { WordTiming } from './tts-models/timings';

export const CARTESIA_API_URL = 'https://api.cartesia.ai';
/** API version this client was written against. Changing it can change request/response shapes. */
export const CARTESIA_VERSION = '2026-08-14';
export const DEFAULT_CARTESIA_TTS_MODEL = 'sonic-3.6';

/** Infill only runs on Sonic 3. */
const INFILL_MODEL = 'sonic-3';
const STT_MODEL = 'ink-whisper';

/** Provider limits for `generation_config`. */
export const CARTESIA_SPEED = { min: 0.6, max: 1.5 } as const;
export const CARTESIA_VOLUME = { min: 0.5, max: 2 } as const;

/** Provider's upload limit for a clone sample. */
export const CARTESIA_CLONE_MAX_BYTES = 16 * 1024 * 1024;

export const CARTESIA_EMOTIONS = [
  'neutral',
  'happy',
  'excited',
  'enthusiastic',
  'elated',
  'euphoric',
  'triumphant',
  'amazed',
  'surprised',
  'flirtatious',
  'curious',
  'content',
  'peaceful',
  'serene',
  'calm',
  'grateful',
  'affectionate',
  'trust',
  'sympathetic',
  'anticipation',
  'mysterious',
  'angry',
  'mad',
  'outraged',
  'frustrated',
  'agitated',
  'threatened',
  'disgusted',
  'contempt',
  'envious',
  'sarcastic',
  'ironic',
  'sad',
  'dejected',
  'melancholic',
  'disappointed',
  'hurt',
  'guilty',
  'bored',
  'tired',
  'rejected',
  'nostalgic',
  'wistful',
  'apologetic',
  'hesitant',
  'insecure',
  'confused',
  'resigned',
  'anxious',
  'panicked',
  'alarmed',
  'scared',
  'proud',
  'confident',
  'distant',
  'skeptical',
  'contemplative',
  'determined',
] as const;
export type CartesiaEmotion = (typeof CARTESIA_EMOTIONS)[number];

export const CARTESIA_LANGUAGES = [
  'en',
  'fr',
  'de',
  'es',
  'pt',
  'zh',
  'ja',
  'hi',
  'it',
  'ko',
  'nl',
  'pl',
  'ru',
  'sv',
  'tr',
  'tl',
  'bg',
  'ro',
  'ar',
  'cs',
  'el',
  'fi',
  'hr',
  'ms',
  'sk',
  'da',
  'ta',
  'uk',
  'hu',
  'no',
  'vi',
  'bn',
  'th',
  'he',
  'ka',
  'id',
  'te',
  'gu',
  'kn',
  'ml',
  'mr',
  'pa',
  'or',
  'ur',
] as const;
export type CartesiaLanguage = (typeof CARTESIA_LANGUAGES)[number];

/** How a line is performed. Emotion only affects English. */
export interface CartesiaDelivery {
  emotion?: CartesiaEmotion;
  speed?: number;
  volume?: number;
}

const VOICES_PAGE_SIZE = 100;
const VOICES_MAX_PAGES = 5;

export class CartesiaError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string
  ) {
    super(message);
    this.name = 'CartesiaError';
  }
}

export interface CartesiaTtsOptions extends CartesiaDelivery {
  apiKey: string;
  text: string;
  voiceId: string;
  model?: string;
  /** Language or locale of the text, e.g. `en` or `en-GB`. */
  language?: string;
  format?: 'mp3' | 'wav' | 'pcm';
}

export interface CartesiaTtsResult {
  audioBuffer: Buffer;
  contentType: string;
  model: string;
}

export interface CartesiaVoice {
  id: string;
  name: string;
  description: string | null;
  gender: 'male' | 'female' | 'neutral' | null;
  /** True for voices the key's account created (e.g. its own clones). */
  isOwner: boolean;
}

const OUTPUT_FORMATS = {
  mp3: {
    body: { container: 'mp3', sample_rate: 44100, bit_rate: 128000 },
    contentType: 'audio/mpeg',
  },
  wav: {
    body: { container: 'wav', encoding: 'pcm_s16le', sample_rate: 44100 },
    contentType: 'audio/wav',
  },
  pcm: {
    body: { container: 'raw', encoding: 'pcm_s16le', sample_rate: 24000 },
    contentType: 'audio/pcm',
  },
} as const;

const GENDERS: Record<string, CartesiaVoice['gender']> = {
  masculine: 'male',
  feminine: 'female',
  gender_neutral: 'neutral',
};

function headers(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}`, 'Cartesia-Version': CARTESIA_VERSION };
}

const clamp = (v: number, { min, max }: { min: number; max: number }) =>
  Math.min(max, Math.max(min, v));

function generationConfig(d: CartesiaDelivery): Record<string, unknown> | undefined {
  const config = {
    ...(d.speed != null ? { speed: clamp(d.speed, CARTESIA_SPEED) } : {}),
    ...(d.volume != null ? { volume: clamp(d.volume, CARTESIA_VOLUME) } : {}),
    ...(d.emotion ? { emotion: d.emotion } : {}),
  };
  return Object.keys(config).length > 0 ? config : undefined;
}

const audioBlob = (buffer: Buffer, mimeType: string) =>
  new Blob([new Uint8Array(buffer)], { type: mimeType });

/** File name for an upload: Cartesia reads the format from the extension. */
function fileName(base: string, mimeType: string): string {
  const type = mimeType.split(';')[0].trim();
  const ext = /wav/.test(type)
    ? 'wav'
    : /webm/.test(type)
      ? 'webm'
      : /ogg/.test(type)
        ? 'ogg'
        : /flac/.test(type)
          ? 'flac'
          : /m4a|x-m4a/.test(type)
            ? 'm4a'
            : /mp4/.test(type)
              ? 'mp4'
              : 'mp3';
  return `${base}.${ext}`;
}

/** Waits before retrying when the account's "requests at once" limit is hit. */
const BUSY_RETRY_MS = [1_000, 2_500];

async function request(what: string, url: string, init: RequestInit): Promise<Response> {
  for (const wait of BUSY_RETRY_MS) {
    try {
      return await requestOnce(what, url, init);
    } catch (err) {
      if (!(err instanceof CartesiaError) || err.code !== 'concurrency_limited') throw err;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return requestOnce(what, url, init);
}

async function requestOnce(what: string, url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    throw new CartesiaError(
      `Cartesia ${what} request failed: ${err instanceof Error ? err.message : 'network error'}`
    );
  }
  if (res.ok) return res;

  const raw = await res.text().catch(() => '');
  let detail = raw;
  let code: string | undefined;
  try {
    const body = JSON.parse(raw) as { error_code?: string | null; message?: string };
    detail = body.message ?? raw;
    code = body.error_code ?? undefined;
  } catch {
    // Not JSON (e.g. a gateway error page): keep the raw text.
  }
  throw new CartesiaError(
    `Cartesia ${what} ${res.status}${code ? ` (${code})` : ''}: ${redactSecrets(detail).slice(0, 200)}`,
    res.status,
    code
  );
}

export interface CartesiaAccent {
  id: string;
  name: string;
  language: string;
  locale: string;
}

export interface CartesiaTranscript {
  text: string;
  language: string | null;
  durationSec: number;
  words: Array<{ word: string; start: number; end: number }>;
}

interface RawVoice {
  id: string;
  name?: string;
  description?: string | null;
  gender?: string | null;
  is_owner?: boolean;
  status?: string;
}

export const cartesiaService = {
  async textToSpeech(opts: CartesiaTtsOptions): Promise<CartesiaTtsResult> {
    const model = opts.model ?? DEFAULT_CARTESIA_TTS_MODEL;
    const output = OUTPUT_FORMATS[opts.format ?? 'mp3'];
    const delivery = generationConfig(opts);
    const res = await request('TTS', `${CARTESIA_API_URL}/tts/bytes`, {
      method: 'POST',
      headers: { ...headers(opts.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_id: model,
        transcript: opts.text,
        voice: { id: opts.voiceId },
        output_format: output.body,
        ...(opts.language ? { language: opts.language } : {}),
        ...(delivery ? { generation_config: delivery } : {}),
      }),
      signal: AbortSignal.timeout(120_000),
    });
    const audioBuffer = Buffer.from(await res.arrayBuffer());
    if (audioBuffer.length === 0) throw new CartesiaError('Cartesia TTS returned empty audio');
    return { audioBuffer, contentType: output.contentType, model };
  },

  /**
   * The same speech, plus when each word is said. Only the event stream has
   * the timing, and it only sends raw sound, so this returns WAV.
   */
  async textToSpeechTimed(
    opts: Omit<CartesiaTtsOptions, 'format'>
  ): Promise<CartesiaTtsResult & { timings: WordTiming[] | null }> {
    const model = opts.model ?? DEFAULT_CARTESIA_TTS_MODEL;
    const output = OUTPUT_FORMATS.pcm.body;
    const delivery = generationConfig(opts);
    const res = await request('TTS', `${CARTESIA_API_URL}/tts/sse`, {
      method: 'POST',
      headers: { ...headers(opts.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_id: model,
        transcript: opts.text,
        voice: { id: opts.voiceId },
        output_format: output,
        add_timestamps: true,
        ...(opts.language ? { language: opts.language } : {}),
        ...(delivery ? { generation_config: delivery } : {}),
      }),
      signal: AbortSignal.timeout(120_000),
    });
    const sound: Buffer[] = [];
    const timings: WordTiming[] = [];
    let done = false;
    for (const line of (await res.text()).split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const event = JSON.parse(line.slice(5)) as {
        type?: string;
        data?: string;
        message?: string;
        error?: string;
        word_timestamps?: { words: string[]; start: number[]; end: number[] };
      };
      if (event.type === 'error') {
        const detail = event.message ?? event.error ?? 'unknown error';
        throw new CartesiaError(`Cartesia TTS failed: ${redactSecrets(detail).slice(0, 200)}`);
      }
      if (event.type === 'done') done = true;
      if (event.type === 'chunk' && event.data) sound.push(Buffer.from(event.data, 'base64'));
      event.word_timestamps?.words.forEach((word, i) => {
        const { start, end } = event.word_timestamps!;
        timings.push({ word, start: start[i], end: end[i] });
      });
    }
    if (!done) throw new CartesiaError('Cartesia TTS stopped before the end');
    const pcm = Buffer.concat(sound);
    if (pcm.length === 0) throw new CartesiaError('Cartesia TTS returned empty audio');
    return {
      audioBuffer: pcmToWav(pcm, output.sample_rate, 1),
      contentType: 'audio/wav',
      model,
      timings: timings.length > 0 ? timings : null,
    };
  },

  /** Voices the key can use, its own first. Capped at 500. */
  async listVoices(apiKey: string): Promise<CartesiaVoice[]> {
    const voices: CartesiaVoice[] = [];
    let after: string | null = null;
    for (let page = 0; page < VOICES_MAX_PAGES; page++) {
      const query = new URLSearchParams({ limit: String(VOICES_PAGE_SIZE) });
      if (after) query.set('starting_after', after);
      const res = await request('voices', `${CARTESIA_API_URL}/voices?${query}`, {
        headers: headers(apiKey),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res.json()) as {
        data?: RawVoice[];
        has_more?: boolean;
        next_page?: string | null;
      };
      for (const v of body.data ?? []) {
        if (v.status === 'archived') continue;
        voices.push({
          id: v.id,
          name: v.name || v.id,
          description: v.description ?? null,
          gender: GENDERS[v.gender ?? ''] ?? null,
          isOwner: v.is_owner === true,
        });
      }
      after = body.next_page ?? null;
      if (!body.has_more || !after) break;
    }
    return voices.sort((a, b) => Number(b.isOwner) - Number(a.isOwner));
  },

  /** Instant clone, saved privately to the key's Cartesia account. */
  async cloneVoice(opts: {
    apiKey: string;
    clip: Buffer;
    mimeType: string;
    name: string;
    description?: string;
    language: string;
  }): Promise<{ id: string; name: string }> {
    const form = new FormData();
    form.append('clip', audioBlob(opts.clip, opts.mimeType), fileName('clip', opts.mimeType));
    form.append('name', opts.name);
    form.append('language', opts.language);
    if (opts.description) form.append('description', opts.description);
    form.append('access', 'private');
    const res = await request('voice clone', `${CARTESIA_API_URL}/voices/clone`, {
      method: 'POST',
      headers: headers(opts.apiKey),
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json()) as { id?: string; name?: string };
    if (!body.id) throw new CartesiaError('Cartesia returned no voice id for the clone');
    return { id: body.id, name: body.name ?? opts.name };
  },

  /** Accents a voice can be moved into. */
  async listAccents(apiKey: string): Promise<CartesiaAccent[]> {
    const res = await request('accents', `${CARTESIA_API_URL}/accents?is_localizable=true`, {
      headers: headers(apiKey),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as { accents?: CartesiaAccent[] };
    return (body.accents ?? []).map(({ id, name, language, locale }) => ({
      id,
      name,
      language,
      locale,
    }));
  },

  /** Makes a new private voice: the same speaker with another accent. */
  async localizeVoice(opts: {
    apiKey: string;
    voiceId: string;
    accent: string;
    name: string;
  }): Promise<{ id: string; name: string }> {
    const res = await request('accent', `${CARTESIA_API_URL}/voices/localize`, {
      method: 'POST',
      headers: { ...headers(opts.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        voice_id: opts.voiceId,
        accent: opts.accent,
        name: opts.name,
        access: 'private',
      }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json()) as { id?: string; name?: string };
    if (!body.id) throw new CartesiaError('Cartesia returned no voice id for the accent');
    return { id: body.id, name: body.name ?? opts.name };
  },

  /** Speech that fits between two clips. Returns WAV, 44.1 kHz. */
  async infill(opts: {
    apiKey: string;
    voiceId: string;
    language: string;
    text: string;
    left?: Buffer;
    right?: Buffer;
  }): Promise<Buffer> {
    const form = new FormData();
    if (opts.left) form.append('left_audio', audioBlob(opts.left, 'audio/wav'), 'left.wav');
    if (opts.right) form.append('right_audio', audioBlob(opts.right, 'audio/wav'), 'right.wav');
    form.append('model_id', INFILL_MODEL);
    form.append('language', opts.language);
    form.append('transcript', opts.text);
    form.append('voice_id', opts.voiceId);
    form.append('output_format[container]', 'wav');
    form.append('output_format[sample_rate]', '44100');
    form.append('output_format[encoding]', 'pcm_s16le');
    const res = await request('infill', `${CARTESIA_API_URL}/infill/bytes`, {
      method: 'POST',
      headers: headers(opts.apiKey),
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    const audio = Buffer.from(await res.arrayBuffer());
    if (audio.length === 0) throw new CartesiaError('Cartesia infill returned empty audio');
    return audio;
  },

  async transcribe(opts: {
    apiKey: string;
    audio: Buffer;
    mimeType: string;
    language?: string;
  }): Promise<CartesiaTranscript> {
    const form = new FormData();
    form.append('file', audioBlob(opts.audio, opts.mimeType), fileName('audio', opts.mimeType));
    form.append('model', STT_MODEL);
    form.append('language', opts.language ?? 'en');
    form.append('timestamp_granularities[]', 'word');
    const res = await request('transcription', `${CARTESIA_API_URL}/stt`, {
      method: 'POST',
      headers: headers(opts.apiKey),
      body: form,
      signal: AbortSignal.timeout(300_000),
    });
    const body = (await res.json()) as {
      text?: string;
      language?: string | null;
      duration?: number | null;
      words?: CartesiaTranscript['words'] | null;
    };
    return {
      text: (body.text ?? '').trim(),
      language: body.language ?? null,
      durationSec: body.duration ?? 0,
      words: body.words ?? [],
    };
  },
};
