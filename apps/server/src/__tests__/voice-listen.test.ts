/** One clip, every speech provider: who is asked, with whose key, and in what shape. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  keys: new Set<string>(),
  cartesia: false,
  deepgram: vi.fn(async (_: unknown) => ({ text: 'hello', durationSec: 1, model: 'nova-3' })),
  fal: vi.fn(async (_: unknown) => ({ status: 'completed', text: 'hello', segments: [] })),
}));
vi.mock('../lib/byok', () => ({
  resolveProviderKey: async (_: string, p: string) => (h.keys.has(p) ? `key-${p}` : undefined),
}));
vi.mock('../services/provider-keys', async (original) => ({
  ...(await original<object>()),
  getByokProviderSet: async () => h.keys,
}));
vi.mock('../services/cartesia-features', async (original) => ({
  ...(await original<object>()),
  getCartesiaFeatures: async () => ({ captions: h.cartesia }),
}));
vi.mock('../services/credits', async (original) => ({
  ...(await original<object>()),
  withReservation: async (_: unknown, run: () => Promise<{ result: unknown }>) =>
    (await run()).result,
}));
vi.mock('../services/deepgram', async (original) => ({
  ...(await original<object>()),
  deepgramClient: { listen: h.deepgram },
}));
vi.mock('../services/transcription', () => ({ transcriptionService: { transcribe: h.fal } }));

import { hear, listenOptions, MAX_CLIP_BYTES } from '../services/voice-listen';

const clip = { userId: 'u', audio: Buffer.from('sound'), mimeType: 'audio/webm' };
const calls: Array<{ url: string; init: RequestInit }> = [];
beforeEach(() => {
  h.keys = new Set();
  h.cartesia = false;
  calls.length = 0;
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return Response.json({
      text: ' hello ',
      // AssemblyAI
      id: 't1',
      status: 'completed',
      upload_url: 'https://cdn.assemblyai.com/upload/1',
      // Gemini
      candidates: [
        { content: { parts: [{ text: '{"segments":[{"start":0,"end":1,"text":"hello"}]}' }] } },
      ],
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

it('lists every provider, and marks the ones this user has a key for', async () => {
  h.keys = new Set(['openai']);
  const options = await listenOptions('u');
  expect(options.map((o) => o.provider)).toEqual([
    'deepgram',
    'groq',
    'elevenlabs',
    'openai',
    'google',
    'fal',
    'assemblyai',
  ]);
  expect(options.filter((o) => o.usable).map((o) => o.provider)).toEqual(['openai']);
  h.cartesia = true;
  expect((await listenOptions('u')).map((o) => o.provider)).toContain('cartesia');
});

it.each(['deepgram', 'groq', 'elevenlabs', 'openai', 'cartesia', 'google', 'fal', 'assemblyai'])(
  'hears through %s with the user’s own key',
  async (provider) => {
    h.keys = new Set([provider]);
    h.cartesia = true;
    expect(await hear(clip)).toMatchObject({ text: 'hello', provider });
    if (provider === 'fal') {
      expect(h.fal.mock.calls[0][0]).toMatchObject({
        apiKey: 'key-fal',
        audioUrl: `data:audio/webm;base64,${clip.audio.toString('base64')}`,
      });
    } else if (provider === 'deepgram') {
      expect(h.deepgram.mock.calls[0][0]).toMatchObject({
        apiKey: 'key-deepgram',
        audioBuffer: clip.audio,
      });
    } else {
      expect(JSON.stringify(calls[0].init.headers)).toContain(`key-${provider}`);
    }
    if (['groq', 'elevenlabs', 'openai'].includes(provider)) {
      expect(((calls[0].init.body as FormData).get('file') as File).name).toBe('audio.webm');
    }
    if (provider === 'openai') {
      expect((calls[0].init.body as FormData).get('response_format')).toBe('json');
    }
  }
);

it('explains what is missing, and refuses clips that are too long', async () => {
  await expect(hear(clip)).rejects.toThrow(/add a key/i);
  await expect(hear({ ...clip, modelId: 'scribe-v2-elevenlabs' })).rejects.toThrow(/your own key/);
  await expect(hear({ ...clip, modelId: 'nope' })).rejects.toThrow(/not available/);
  await expect(hear({ ...clip, audio: Buffer.alloc(MAX_CLIP_BYTES + 1) })).rejects.toThrow(/long/);
  expect(calls).toHaveLength(0);
});
