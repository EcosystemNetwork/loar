/**
 * Tests for this SDK. They run in the server's vitest suite (see
 * apps/server/vitest.config.ts) so they can check the SDK against the
 * server's own code: generated types, REST routes, and webhook signatures.
 */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { LoarApiError, LoarClient, parseWebhook, verifyWebhook } from '../src';
import { deriveWebhookSecret, signWebhookBody } from '../../../apps/server/src/lib/webhooks';
import { renderSdkTypes } from '../../../apps/server/src/routes/universe-api.sdk-gen';
import { renderPythonTypes } from '../../../apps/server/src/routes/universe-api.sdk-gen-python';
import { renderCSharpTypes } from '../../../apps/server/src/routes/universe-api.sdk-gen-csharp';
import {
  sandboxManifest,
  sandboxOffers,
} from '../../../apps/server/src/services/universe-api/sandbox';

// lib/webhooks reads its key at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.WEBHOOK_SIGNING_SECRET = 'sdk-test-platform-secret';
});

const KEY = 'loar_test_key';

function stub(handler: (req: Request) => Response | Promise<Response>) {
  const calls: Request[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    calls.push(req.clone());
    return handler(req);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

describe('generated SDK types', () => {
  it('match the OpenAPI document (regenerate with scripts/gen-universe-sdk-types.ts)', () => {
    const file = fileURLToPath(new URL('../src/types.gen.ts', import.meta.url));
    expect(readFileSync(file, 'utf8')).toBe(renderSdkTypes());
  });

  it('Python types match the OpenAPI document too', () => {
    const file = fileURLToPath(
      new URL('../../universe-sdk-python/loar_universe/types.py', import.meta.url)
    );
    expect(readFileSync(file, 'utf8')).toBe(renderPythonTypes());
  });

  it('C# types match the OpenAPI document too', () => {
    const file = fileURLToPath(
      new URL('../../universe-sdk-csharp/Loar.Universe/Types.g.cs', import.meta.url)
    );
    expect(readFileSync(file, 'utf8')).toBe(renderCSharpTypes());
  });

  it('C# test fixtures are real sandbox output', () => {
    const dir = '../../universe-sdk-csharp/Loar.Universe.Tests/';
    const read = (name: string) =>
      JSON.parse(readFileSync(fileURLToPath(new URL(dir + name, import.meta.url)), 'utf8'));
    const access = {
      level: 'grant' as const,
      canRead: true,
      canReadAssets: true,
      canSubmit: true,
      canManage: false,
      expiresAt: null,
    };
    expect(read('sandbox-manifest.json')).toEqual(
      JSON.parse(
        JSON.stringify(
          sandboxManifest({ access, license: null, now: new Date('2026-12-12T00:00:00Z') })
        )
      )
    );
    expect(read('sandbox-offers.json')).toEqual(JSON.parse(JSON.stringify(sandboxOffers())));
  });
});

describe('LoarClient', () => {
  it('sends the key and builds universe paths', async () => {
    const { calls, fetchImpl } = stub(() => json({ level: 'public' }));
    const loar = new LoarClient({ apiKey: KEY, baseUrl: 'https://api.test/', fetch: fetchImpl });
    await loar.universe('0xAbC/evil').access();
    expect(calls[0].url).toBe('https://api.test/v1/universes/0xAbC%2Fevil');
    expect(calls[0].headers.get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it('returns notModified on 304 and passes the ETag back', async () => {
    const { calls, fetchImpl } = stub((req) =>
      req.headers.get('if-none-match') === 'W/"v1"'
        ? new Response(null, { status: 304 })
        : json({ version: 'v1', entities: [] }, 200, { ETag: 'W/"v1"' })
    );
    const u = new LoarClient({ apiKey: KEY, fetch: fetchImpl }).universe('u1');
    const first = await u.manifest({ kinds: ['person', 'place'], assets: false });
    expect(first).toMatchObject({ notModified: false, etag: 'W/"v1"' });
    expect(new URL(calls[0].url).search).toBe('?kinds=person%2Cplace&assets=0');
    const second = await u.manifest({ etag: first.etag! });
    expect(second).toEqual({ notModified: true, etag: 'W/"v1"' });
  });

  it('turns error bodies into LoarApiError', async () => {
    const { fetchImpl } = stub(() =>
      json({ error: { code: 'CONFLICT', message: 'The terms changed' } }, 409)
    );
    const u = new LoarClient({ apiKey: KEY, fetch: fetchImpl }).universe('u1');
    const err = await u.acceptTerms('trm_old').catch((e) => e);
    expect(err).toBeInstanceOf(LoarApiError);
    expect(err).toMatchObject({ status: 409, code: 'CONFLICT', message: 'The terms changed' });
  });

  it('retries reads on 503 but never writes', async () => {
    let n = 0;
    const { calls, fetchImpl } = stub(() => (++n < 3 ? json({}, 503) : json([])));
    const loar = new LoarClient({ apiKey: KEY, fetch: fetchImpl, maxRetries: 2 });
    vi.useFakeTimers();
    try {
      const pending = loar.universe('u1').offers();
      await vi.runAllTimersAsync();
      expect(await pending).toEqual([]);
      expect(calls).toHaveLength(3);

      n = 0;
      calls.length = 0;
      const write = loar
        .universe('u1')
        .licenses.buy({ offerId: 'o1' })
        .catch((e) => e);
      await vi.runAllTimersAsync();
      expect(await write).toMatchObject({ status: 503 });
      expect(calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uploads raw bytes with the filename, then submits the url', async () => {
    const { calls, fetchImpl } = stub((req) =>
      req.url.includes('/uploads')
        ? json(
            {
              url: 'https://cdn.test/a.glb',
              bytes: 3,
              contentHash: 'h',
              mimeType: 'model/gltf-binary',
            },
            201
          )
        : json({ id: 's1', status: 'pending' }, 201)
    );
    const u = new LoarClient({ apiKey: KEY, fetch: fetchImpl }).universe('u1');
    await u.submitFile(new Uint8Array([1, 2, 3]), 'a.glb', {
      kind: 'model',
      entityId: 'ent_ari',
      title: 'Ari, low-poly',
      rights: 'original',
    });
    expect(new URL(calls[0].url).searchParams.get('filename')).toBe('a.glb');
    expect(calls[0].headers.get('content-type')).toBe('application/octet-stream');
    expect(new Uint8Array(await calls[0].arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(await calls[1].json()).toMatchObject({
      kind: 'model',
      url: 'https://cdn.test/a.glb',
      mimeType: 'model/gltf-binary',
    });
  });

  it('talks to the real REST routes', async () => {
    const { universeApiRoutes } = await import('../../../apps/server/src/routes/universe-api');
    const app = new Hono().route('/v1/universes', universeApiRoutes);
    const loar = new LoarClient({
      apiKey: 'not-a-real-key',
      baseUrl: 'http://local',
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        app.fetch(new Request(input, init))) as typeof fetch,
      maxRetries: 0,
    });
    const err = await loar
      .universe('u1')
      .upload(new Uint8Array([1]), 'a.glb')
      .catch((e) => e);
    expect(err).toBeInstanceOf(LoarApiError);
    expect(err.status).toBe(401);
  });
});

describe('NPCs', () => {
  it('builds the paths and bodies', async () => {
    const calls: Array<{ url: string; method?: string; body: unknown }> = [];
    const loar = new LoarClient({
      apiKey: 'k',
      baseUrl: 'https://api.test',
      fetch: (async (url: URL, init: RequestInit) => {
        calls.push({
          url: String(url),
          method: init.method,
          body: init.body && JSON.parse(init.body as string),
        });
        return Response.json([]);
      }) as unknown as typeof fetch,
    });
    const u = loar.universe('sandbox');
    await u.storyPoints();
    await u.dialogue('a/b', { message: 'Hi', storyPoint: 'start' });
    await u.quests('a/b');
    await u.npcs();
    await u.scene({ characterIds: ['a', 'b'] });
    await u.players.remember('a', 'p/1', { trustChange: 5 });
    await u.players.forget('a', 'p/1');
    await u.players.reportQuest('a', 'p/1', 'q/1', { progress: [2] });
    const base = 'https://api.test/v1/universes/sandbox';
    expect(calls).toEqual([
      { url: `${base}/story-points`, method: 'GET', body: undefined },
      {
        url: `${base}/characters/a%2Fb/dialogue`,
        method: 'POST',
        body: { message: 'Hi', storyPoint: 'start' },
      },
      { url: `${base}/characters/a%2Fb/quests`, method: 'POST', body: {} },
      { url: `${base}/npcs`, method: 'GET', body: undefined },
      { url: `${base}/scenes`, method: 'POST', body: { characterIds: ['a', 'b'] } },
      { url: `${base}/characters/a/players/p%2F1`, method: 'PATCH', body: { trustChange: 5 } },
      { url: `${base}/characters/a/players/p%2F1`, method: 'DELETE', body: undefined },
      {
        url: `${base}/characters/a/players/p%2F1/quests/q%2F1`,
        method: 'PATCH',
        body: { progress: [2] },
      },
    ]);
  });
});

describe('verifyWebhook', () => {
  const context = 'universe-api:whk_sdk:nonce';
  const secret = deriveWebhookSecret(context);
  const body = JSON.stringify({ event: 'universe.ping', id: 'evt_1', type: 'ping', data: {} });
  const now = 1_765_531_200;
  const headers = {
    'x-loar-timestamp': String(now),
    'x-loar-signature': signWebhookBody(body, now, context),
  };

  it('accepts what the server signs', async () => {
    expect(await verifyWebhook(body, headers, secret, { now })).toBe(true);
    expect(await verifyWebhook(body, new Headers(headers), secret, { now })).toBe(true);
    expect((await parseWebhook(body, headers, secret, { now })).id).toBe('evt_1');
  });

  it('rejects a changed body, a wrong secret, and old deliveries', async () => {
    expect(await verifyWebhook(body + ' ', headers, secret, { now })).toBe(false);
    expect(await verifyWebhook(body, headers, deriveWebhookSecret('other'), { now })).toBe(false);
    expect(await verifyWebhook(body, headers, secret, { now: now + 301 })).toBe(false);
    expect(await verifyWebhook(body, {}, secret, { now })).toBe(false);
    await expect(parseWebhook(body + 'x', headers, secret, { now })).rejects.toThrow(/signature/);
  });
});
