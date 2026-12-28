/** One clip, every speech provider: who is asked, with whose key, and in what shape. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  keys: new Set<string>(),
  cartesia: false,
  deepgram: vi.fn(async (_: unknown) => ({ text: 'hello', durationSec: 1, model: 'nova-3' })),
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
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

it('lists only the NPC voice providers, and marks the ones this user has a key for', async () => {
  h.keys = new Set(['openai', 'elevenlabs']);
  const options = await listenOptions('u');
  expect(options.map((o) => o.provider)).toEqual(['deepgram', 'elevenlabs']);
  expect(options.filter((o) => o.usable).map((o) => o.provider)).toEqual(['elevenlabs']);
  h.cartesia = true;
  expect((await listenOptions('u')).map((o) => o.provider)).toContain('cartesia');
});

it.each(['deepgram', 'elevenlabs', 'cartesia'])(
  'hears through %s with the user’s own key',
  async (provider) => {
    h.keys = new Set([provider]);
    h.cartesia = true;
    expect(await hear(clip)).toMatchObject({ text: 'hello', provider });
    if (provider === 'deepgram') {
      expect(h.deepgram.mock.calls[0][0]).toMatchObject({
        apiKey: 'key-deepgram',
        audioBuffer: clip.audio,
      });
    } else {
      expect(JSON.stringify(calls[0].init.headers)).toContain(`key-${provider}`);
    }
    if (provider === 'elevenlabs') {
      expect(((calls[0].init.body as FormData).get('file') as File).name).toBe('audio.webm');
    }
  }
);

it('explains what is missing, and refuses clips that are too long', async () => {
  // A key for another provider doesn't count.
  h.keys = new Set(['openai']);
  await expect(hear(clip)).rejects.toThrow(/add a Deepgram/);
  await expect(hear({ ...clip, modelId: 'gpt-4o-mini-transcribe-openai' })).rejects.toThrow(
    /not available/
  );
  await expect(hear({ ...clip, modelId: 'scribe-v2-elevenlabs' })).rejects.toThrow(/your own key/);
  await expect(hear({ ...clip, modelId: 'nope' })).rejects.toThrow(/not available/);
  await expect(hear({ ...clip, audio: Buffer.alloc(MAX_CLIP_BYTES + 1) })).rejects.toThrow(/long/);
  expect(calls).toHaveLength(0);
});
