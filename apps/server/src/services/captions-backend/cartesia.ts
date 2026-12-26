/** Cartesia Ink transcription: word timings, no speaker labels. */
import type { CaptionSegment } from '../../lib/captions-format';
import { readResponseCapped, safeFetch } from '../../lib/url-validator';
import { cartesiaService, type CartesiaTranscript } from '../cartesia';
import type { CaptionBackend } from './types';

const MAX_WORDS_PER_CAPTION = 14;
const MAX_BYTES = 100 * 1024 * 1024;

export function wordsToSegments(words: CartesiaTranscript['words']): CaptionSegment[] {
  const out: CaptionSegment[] = [];
  let line: CartesiaTranscript['words'] = [];
  const flush = () => {
    if (line.length === 0) return;
    out.push({
      start: line[0].start,
      end: line[line.length - 1].end,
      text: line.map((w) => w.word.trim()).join(' '),
      speaker: null,
      words: line.map((w) => ({ start: w.start, end: w.end, text: w.word.trim() })),
    });
    line = [];
  };
  for (const w of words) {
    line.push(w);
    if (line.length >= MAX_WORDS_PER_CAPTION || /[.!?…。！？]$/.test(w.word.trim())) flush();
  }
  flush();
  return out;
}

export const cartesiaInkBackend: CaptionBackend = {
  modelId: 'ink-whisper-cartesia',
  provider: 'cartesia',
  async transcribe(input) {
    try {
      const res = await safeFetch(input.audioUrl, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Audio fetch failed (${res.status})`);
      const audio = await readResponseCapped(res, MAX_BYTES);
      const heard = await cartesiaService.transcribe({
        apiKey: input.apiKey,
        audio,
        mimeType: res.headers.get('content-type') ?? 'audio/mpeg',
        language: input.language,
      });
      const segments =
        heard.words.length > 0
          ? wordsToSegments(heard.words)
          : heard.text
            ? [{ start: 0, end: heard.durationSec, text: heard.text, speaker: null }]
            : [];
      return {
        status: 'completed',
        text: heard.text,
        segments,
        language: heard.language ?? undefined,
        hasWordTimings: heard.words.length > 0,
        hasSpeakers: false,
      };
    } catch (err) {
      return {
        status: 'failed',
        hasWordTimings: false,
        hasSpeakers: false,
        error: err instanceof Error ? err.message : 'Cartesia transcription failed',
      };
    }
  },
};
