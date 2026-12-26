/**
 * Runs Cartesia dub jobs in the background: translate the captions, speak them on
 * the original timing, upload one audio track per language. Progress is written to
 * `multilingualDubs`, which the client polls through `multilingualDub.status`.
 */
import type { CaptionSegment } from '../lib/captions-format';
import { db } from '../lib/firebase';
import { cartesiaService } from './cartesia';
import { buildDubTrack, toPhrases } from './cartesia-dub';
import { supportedTranslationLanguages, translateCaptions } from './caption-translate';
import { withReservation } from './credits';
import { getStorageManager } from './storage';
import { getTtsModelById } from './tts-models';
import { quoteVoiceTtsCredits, type VoiceRoute } from './voice-provider';

/** Dub language → the caption translator's code for it. */
const TRANSLATION_CODES: Record<string, string> = { zh: 'zh-CN' };

export const CARTESIA_DUB_LANGS = [
  'en',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'ja',
  'ko',
  'zh',
  'ar',
  'hi',
  'ru',
  'nl',
  'pl',
  'tr',
  'sv',
] as const;
export type CartesiaDubLang = (typeof CARTESIA_DUB_LANGS)[number];

export const MAX_DUB_SECONDS = 10 * 60;
export const MAX_DUB_CHARS = 10_000;
/** A job that hasn't moved for this long lost its server (e.g. a deploy). */
export const DUB_STALE_MS = 30 * 60 * 1000;

export interface CartesiaDubJob {
  id: string;
  lang: CartesiaDubLang;
}

export interface CartesiaDubInput {
  userId: string;
  jobs: CartesiaDubJob[];
  segments: CaptionSegment[];
  sourceLang: string;
  durationSec: number;
  route: VoiceRoute;
  googleKey: string;
  voiceId: string;
  /** Voice per caption speaker label; anyone not listed uses `voiceId`. */
  speakerVoices: Record<string, string>;
}

export function translationCode(lang: string): string {
  const code = TRANSLATION_CODES[lang] ?? lang;
  if (!supportedTranslationLanguages().includes(code)) {
    throw new Error(`Captions can't be translated to ${lang} yet`);
  }
  return code;
}

const jobRef = (id: string) => db.collection('multilingualDubs').doc(id);

/** One language at a time, to stay inside the account's "requests at once" limit. */
export async function runCartesiaDubs(input: CartesiaDubInput): Promise<void> {
  for (let i = 0; i < input.jobs.length; i++) {
    const job = input.jobs[i];
    try {
      // Touch the waiting jobs too, so a long queue doesn't look stuck.
      await Promise.all(
        input.jobs.slice(i).map((j) => jobRef(j.id).update({ updatedAt: new Date() }))
      );
      const done = await dubOne(input, job);
      await jobRef(job.id).update({ status: 'complete', ...done, updatedAt: new Date() });
    } catch (err) {
      const failureReason = err instanceof Error ? err.message : 'Dub failed';
      // `update` also fails when the user deleted the job; nothing left to report to.
      await jobRef(job.id)
        .update({ status: 'failed', failureReason, updatedAt: new Date() })
        .catch((e) => console.warn(`[cartesia-dub] could not mark ${job.id} failed:`, e));
    }
  }
}

async function dubOne(
  input: CartesiaDubInput,
  job: CartesiaDubJob
): Promise<{ outputAudioUrl: string; creditsCharged: number }> {
  const translated = await translateCaptions({
    segments: input.segments,
    sourceLanguage: input.sourceLang,
    targetLanguage: translationCode(job.lang),
    apiKey: input.googleKey,
  });
  // Untranslated lines come back marked in the text and would be read out loud.
  if (translated.fallback > 0) {
    throw new Error('Some lines could not be translated. Try again.');
  }
  const phrases = toPhrases(input.segments, translated.segments);
  const chars = phrases.reduce((n, p) => n + p.text.length, 0);
  if (chars === 0) throw new Error('There is nothing to say in these captions.');
  const credits = quoteVoiceTtsCredits('cartesia', chars);

  const url = await withReservation(
    {
      userId: input.userId,
      modelId: input.route.modelId,
      provider: 'cartesia',
      estimatedCredits: credits,
      creditsPayable: true,
      byok: input.route.byok,
      meta: { generationId: job.id, targetLang: job.lang, feature: 'dub' },
    },
    async () => {
      const { wav } = await buildDubTrack({
        phrases,
        durationSec: input.durationSec,
        speak: async (phrase, speed) => {
          const result = await cartesiaService.textToSpeech({
            apiKey: input.route.apiKey,
            text: phrase.text,
            voiceId: (phrase.speaker && input.speakerVoices[phrase.speaker]) || input.voiceId,
            model: getTtsModelById(input.route.modelId)?.providerModelId,
            language: job.lang,
            format: 'pcm',
            ...(speed !== 1 ? { speed } : {}),
          });
          return result.audioBuffer;
        },
      });
      const manifest = await getStorageManager().upload(
        wav,
        `dubs/${input.userId}/${job.id}.wav`,
        'audio/wav'
      );
      const uploaded = manifest.uploads[0]?.url;
      if (!uploaded) throw new Error('The dub could not be saved');
      return { result: uploaded };
    }
  );
  return { outputAudioUrl: url, creditsCharged: input.route.byok ? 0 : credits };
}
