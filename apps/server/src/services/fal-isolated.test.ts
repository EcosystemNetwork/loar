/**
 * Concurrent BYOK fal calls must keep each caller's key on that call's
 * Authorization header. A process-global fal.config would mix them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { falSubscribe } from './fal-isolated';

describe('falSubscribe isolates credentials per call', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
        if (init?.method === 'POST') {
          const id = auth.includes('key-a') ? 'req-a' : 'req-b';
          return new Response(
            JSON.stringify({
              request_id: id,
              status_url: `https://queue.fal.run/fal-ai/whisper/requests/${id}/status`,
              response_url: `https://queue.fal.run/fal-ai/whisper/requests/${id}`,
            }),
            { status: 200 }
          );
        }
        if (url.includes('/status')) {
          return new Response(JSON.stringify({ status: 'COMPLETED' }), { status: 200 });
        }
        return new Response(JSON.stringify({ text: auth }), { status: 200 });
      })
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllGlobals();
  });

  it('keeps overlapping users on their own keys', async () => {
    const [a, b] = await Promise.all([
      falSubscribe('key-a', 'fal-ai/whisper', { input: { audio_url: 'https://a' } }),
      falSubscribe('key-b', 'fal-ai/whisper', { input: { audio_url: 'https://b' } }),
    ]);
    expect(a.data).toEqual({ text: 'Key key-a' });
    expect(b.data).toEqual({ text: 'Key key-b' });

    const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const keysByRequest = new Map<string, Set<string>>();
    for (const [url, init] of calls) {
      const auth = (init?.headers as Record<string, string>).Authorization;
      const id =
        String(url).includes('req-a') || String(url).endsWith('/fal-ai/whisper') ? auth : auth;
      const bucket = keysByRequest.get(auth) ?? new Set<string>();
      bucket.add(String(url));
      keysByRequest.set(auth, bucket);
      void id;
    }
    expect([...keysByRequest.keys()].sort()).toEqual(['Key key-a', 'Key key-b']);
    for (const urls of keysByRequest.values()) {
      const joined = [...urls].join(' ');
      expect(joined.includes('req-a') && joined.includes('req-b')).toBe(false);
    }
  });

  it('refuses to call FAL without a caller key', async () => {
    await expect(falSubscribe(undefined, 'fal-ai/whisper', { input: {} })).rejects.toThrow(
      /fal.ai API key/
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
