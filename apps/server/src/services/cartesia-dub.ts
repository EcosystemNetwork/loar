/**
 * Builds a dubbed voice track from timed captions: joins captions into spoken
 * phrases, speaks each one, and lays them on a silent track at their original
 * times. A phrase that runs long pushes the next one back rather than overlapping.
 */
import type { CaptionSegment } from '../lib/captions-format';
import { pcmToWav } from '../lib/wav';

export const DUB_SAMPLE_RATE = 24_000;
const BYTES_PER_SECOND = DUB_SAMPLE_RATE * 2;
/** Matches the free Cartesia plan's limit of two requests at once. */
const CONCURRENCY = 2;
const MAX_PHRASE_CHARS = 300;
const MAX_JOIN_GAP_SEC = 0.6;
const MAX_CATCH_UP_SPEED = 1.3;

export interface DubPhrase {
  start: number;
  end: number;
  speaker: string | null;
  source: string;
  text: string;
}

/** `translated` must line up one-to-one with `source`. */
export function toPhrases(source: CaptionSegment[], translated: CaptionSegment[]): DubPhrase[] {
  const phrases: DubPhrase[] = [];
  source.forEach((seg, i) => {
    const text = translated[i]?.text.trim();
    if (!text) return;
    const speaker = seg.speaker ?? null;
    const last = phrases[phrases.length - 1];
    if (
      last &&
      last.speaker === speaker &&
      seg.start - last.end <= MAX_JOIN_GAP_SEC &&
      last.text.length + text.length < MAX_PHRASE_CHARS
    ) {
      last.end = seg.end;
      last.text += ` ${text}`;
      last.source += ` ${seg.text}`;
    } else {
      phrases.push({ start: seg.start, end: seg.end, speaker, source: seg.text, text });
    }
  });
  return phrases;
}

/**
 * Speak faster when the translation is longer than the original line. Only when
 * both use an alphabet: character counts don't compare with Chinese or Japanese.
 */
export function phraseSpeed(phrase: DubPhrase): number {
  const dense =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
  if (dense.test(phrase.text) || dense.test(phrase.source)) return 1;
  const ratio = phrase.text.length / Math.max(1, phrase.source.length);
  return Math.min(MAX_CATCH_UP_SPEED, Math.max(1, Math.round(ratio * 100) / 100));
}

/** Mix-free layout: every clip starts at its time, or when the previous one ends. */
export function layOut(clips: Array<{ start: number; pcm: Buffer }>, minSeconds = 0): Buffer {
  const parts: Buffer[] = [];
  let length = 0;
  const padTo = (bytes: number) => {
    if (bytes > length) {
      parts.push(Buffer.alloc(bytes - length));
      length = bytes;
    }
  };
  // Whole 16-bit samples only, or everything after an odd byte is noise.
  const toBytes = (seconds: number) => Math.round(seconds * DUB_SAMPLE_RATE) * 2;
  for (const { start, pcm } of clips) {
    padTo(toBytes(start));
    const whole = pcm.subarray(0, pcm.length - (pcm.length % 2));
    parts.push(whole);
    length += whole.length;
  }
  padTo(toBytes(minSeconds));
  return Buffer.concat(parts);
}

export async function buildDubTrack(opts: {
  phrases: DubPhrase[];
  durationSec: number;
  /** Returns 24 kHz mono 16-bit PCM. */
  speak: (phrase: DubPhrase, speed: number) => Promise<Buffer>;
}): Promise<{ wav: Buffer; seconds: number }> {
  const clips = new Array<{ start: number; pcm: Buffer }>(opts.phrases.length);
  let next = 0;
  const worker = async () => {
    while (next < opts.phrases.length) {
      const i = next++;
      const phrase = opts.phrases[i];
      clips[i] = { start: phrase.start, pcm: await opts.speak(phrase, phraseSpeed(phrase)) };
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const pcm = layOut(clips, opts.durationSec);
  return { wav: pcmToWav(pcm, DUB_SAMPLE_RATE, 1), seconds: pcm.length / BYTES_PER_SECOND };
}
