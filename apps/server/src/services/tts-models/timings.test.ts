import { afterEach, expect, it, vi } from 'vitest';
import { elevenLabsService } from '../elevenlabs';
import { wordsFromCharacters } from './timings';

afterEach(() => vi.unstubAllGlobals());

const alignment = {
  characters: [...'Hi, you'],
  character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6],
  character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7],
};
const words = [
  { word: 'Hi,', start: 0, end: 0.3 },
  { word: 'you', start: 0.4, end: 0.7 },
];

it('joins timed characters into words', () => {
  expect(wordsFromCharacters(alignment)).toEqual(words);
  expect(wordsFromCharacters(null)).toBeNull();
  expect(wordsFromCharacters({ ...alignment, character_end_times_seconds: [1] })).toBeNull();
});

it('asks ElevenLabs for timed speech', async () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ audio_base64: Buffer.from('mp3').toString('base64'), alignment })
  );
  vi.stubGlobal('fetch', fetchMock);
  const out = await elevenLabsService.textToSpeechTimed({
    apiKey: 'k',
    text: 'Hi, you',
    voiceId: 'v1',
  });
  expect(fetchMock.mock.calls[0][0]).toContain('/text-to-speech/v1/with-timestamps?');
  expect(out.audioBuffer.toString()).toBe('mp3');
  expect(out).toMatchObject({ contentType: 'audio/mpeg', timings: words });
});
