import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let byokKey: string | undefined;
vi.mock('../lib/byok', () => ({ resolveProviderKey: vi.fn(async () => byokKey) }));

import { cartesiaConfig } from '../__tests__/cartesia-on';
let config: Record<string, unknown> = {};
vi.mock('./platformConfig', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./platformConfig')>()),
  getPlatformConfig: vi.fn(async () => config),
}));

import { cartesiaService, CARTESIA_VERSION } from './cartesia';
import { PROVIDER_REGISTRY } from './provider-keys/registry';
import { NoKeyAvailableError } from './provider-keys/types';
import { dispatchTts } from './tts-models';
import { quoteVoiceTtsCredits, resolveVoiceRoute, synthesizeWithRoute } from './voice-provider';

const VOICE = 'db6b0ed5-d5d3-463d-ae85-518a07d3c2b4';
const fetchMock = vi.fn();
const audio = () => new Response(Buffer.from('ID3-audio'), { status: 200 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const sentBody = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);

beforeEach(() => {
  byokKey = 'sk_car_user';
  config = cartesiaConfig();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('cartesiaService', () => {
  it('sends the documented TTS request', async () => {
    fetchMock.mockResolvedValue(audio());
    const out = await cartesiaService.textToSpeech({
      apiKey: 'sk_car_user',
      text: 'Hello',
      voiceId: VOICE,
      language: 'en',
      speed: 4,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.cartesia.ai/tts/bytes');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer sk_car_user',
      'Cartesia-Version': CARTESIA_VERSION,
    });
    expect(sentBody()).toEqual({
      model_id: 'sonic-3.6',
      transcript: 'Hello',
      voice: { id: VOICE },
      output_format: { container: 'mp3', sample_rate: 44100, bit_rate: 128000 },
      language: 'en',
      generation_config: { speed: 1.5 },
    });
    expect(out.contentType).toBe('audio/mpeg');
    expect(out.audioBuffer.toString()).toBe('ID3-audio');
  });

  it('reads sound and word timings from the event stream', async () => {
    const events = [
      { type: 'chunk', data: Buffer.from([1, 0]).toString('base64'), done: false },
      { type: 'timestamps', word_timestamps: { words: ['Hello'], start: [0], end: [0.4] } },
      { type: 'chunk', data: Buffer.from([2, 0]).toString('base64'), done: false },
      { type: 'timestamps', word_timestamps: { words: ['there.'], start: [0.5], end: [0.9] } },
    ];
    const stream = (all: object[]) =>
      new Response(all.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
    const say = () =>
      cartesiaService.textToSpeechTimed({ apiKey: 'k', text: 'Hello there.', voiceId: VOICE });

    fetchMock.mockResolvedValueOnce(stream([...events, { type: 'done', done: true }]));
    const out = await say();
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.cartesia.ai/tts/sse');
    expect(sentBody()).toMatchObject({
      add_timestamps: true,
      output_format: { container: 'raw', encoding: 'pcm_s16le', sample_rate: 24000 },
    });
    expect(out.contentType).toBe('audio/wav');
    expect([...out.audioBuffer.subarray(44)]).toEqual([1, 0, 2, 0]);
    expect(out.timings).toEqual([
      { word: 'Hello', start: 0, end: 0.4 },
      { word: 'there.', start: 0.5, end: 0.9 },
    ]);

    // Cut off, or refused halfway: no half sentence.
    fetchMock.mockResolvedValueOnce(stream(events));
    await expect(say()).rejects.toThrow('before the end');
    fetchMock.mockResolvedValueOnce(stream([events[0], { type: 'error', error: 'bad voice' }]));
    await expect(say()).rejects.toThrow('bad voice');
  });

  it('reports the provider error code and hides keys', async () => {
    fetchMock.mockResolvedValue(
      json({ error_code: 'quota_exceeded', message: 'no credits for sk_car_abcdefghijklmnop' }, 402)
    );
    const err = await cartesiaService
      .textToSpeech({ apiKey: 'k', text: 'Hi', voiceId: VOICE })
      .catch((e) => e);
    expect(err).toMatchObject({ status: 402, code: 'quota_exceeded' });
    expect(err.message).not.toContain('abcdefghijklmnop');
  });

  it('rejects an empty audio response', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 200 }));
    await expect(
      cartesiaService.textToSpeech({ apiKey: 'k', text: 'Hi', voiceId: VOICE })
    ).rejects.toThrow(/empty audio/);
  });

  it('follows pagination, drops archived voices and puts owned ones first', async () => {
    fetchMock
      .mockResolvedValueOnce(
        json({
          data: [
            { id: 'a', name: 'Public', gender: 'feminine', status: 'active' },
            { id: 'x', name: 'Gone', status: 'archived' },
          ],
          has_more: true,
          next_page: 'x',
        })
      )
      .mockResolvedValueOnce(
        json({ data: [{ id: 'b', name: 'My clone', is_owner: true }], has_more: false })
      );
    const voices = await cartesiaService.listVoices('k');
    expect(voices.map((v) => v.id)).toEqual(['b', 'a']);
    expect(voices[1].gender).toBe('female');
    expect(fetchMock.mock.calls[1][0]).toContain('starting_after=x');
  });
});

describe('cartesiaService voices, infill and transcription', () => {
  it('clones privately, with a file name the provider can read', async () => {
    fetchMock.mockResolvedValue(json({ id: 'clone-1', name: 'Kae' }));
    const voice = await cartesiaService.cloneVoice({
      apiKey: 'k',
      clip: Buffer.from('audio'),
      mimeType: 'audio/webm;codecs=opus',
      name: 'Kae',
      language: 'en',
    });
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(voice).toEqual({ id: 'clone-1', name: 'Kae' });
    expect(form.get('access')).toBe('private');
    expect((form.get('clip') as File).name).toBe('clip.webm');
  });

  it('asks for word timings when transcribing', async () => {
    fetchMock.mockResolvedValue(
      json({ text: ' Hi there ', duration: 1, words: [{ word: 'Hi', start: 0, end: 0.4 }] })
    );
    const out = await cartesiaService.transcribe({
      apiKey: 'k',
      audio: Buffer.from('a'),
      mimeType: 'audio/wav',
    });
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get('timestamp_granularities[]')).toBe('word');
    expect(out).toMatchObject({ text: 'Hi there', language: null, durationSec: 1 });
  });

  it('retries when the account is at its limit of requests at once', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(json({ error_code: 'concurrency_limited', message: 'busy' }, 429))
      .mockResolvedValueOnce(audio());
    const pending = cartesiaService.textToSpeech({ apiKey: 'k', text: 'Hi', voiceId: VOICE });
    await vi.runAllTimersAsync();
    expect((await pending).audioBuffer.toString()).toBe('ID3-audio');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});

describe('Cartesia key check', () => {
  it('accepts a working key and rejects a 401', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: [] })).mockResolvedValueOnce(json({}, 401));
    expect(await PROVIDER_REGISTRY.cartesia.testKey('sk_car_good')).toBe(true);
    expect(await PROVIDER_REGISTRY.cartesia.testKey('sk_car_bad')).toBe(false);
  });
});

describe('Cartesia voice route', () => {
  it("synthesizes with the user's own key", async () => {
    fetchMock.mockResolvedValue(audio());
    const route = await resolveVoiceRoute('u1', 'cartesia');
    expect(route).toMatchObject({ provider: 'cartesia', byok: true, fallback: false });
    const out = await synthesizeWithRoute({ route, text: 'Hi', voiceId: VOICE });
    expect(out.provider).toBe('cartesia');
    expect(sentBody().model_id).toBe('sonic-3.6');
  });

  it('is refused while the admin switch is off', async () => {
    config = {};
    await expect(resolveVoiceRoute('u1', 'cartesia')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never uses LOAR's key while credits are off, and asks for a key instead", async () => {
    byokKey = undefined;
    vi.stubEnv('CARTESIA_API_KEY', 'sk_car_platform');
    vi.stubEnv('CREDITS_ENABLED', 'false');
    const err = await resolveVoiceRoute('u1', 'cartesia').catch((e) => e);
    expect(err.cause).toBeInstanceOf(NoKeyAvailableError);
  });

  it("uses LOAR's key, marked as chargeable, when credits are on", async () => {
    byokKey = undefined;
    vi.stubEnv('CARTESIA_API_KEY', 'sk_car_platform');
    vi.stubEnv('CREDITS_ENABLED', 'true');
    expect(await resolveVoiceRoute('u1', 'cartesia')).toMatchObject({
      apiKey: 'sk_car_platform',
      byok: false,
    });
  });

  it('is cheaper than Pro Voice', () => {
    expect(quoteVoiceTtsCredits('cartesia', 1000)).toBeLessThan(quoteVoiceTtsCredits('pro', 1000));
  });
});

describe('dispatchTts with Cartesia', () => {
  const call = (over = {}) =>
    dispatchTts({ modelId: 'sonic-3-6-cartesia', text: 'Hi', userId: 'u1', ...over });

  it('uses the default voice, and mp3 for formats Cartesia cannot produce', async () => {
    fetchMock.mockResolvedValue(audio());
    const out = await call({ format: 'opus' });
    expect(sentBody()).toMatchObject({ voice: { id: VOICE }, output_format: { container: 'mp3' } });
    expect(out).toMatchObject({ provider: 'cartesia', contentType: 'audio/mpeg' });
  });

  it('fails cleanly without a key and on provider errors', async () => {
    fetchMock.mockResolvedValue(json({ message: 'boom' }, 500));
    await expect(call()).rejects.toMatchObject({ code: 'BAD_GATEWAY' });
    byokKey = undefined;
    await expect(call()).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

it('never speaks on LOAR’s key outside a job paid in credits', async () => {
  const { synthesizeWithRoute } = await import('./voice-provider');
  const spoke = vi.spyOn(cartesiaService, 'textToSpeech');
  const route = {
    tier: 'cartesia',
    provider: 'cartesia',
    modelId: 'sonic-3-6-cartesia',
    apiKey: 'platform',
    byok: false,
    fallback: false,
  } as const;
  await expect(synthesizeWithRoute({ route, text: 'hi', voiceId: 'v' })).rejects.toThrow(/credits/);
  expect(spoke).not.toHaveBeenCalled();
  spoke.mockRestore();
});
