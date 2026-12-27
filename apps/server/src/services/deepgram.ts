/**
 * Deepgram REST client — Aura / Aura-2 TTS and Nova-2 / Nova-3 STT.
 *
 * Uses native `fetch` against:
 *   POST https://api.deepgram.com/v1/speak
 *   POST https://api.deepgram.com/v1/listen
 *
 * Key resolution (BYOK first, then platform env):
 *   1. Caller-supplied `apiKey` (already resolved BYOK)
 *   2. `DEEPGRAM_API_KEY`
 *   3. Legacy `DEEPGRAM_SERVER_API_KEY`
 *
 * Tests inject `fetchImpl` so no live paid calls are made.
 */
import { redactSecrets } from '../lib/redact-secrets';
import { renderCaptions, type CaptionSegment, type CaptionWord } from '../lib/captions-format';

export const DEEPGRAM_SPEAK_URL = 'https://api.deepgram.com/v1/speak';
export const DEEPGRAM_LISTEN_URL = 'https://api.deepgram.com/v1/listen';

export const DEFAULT_DEEPGRAM_TTS_MODEL = 'aura-2-thalia-en';
export const DEFAULT_DEEPGRAM_STT_MODEL = 'nova-3';

export const DEEPGRAM_TTS_PRESETS = [
  'aura-2-thalia-en',
  'aura-2-andromeda-en',
  'aura-2-apollo-en',
  'aura-2-asteria-en',
  'aura-2-athena-en',
  'aura-2-orion-en',
  'aura-2-zeus-en',
  'aura-2-luna-en',
  'aura-2-helena-en',
  'aura-2-juno-en',
  'aura-asteria-en',
  'aura-luna-en',
  'aura-orion-en',
  'aura-zeus-en',
] as const;

export type DeepgramTtsModel = (typeof DEEPGRAM_TTS_PRESETS)[number] | (string & {});
export type DeepgramSttModel = 'nova-3' | 'nova-2' | 'nova-3-medical' | (string & {});

export const DEEPGRAM_AURA_VOICES: Array<{
  id: string;
  name: string;
  language: string;
  gender: 'male' | 'female' | 'neutral';
}> = [
  { id: 'aura-2-thalia-en', name: 'Thalia', language: 'en', gender: 'female' },
  { id: 'aura-2-andromeda-en', name: 'Andromeda', language: 'en', gender: 'female' },
  { id: 'aura-2-apollo-en', name: 'Apollo', language: 'en', gender: 'male' },
  { id: 'aura-2-asteria-en', name: 'Asteria', language: 'en', gender: 'female' },
  { id: 'aura-2-athena-en', name: 'Athena', language: 'en', gender: 'female' },
  { id: 'aura-2-orion-en', name: 'Orion', language: 'en', gender: 'male' },
  { id: 'aura-2-zeus-en', name: 'Zeus', language: 'en', gender: 'male' },
  { id: 'aura-2-luna-en', name: 'Luna', language: 'en', gender: 'female' },
  { id: 'aura-2-helena-en', name: 'Helena', language: 'en', gender: 'female' },
  { id: 'aura-2-juno-en', name: 'Juno', language: 'en', gender: 'female' },
  { id: 'aura-asteria-en', name: 'Asteria (Aura)', language: 'en', gender: 'female' },
  { id: 'aura-luna-en', name: 'Luna (Aura)', language: 'en', gender: 'female' },
  { id: 'aura-orion-en', name: 'Orion (Aura)', language: 'en', gender: 'male' },
];

/** Aura request cap. Longer text is chunked by the client. */
export const DEEPGRAM_TTS_MAX_CHARS = 2000;

export class DeepgramError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'DeepgramError';
    this.status = status;
  }
}

export interface DeepgramClientOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  ttsModel?: string;
  sttModel?: string;
}

export interface DeepgramTtsOptions {
  text: string;
  model?: string;
  encoding?: 'mp3' | 'linear16' | 'opus' | 'flac';
  apiKey?: string;
}

export interface DeepgramTtsResult {
  audioBuffer: Buffer;
  contentType: string;
  model: string;
}

export interface DeepgramSttOptions {
  audioUrl?: string;
  audioBuffer?: Buffer;
  mimeType?: string;
  model?: string;
  language?: string;
  diarize?: boolean;
  apiKey?: string;
}

export interface DeepgramWord {
  start: number;
  end: number;
  text: string;
  speaker?: number;
}

export interface DeepgramUtterance {
  start: number;
  end: number;
  text: string;
  speaker?: number;
  words: DeepgramWord[];
}

export interface DeepgramSttResult {
  text: string;
  words: DeepgramWord[];
  utterances: DeepgramUtterance[];
  segments: CaptionSegment[];
  language?: string;
  durationSec: number;
  vtt: string;
  srt: string;
  model: string;
}

interface DgWord {
  word: string;
  start: number;
  end: number;
  speaker?: number;
  punctuated_word?: string;
}

interface DgUtterance {
  start: number;
  end: number;
  transcript: string;
  speaker?: number;
  words?: DgWord[];
}

interface DgResponse {
  results?: {
    channels?: Array<{
      alternatives?: Array<{ transcript?: string; words?: DgWord[] }>;
    }>;
    utterances?: DgUtterance[];
    language?: string;
  };
  metadata?: { duration?: number; detected_language?: string };
  err_code?: string;
  err_msg?: string;
}

export function platformDeepgramKey(): string | undefined {
  const primary = process.env.DEEPGRAM_API_KEY?.trim();
  if (primary) return primary;
  const legacy = process.env.DEEPGRAM_SERVER_API_KEY?.trim();
  return legacy || undefined;
}

export function defaultTtsModel(): string {
  return process.env.DEEPGRAM_TTS_MODEL?.trim() || DEFAULT_DEEPGRAM_TTS_MODEL;
}

export function defaultSttModel(): string {
  return process.env.DEEPGRAM_STT_MODEL?.trim() || DEFAULT_DEEPGRAM_STT_MODEL;
}

export function isDeepgramConfigured(): boolean {
  return !!platformDeepgramKey();
}

export function auraVoiceForGender(gender?: string | null): string {
  const fallback = defaultTtsModel();
  if (gender === 'male') return 'aura-2-orion-en';
  if (gender === 'female')
    return fallback.startsWith('aura') ? fallback : DEFAULT_DEEPGRAM_TTS_MODEL;
  return fallback;
}

/** A stable Aura-2 voice per speaker, so different speakers sound different. */
export function auraVoiceForSpeaker(speaker: string, gender?: string | null): string {
  const aura2 = DEEPGRAM_AURA_VOICES.filter((v) => v.id.startsWith('aura-2-'));
  const matching = aura2.filter((v) => v.gender === gender);
  const pool = matching.length > 0 ? matching : aura2;
  let hash = 0;
  for (const ch of speaker) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return pool[hash % pool.length].id;
}

function resolveKey(override?: string): string {
  const key = override?.trim() || platformDeepgramKey();
  if (!key) {
    throw new DeepgramError(
      'Deepgram is not configured — set DEEPGRAM_API_KEY or add a Deepgram key in Settings.'
    );
  }
  return key;
}

function chunkText(text: string, maxChars = DEEPGRAM_TTS_MAX_CHARS): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return [trimmed];
  const chunks: string[] = [];
  let rest = trimmed;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars);
    if (cut < maxChars * 0.5) cut = maxChars;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function toCaptionWords(words: DgWord[]): CaptionWord[] {
  return words.map((w) => ({
    start: w.start,
    end: w.end,
    text: w.punctuated_word ?? w.word,
  }));
}

function speakerLabel(n: number | undefined): string | null {
  return typeof n === 'number' ? `SPEAKER_${String(n).padStart(2, '0')}` : null;
}

function wordsToSegments(words: DgWord[]): CaptionSegment[] {
  const out: CaptionSegment[] = [];
  let buf: DgWord[] = [];
  const flush = () => {
    if (buf.length === 0) return;
    out.push({
      start: buf[0].start,
      end: buf[buf.length - 1].end,
      text: buf.map((w) => w.punctuated_word ?? w.word).join(' '),
      speaker: speakerLabel(buf[0].speaker),
      words: toCaptionWords(buf),
    });
    buf = [];
  };
  for (const w of words) {
    buf.push(w);
    const last = w.punctuated_word ?? w.word;
    if (buf.length >= 14 || /[.!?…]$/.test(last)) flush();
  }
  flush();
  return out;
}

export function formatDeepgramCaptions(segments: CaptionSegment[]): { vtt: string; srt: string } {
  return {
    vtt: renderCaptions(segments, 'vtt'),
    srt: renderCaptions(segments, 'srt'),
  };
}

export class DeepgramClient {
  private readonly fetchImpl: typeof fetch;
  private readonly apiKey?: string;
  readonly ttsModel: string;
  readonly sttModel: string;

  constructor(opts: DeepgramClientOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.apiKey = opts.apiKey;
    this.ttsModel = opts.ttsModel ?? defaultTtsModel();
    this.sttModel = opts.sttModel ?? defaultSttModel();
  }

  isConfigured(): boolean {
    return !!(this.apiKey?.trim() || platformDeepgramKey());
  }

  async speak(opts: DeepgramTtsOptions): Promise<DeepgramTtsResult> {
    const apiKey = resolveKey(opts.apiKey ?? this.apiKey);
    const model = opts.model?.trim() || this.ttsModel;
    const encoding = opts.encoding ?? 'mp3';
    const chunks = chunkText(opts.text);
    if (chunks.length === 0 || !chunks[0]) {
      throw new DeepgramError('TTS text is empty');
    }

    const buffers: Buffer[] = [];
    let contentType = encoding === 'linear16' ? 'audio/wav' : 'audio/mpeg';

    for (const chunk of chunks) {
      const url = `${DEEPGRAM_SPEAK_URL}?model=${encodeURIComponent(model)}&encoding=${encoding}`;
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Token ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ text: chunk }),
          signal: AbortSignal.timeout(120_000),
        });
      } catch (err) {
        throw new DeepgramError(
          `Deepgram TTS request failed: ${err instanceof Error ? err.message : 'network error'}`
        );
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new DeepgramError(
          `Deepgram TTS ${res.status}: ${redactSecrets(body).slice(0, 200)}`,
          res.status
        );
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) {
        throw new DeepgramError('Deepgram TTS returned empty audio');
      }
      buffers.push(buf);
      contentType = res.headers.get('content-type') ?? contentType;
    }

    return {
      audioBuffer: Buffer.concat(buffers),
      contentType,
      model,
    };
  }

  async listen(opts: DeepgramSttOptions): Promise<DeepgramSttResult> {
    const apiKey = resolveKey(opts.apiKey ?? this.apiKey);
    const model = opts.model?.trim() || this.sttModel;
    if (!opts.audioUrl && !opts.audioBuffer) {
      throw new DeepgramError('Transcription requires an audio URL or audio buffer');
    }

    const params = new URLSearchParams();
    params.set('model', model);
    params.set('smart_format', 'true');
    params.set('utterances', 'true');
    params.set('punctuate', 'true');
    if (opts.language) params.set('language', opts.language);
    else params.set('detect_language', 'true');
    if (opts.diarize) params.set('diarize', 'true');

    const headers: Record<string, string> = {
      Authorization: `Token ${apiKey}`,
    };
    let body: BodyInit;
    if (opts.audioBuffer) {
      headers['Content-Type'] = opts.mimeType || 'audio/webm';
      body = new Uint8Array(opts.audioBuffer);
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({ url: opts.audioUrl });
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`${DEEPGRAM_LISTEN_URL}?${params.toString()}`, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(180_000),
      });
    } catch (err) {
      throw new DeepgramError(
        `Deepgram STT request failed: ${err instanceof Error ? err.message : 'network error'}`
      );
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new DeepgramError(
        `Deepgram STT ${res.status}: ${redactSecrets(text).slice(0, 200)}`,
        res.status
      );
    }

    const json = (await res.json()) as DgResponse;
    if (json.err_code) {
      throw new DeepgramError(`Deepgram error ${json.err_code}: ${json.err_msg ?? 'unknown'}`);
    }
    const alt = json.results?.channels?.[0]?.alternatives?.[0];
    if (!alt) {
      throw new DeepgramError('Deepgram returned no alternatives');
    }

    const words: DeepgramWord[] = (alt.words ?? []).map((w) => ({
      start: w.start,
      end: w.end,
      text: w.punctuated_word ?? w.word,
      speaker: w.speaker,
    }));

    const utterances: DeepgramUtterance[] = (json.results?.utterances ?? []).map((u) => ({
      start: u.start,
      end: u.end,
      text: u.transcript,
      speaker: u.speaker,
      words: (u.words ?? []).map((w) => ({
        start: w.start,
        end: w.end,
        text: w.punctuated_word ?? w.word,
        speaker: w.speaker,
      })),
    }));

    const segments: CaptionSegment[] =
      utterances.length > 0
        ? utterances.map((u) => ({
            start: u.start,
            end: u.end,
            text: u.text,
            speaker: speakerLabel(u.speaker),
            words: u.words.map((w) => ({ start: w.start, end: w.end, text: w.text })),
          }))
        : wordsToSegments(alt.words ?? []);

    const lastEnd =
      segments.length > 0
        ? segments[segments.length - 1].end
        : words.length > 0
          ? words[words.length - 1].end
          : 0;
    const durationSec = json.metadata?.duration ?? lastEnd;
    const captions = formatDeepgramCaptions(segments);

    return {
      text: alt.transcript ?? '',
      words,
      utterances,
      segments,
      language: json.results?.language ?? json.metadata?.detected_language,
      durationSec,
      vtt: captions.vtt,
      srt: captions.srt,
      model,
    };
  }
}

export const deepgramClient = new DeepgramClient();
