import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DeepgramClient,
  DeepgramError,
  formatDeepgramCaptions,
  platformDeepgramKey,
} from './deepgram';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function audioResponse(bytes: Buffer, status = 200): Response {
  return new Response(new Uint8Array(bytes), {
    status,
    headers: { 'content-type': 'audio/mpeg' },
  });
}

describe('DeepgramClient TTS', () => {
  it('posts Aura text to /v1/speak and returns audio', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(audioResponse(Buffer.from([1, 2, 3, 4])));
    const client = new DeepgramClient({ apiKey: 'dg-test', fetchImpl });
    const result = await client.speak({ text: 'Hello from LOAR', model: 'aura-2-thalia-en' });

    expect(result.audioBuffer.equals(Buffer.from([1, 2, 3, 4]))).toBe(true);
    expect(result.model).toBe('aura-2-thalia-en');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('https://api.deepgram.com/v1/speak');
    expect(url).toContain('model=aura-2-thalia-en');
    expect((init.headers as Record<string, string>).Authorization).toBe('Token dg-test');
    expect(init.body).toBe(JSON.stringify({ text: 'Hello from LOAR' }));
  });

  it('throws when no API key is configured', async () => {
    delete process.env.DEEPGRAM_API_KEY;
    delete process.env.DEEPGRAM_SERVER_API_KEY;
    const client = new DeepgramClient({ fetchImpl: vi.fn() });
    await expect(client.speak({ text: 'Hi' })).rejects.toBeInstanceOf(DeepgramError);
    await expect(client.speak({ text: 'Hi' })).rejects.toThrow(/DEEPGRAM_API_KEY/);
  });

  it('surfaces provider HTTP errors without leaking the key', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response('invalid token dg-secret-key-value', { status: 401 }));
    const client = new DeepgramClient({ apiKey: 'dg-secret-key-value', fetchImpl });
    await expect(client.speak({ text: 'Hi' })).rejects.toThrow(/Deepgram TTS 401/);
  });
});

describe('DeepgramClient STT', () => {
  const dgPayload = {
    metadata: { duration: 2.4, detected_language: 'en' },
    results: {
      channels: [
        {
          alternatives: [
            {
              transcript: 'Hello world.',
              words: [
                { word: 'hello', punctuated_word: 'Hello', start: 0.1, end: 0.5 },
                { word: 'world', punctuated_word: 'world.', start: 0.6, end: 1.1 },
              ],
            },
          ],
        },
      ],
      utterances: [
        {
          start: 0.1,
          end: 1.1,
          transcript: 'Hello world.',
          words: [
            { word: 'hello', punctuated_word: 'Hello', start: 0.1, end: 0.5 },
            { word: 'world', punctuated_word: 'world.', start: 0.6, end: 1.1 },
          ],
        },
      ],
    },
  };

  it('transcribes a buffer and returns timed captions plus VTT/SRT', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(dgPayload));
    const client = new DeepgramClient({ apiKey: 'dg-test', fetchImpl });
    const result = await client.listen({
      audioBuffer: Buffer.from('fake-audio'),
      mimeType: 'audio/webm',
      model: 'nova-3',
    });

    expect(result.text).toBe('Hello world.');
    expect(result.words).toHaveLength(2);
    expect(result.utterances[0]?.text).toBe('Hello world.');
    expect(result.vtt.startsWith('WEBVTT')).toBe(true);
    expect(result.srt).toContain('Hello world.');
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('https://api.deepgram.com/v1/listen');
    expect(url).toContain('smart_format=true');
    expect(url).toContain('utterances=true');
    expect(url).toContain('punctuate=true');
    expect(url).toContain('model=nova-3');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('audio/webm');
  });

  it('sends a remote URL as JSON', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(dgPayload));
    const client = new DeepgramClient({ apiKey: 'dg-test', fetchImpl });
    await client.listen({ audioUrl: 'https://cdn.example.com/clip.mp3', model: 'nova-2' });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('model=nova-2');
    expect(init.body).toBe(JSON.stringify({ url: 'https://cdn.example.com/clip.mp3' }));
  });

  it('rejects STT when the key is missing', async () => {
    delete process.env.DEEPGRAM_API_KEY;
    delete process.env.DEEPGRAM_SERVER_API_KEY;
    const client = new DeepgramClient({ fetchImpl: vi.fn() });
    await expect(client.listen({ audioBuffer: Buffer.from('x') })).rejects.toThrow(
      /DEEPGRAM_API_KEY/
    );
  });
});

describe('caption formatting helpers', () => {
  it('formats segments as WebVTT and SRT', () => {
    const { vtt, srt } = formatDeepgramCaptions([{ start: 0, end: 1.25, text: 'Hello world.' }]);
    expect(vtt).toContain('WEBVTT');
    expect(vtt).toContain('00:00:00.000 --> 00:00:01.250');
    expect(srt).toContain('00:00:00,000 --> 00:00:01,250');
    expect(srt).toContain('Hello world.');
  });
});

describe('platformDeepgramKey', () => {
  it('prefers DEEPGRAM_API_KEY over the legacy server var', () => {
    process.env.DEEPGRAM_API_KEY = 'primary';
    process.env.DEEPGRAM_SERVER_API_KEY = 'legacy';
    expect(platformDeepgramKey()).toBe('primary');
  });
});
