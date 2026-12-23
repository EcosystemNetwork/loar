/**
 * /api/ipfs route tests — focuses on `gateway-config`, the endpoint the web
 * client primes once per session so it can compose dedicated-gateway URLs
 * synchronously for first paint (see apps/web/src/utils/ipfs-url.ts
 * `primeIpfsGatewayConfig`). `/resolve` behaviour is covered incidentally.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import { ipfsRoutes } from '../routes/ipfs';

function app() {
  const a = new Hono();
  a.route('/api/ipfs', ipfsRoutes);
  return a;
}

const ENV_KEYS = ['PINATA_GATEWAY_URL', 'PINATA_GATEWAY_TOKEN'] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])) as typeof saved;
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const CID = 'QmQkCrfsjiPk5vkZPU4XcESetNLDrmLeqjV3SLANYUooyC';

describe('GET /api/ipfs/gateway-config', () => {
  beforeEach(() => {
    process.env.PUBLIC_API_URL = 'https://api.loar.test';
  });
  afterEach(() => {
    delete process.env.PUBLIC_API_URL;
  });

  it('never returns the dedicated gateway token; points clients at the proxy', async () => {
    process.env.PINATA_GATEWAY_URL = 'https://peach-impressive-moth-978.mypinata.cloud';
    process.env.PINATA_GATEWAY_TOKEN = 'tok_abc123';

    const res = await app().request('/api/ipfs/gateway-config');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('tok_abc123');
    expect(JSON.parse(text)).toEqual({
      base: 'https://api.loar.test/api/ipfs/proxy',
      host: 'api.loar.test',
      token: '',
      isDedicated: true,
    });
  });

  it('never leaks a token for a non-dedicated (public) gateway', async () => {
    process.env.PINATA_GATEWAY_URL = 'https://gateway.pinata.cloud';
    process.env.PINATA_GATEWAY_TOKEN = 'tok_should_not_appear';

    const json = await (await app().request('/api/ipfs/gateway-config')).json();
    expect(json.isDedicated).toBe(false);
    expect(json.token).toBe('');
    expect(json.base).toBe('https://gateway.pinata.cloud');
  });

  it('treats a custom domain fronting the dedicated gateway as dedicated (proxied)', async () => {
    // Regression, 2026-09-19: isDedicatedGateway() must not be hardcoded to
    // the `.mypinata.cloud` shape.
    process.env.PINATA_GATEWAY_URL = 'https://media.loar.fun';
    process.env.PINATA_GATEWAY_TOKEN = 'tok_custom_domain';

    const json = await (await app().request('/api/ipfs/gateway-config')).json();
    expect(json).toMatchObject({ isDedicated: true, token: '' });
    expect(json.base).toBe('https://api.loar.test/api/ipfs/proxy');
  });

  it('uses a token-less dedicated gateway (GCS mirror) directly', async () => {
    process.env.PINATA_GATEWAY_URL = 'https://storage.googleapis.com/loar-db-ipfs';
    delete process.env.PINATA_GATEWAY_TOKEN;
    const json = await (await app().request('/api/ipfs/gateway-config')).json();
    expect(json).toEqual({
      base: 'https://storage.googleapis.com/loar-db-ipfs',
      host: 'storage.googleapis.com',
      token: '',
      isDedicated: true,
    });
  });

  it('falls back to the public path-style gateway when nothing is configured', async () => {
    delete process.env.PINATA_GATEWAY_URL;
    delete process.env.PINATA_GATEWAY_TOKEN;

    const json = await (await app().request('/api/ipfs/gateway-config')).json();
    expect(json.base).toBe('https://ipfs.io');
    expect(json.isDedicated).toBe(false);
    expect(json.token).toBe('');
  });
});

describe('GET /api/ipfs/resolve', () => {
  beforeEach(() => {
    process.env.PUBLIC_API_URL = 'https://api.loar.test';
  });
  afterEach(() => {
    delete process.env.PUBLIC_API_URL;
  });

  it('returns a token-free proxy URL that shared caches must not store', async () => {
    process.env.PINATA_GATEWAY_URL = 'https://media.loar.fun';
    process.env.PINATA_GATEWAY_TOKEN = 'tok_custom_domain';

    const res = await app().request(`/api/ipfs/resolve?url=${CID}`);
    const json = await res.json();
    expect(json.url).toBe(`https://api.loar.test/api/ipfs/proxy/ipfs/${CID}`);
    expect(json.url).not.toContain('pinataGatewayToken');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});

describe('GET /api/ipfs/proxy/ipfs/*', () => {
  let calls: Array<{ url: string; init: any }>;
  let upstream: () => Response;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    calls = [];
    upstream = () =>
      new Response('bytes', {
        status: 206,
        headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-4/5' },
      });
    globalThis.fetch = (async (url: string, init: any) => {
      calls.push({ url: String(url), init });
      return upstream();
    }) as typeof fetch;
    process.env.PINATA_GATEWAY_URL = 'https://media.loar.fun';
    process.env.PINATA_GATEWAY_TOKEN = 'tok_secret';
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('adds the token as an upstream header and passes Range through', async () => {
    const res = await app().request(`/api/ipfs/proxy/ipfs/${CID}/clip.mp4`, {
      headers: { range: 'bytes=0-4' },
    });
    expect(res.status).toBe(206);
    expect(await res.text()).toBe('bytes');
    expect(calls[0].url).toBe(`https://media.loar.fun/ipfs/${CID}/clip.mp4`);
    expect(calls[0].url).not.toContain('tok_secret');
    expect(calls[0].init.headers['x-pinata-gateway-token']).toBe('tok_secret');
    expect(calls[0].init.headers.range).toBe('bytes=0-4');
    expect(calls[0].init.redirect).toBe('error');
    expect(res.headers.get('content-range')).toBe('bytes 0-4/5');
  });

  it('sandboxes active content so pinned HTML/SVG cannot script the API origin', async () => {
    upstream = () =>
      new Response('<script>alert(1)</script>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    const res = await app().request(`/api/ipfs/proxy/ipfs/${CID}`);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('rejects non-CID paths and never fetches them', async () => {
    for (const bad of ['..%2F..%2Fetc', 'Qm%3Fx%3Dhttp%3A%2F%2Fevil']) {
      const res = await app().request(`/api/ipfs/proxy/ipfs/${bad}`);
      expect(res.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it('is disabled when no dedicated gateway token is configured', async () => {
    delete process.env.PINATA_GATEWAY_TOKEN;
    const res = await app().request(`/api/ipfs/proxy/ipfs/${CID}`);
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
  });
});
