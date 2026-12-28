/** ElevenLabs Scribe transcription: word timings, optional speaker labels. */
import { redactSecrets } from '../../lib/redact-secrets';
import { audioFileName, openAudio } from './audio';
import { wordsToSegments } from './cartesia';
import type { CaptionBackend } from './types';

interface ScribeResponse {
  text?: string;
  language_code?: string;
  words?: Array<{ text: string; type: string; start?: number | null; end?: number | null }>;
}

export const elevenLabsScribeBackend: CaptionBackend = {
  modelId: 'scribe-v2-elevenlabs',
  provider: 'elevenlabs',
  async transcribe(input) {
    try {
      const audio = await openAudio(input);
      if (!audio.ok) throw new Error(`Audio fetch failed (${audio.status})`);
      const mimeType = audio.headers.get('content-type') ?? 'audio/mpeg';
      const form = new FormData();
      form.append(
        'file',
        new Blob([await audio.arrayBuffer()], { type: mimeType }),
        audioFileName(mimeType)
      );
      form.append('model_id', 'scribe_v2');
      form.append('tag_audio_events', 'false');
      if (input.language) form.append('language_code', input.language);
      const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': input.apiKey },
        body: form,
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(
          `ElevenLabs rejected (${res.status}): ${redactSecrets(text).slice(0, 200)}`
        );
      }
      const heard = (await res.json()) as ScribeResponse;
      const words = (heard.words ?? []).flatMap((w) =>
        w.type === 'word' && w.start != null && w.end != null
          ? [{ word: w.text, start: w.start, end: w.end }]
          : []
      );
      return {
        status: 'completed',
        text: heard.text,
        segments: wordsToSegments(words),
        language: heard.language_code,
        hasWordTimings: words.length > 0,
        hasSpeakers: false,
      };
    } catch (err) {
      return {
        status: 'failed',
        hasWordTimings: false,
        hasSpeakers: false,
        error: err instanceof Error ? err.message : 'ElevenLabs transcription failed',
      };
    }
  },
};
