/**
 * Unit tests for resolveActiveGateway() — the gateway-selection logic behind
 * a real production incident (2026-08-25): the deployed web build's
 * `VITE_PINATA_GATEWAY_URL` was set to a schemeless, malformed value
 * (`peach-impressive-moth-978.mypinata.cloud.` — no `https://`, stray
 * trailing dot). Because the old code only bypassed the configured gateway
 * when it successfully parsed AND resolved to a `.mypinata.cloud` host, an
 * *unparseable* value fell through neither check and got used verbatim as
 * `ACTIVE_GATEWAY`. `rewriteBrokenDedicatedGatewayUrl()` then baked that
 * broken string into every `.mypinata.cloud`-hosted video/image URL
 * app-wide, and because the corrupted result no longer parses as a URL at
 * all, `install-ipfs-fallback.ts`'s global onerror rotator couldn't
 * recognize it as a gateway URL to recover from either — so every piece of
 * media on the affected host permanently failed with no diagnostic trail.
 *
 * Confirmed live against production (`loar.fun`) via a headless-browser
 * admin-session check: two universes' ReactFlow timeline editors rendered
 * their full node/edge structure correctly (so this was never a graph-data
 * or pagination problem — see `universeGraphPaging.ts`) but every single
 * node showed the "Add Video" empty-media placeholder; the captured
 * `<source src>` on the failing elements was exactly
 * `peach-impressive-moth-978.mypinata.cloud./ipfs/<cid>/<file>` — no scheme.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveActiveGateway } from '../ipfs-url';

const PUBLIC_GATEWAY = 'https://ipfs.io';

describe('resolveActiveGateway', () => {
  it('bypasses to the public gateway for the exact malformed value seen in production', () => {
    // Missing "https://" and a stray trailing "." after the host — exactly
    // what shipped. `new URL(...)` throws on this; a real bug would use it
    // as a literal string prefix anyway.
    const malformed = 'peach-impressive-moth-978.mypinata.cloud.';
    const result = resolveActiveGateway(malformed, false, PUBLIC_GATEWAY);
    expect(result.activeGateway).toBe(PUBLIC_GATEWAY);
    expect(result.activeHost).toBe('ipfs.io');
  });

  it('never returns a value that fails to parse as an absolute URL', () => {
    const inputs = [
      undefined,
      '',
      '   ',
      'not a url at all',
      'peach-impressive-moth-978.mypinata.cloud.',
      'mypinata.cloud/ipfs', // missing scheme, no trailing dot
      '://broken',
      'https://', // scheme with no host
    ];
    for (const input of inputs) {
      const { activeGateway } = resolveActiveGateway(input, false, PUBLIC_GATEWAY);
      expect(() => new URL(activeGateway)).not.toThrow();
    }
  });

  it('uses a well-formed dedicated .mypinata.cloud gateway config for isDedicatedGateway, but still bypasses it for sync composition', () => {
    const result = resolveActiveGateway(
      'https://peach-impressive-moth-978.mypinata.cloud',
      false,
      PUBLIC_GATEWAY
    );
    expect(result.isDedicatedGateway).toBe(true);
    // Dedicated gateways need a server-signed URL (see resolveIpfsUrlAsync)
    // — synchronous composition always bypasses to the public gateway.
    expect(result.activeGateway).toBe(PUBLIC_GATEWAY);
  });

  it('treats a custom domain fronting the dedicated gateway (e.g. media.loar.fun) as dedicated too', () => {
    // Regression: Pinata started refusing to serve content through the bare
    // *.mypinata.cloud subdomain ("add a custom domain to this gateway"),
    // fixed 2026-09-19 by pointing PINATA_GATEWAY_URL at a custom domain.
    // isDedicatedGateway must not be hardcoded to the *.mypinata.cloud shape
    // — any host that isn't a known public gateway needs the same
    // server-signed async treatment, or first-paint sync composition would
    // bake an unauthenticated URL into every video/image app-wide again.
    const result = resolveActiveGateway('https://media.loar.fun', false, PUBLIC_GATEWAY);
    expect(result.isDedicatedGateway).toBe(true);
    expect(result.activeGateway).toBe(PUBLIC_GATEWAY);
  });

  it('uses a well-formed non-dedicated gateway config as-is', () => {
    const result = resolveActiveGateway('https://gateway.pinata.cloud', false, PUBLIC_GATEWAY);
    expect(result.isDedicatedGateway).toBe(false);
    expect(result.activeGateway).toBe('https://gateway.pinata.cloud');
    expect(result.activeHost).toBe('gateway.pinata.cloud');
  });

  it('strips a trailing slash from a well-formed configured gateway', () => {
    const result = resolveActiveGateway('https://gateway.pinata.cloud/', false, PUBLIC_GATEWAY);
    expect(result.activeGateway).toBe('https://gateway.pinata.cloud');
  });

  it('falls back to the public gateway when nothing is configured', () => {
    const result = resolveActiveGateway(undefined, false, PUBLIC_GATEWAY);
    expect(result.activeGateway).toBe(PUBLIC_GATEWAY);
    expect(result.activeHost).toBe('ipfs.io');
    expect(result.isDedicatedGateway).toBe(false);
  });

  it('falls back to the public gateway for an empty/whitespace-only configured value', () => {
    expect(resolveActiveGateway('', false, PUBLIC_GATEWAY).activeGateway).toBe(PUBLIC_GATEWAY);
    expect(resolveActiveGateway('   ', false, PUBLIC_GATEWAY).activeGateway).toBe(PUBLIC_GATEWAY);
  });

  it('bypasses a valid, non-dedicated configured gateway when preferPublic is set', () => {
    const result = resolveActiveGateway('https://gateway.pinata.cloud', true, PUBLIC_GATEWAY);
    expect(result.activeGateway).toBe(PUBLIC_GATEWAY);
  });

  it('never throws, regardless of input shape', () => {
    const weirdInputs = [
      'https://',
      'http://',
      '://',
      'https://[',
      'https://exa mple.com',
      'a'.repeat(5000),
    ];
    for (const input of weirdInputs) {
      expect(() => resolveActiveGateway(input, false, PUBLIC_GATEWAY)).not.toThrow();
    }
  });
});

/**
 * Regression coverage for a live-traffic bug (2026-09-04): every public
 * gateway HEAD probe failing (or cooling down) *faster* than our own
 * dedicated-gateway lookup (`resolveIpfsUrlAsync` → `/api/ipfs/resolve`)
 * used to fall back to the unverified public primary (`candidates[0]`)
 * immediately — even though the dedicated lookup was still in flight and,
 * in production, resolves reliably in well under a second. A near-instant
 * rejection (e.g. a CORS/`NotSameOrigin` block) on every public candidate
 * would win that race by default and lock in the one gateway just proven
 * dead, so ModelViewer/SmartImage/etc. loaded the doomed public URL instead
 * of waiting the extra beat for the dedicated one. Console symptom:
 * `ipfs.io` 504s + `gateway.pinata.cloud` 429s alongside
 * `net::ERR_BLOCKED_BY_RESPONSE.NotSameOrigin` on the public candidates,
 * then `TypeError: Failed to fetch` from the GLTF/model loader.
 */
describe('raceIpfsGateways', () => {
  const DEDICATED_URL = 'https://peach-impressive-moth-978.mypinata.cloud/ipfs/QmTest123/file.glb';
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_SERVER_URL', 'https://api.loar.test');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('waits for an in-flight dedicated-gateway resolve instead of locking in the public primary when every public probe fails fast', async () => {
    global.fetch = vi.fn((input: unknown, init?: RequestInit) => {
      const href = typeof input === 'string' ? input : (input as Request).url;
      if (init?.method === 'HEAD') {
        // Every public gateway probe rejects near-instantly — e.g. exactly
        // what a CORS/NotSameOrigin block looks like from the caller's side.
        return Promise.reject(new Error('blocked'));
      }
      if (href.includes('/api/ipfs/resolve')) {
        // Real round trip to our own server — genuinely takes a beat, but
        // reliably succeeds (this is the case verified live in prod).
        return new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                ok: true,
                json: async () => ({ url: DEDICATED_URL, expiresAt: Date.now() + 60_000 }),
              } as Response),
            15
          )
        );
      }
      return Promise.reject(new Error(`unexpected fetch: ${href}`));
    }) as unknown as typeof fetch;

    const { raceIpfsGateways, getIpfsUrlCandidates } = await import('../ipfs-url');
    const src = 'ipfs://QmTest123/file.glb';
    const candidates = getIpfsUrlCandidates(src);
    expect(candidates.length).toBeGreaterThan(1);
    const publicPrimary = candidates[0];

    const result = await raceIpfsGateways(src, { timeoutMs: 500 });

    expect(result).toBe(DEDICATED_URL);
    expect(result).not.toBe(publicPrimary);
  });

  it('still falls back to the public primary if the dedicated resolve never lands before the timeout', async () => {
    global.fetch = vi.fn((_input: unknown, init?: RequestInit) => {
      if (init?.method === 'HEAD') return Promise.reject(new Error('blocked'));
      // Dedicated resolve hangs past the race timeout — the overall
      // setTimeout ceiling must still produce a usable result.
      return new Promise(() => {});
    }) as unknown as typeof fetch;

    const { raceIpfsGateways, getIpfsUrlCandidates } = await import('../ipfs-url');
    const src = 'ipfs://QmTest456/file.glb';
    const publicPrimary = getIpfsUrlCandidates(src)[0];

    const result = await raceIpfsGateways(src, { timeoutMs: 50 });

    expect(result).toBe(publicPrimary);
  });
});

/**
 * Coverage for the boot-time dedicated-gateway config (2026-09-05): first
 * paint used to start every asset on `ipfs.io` (the sync default) and only
 * upgrade to the fast dedicated Pinata gateway after a per-CID
 * `/api/ipfs/resolve` round trip or a 2.5s race timeout — which itself falls
 * back to `ipfs.io`. `primeIpfsGatewayConfig` fetches the gateway base +
 * token once per session so `resolveIpfsUrl` / `getIpfsUrlCandidates` can
 * compose the dedicated URL synchronously as the primary.
 */
describe('primeIpfsGatewayConfig / dedicated-gateway primary', () => {
  const originalFetch = global.fetch;
  // Token-gated dedicated gateways are served through the server proxy; the
  // config never carries the gateway token.
  const CFG = {
    base: 'https://api.loar.test/api/ipfs/proxy',
    host: 'api.loar.test',
    token: '',
    isDedicated: true,
  };

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_SERVER_URL', 'https://api.loar.test');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('leaves resolution on the public gateway until the config is primed', async () => {
    const { resolveIpfsUrl, getIpfsUrlCandidates } = await import('../ipfs-url');
    expect(resolveIpfsUrl('ipfs://QmCold/file.png')).toBe('https://ipfs.io/ipfs/QmCold/file.png');
    expect(getIpfsUrlCandidates('ipfs://QmCold/file.png')[0]).toBe(
      'https://ipfs.io/ipfs/QmCold/file.png'
    );
  });

  it('makes the dedicated gateway the sync primary once primed', async () => {
    global.fetch = vi.fn((input: unknown) => {
      const href = typeof input === 'string' ? input : (input as Request).url;
      if (href.includes('/api/ipfs/gateway-config')) {
        return Promise.resolve({ ok: true, json: async () => CFG } as Response);
      }
      return Promise.reject(new Error(`unexpected fetch: ${href}`));
    }) as unknown as typeof fetch;

    const { primeIpfsGatewayConfig, resolveIpfsUrl, getIpfsUrlCandidates } =
      await import('../ipfs-url');
    await primeIpfsGatewayConfig();

    const dedicated = 'https://api.loar.test/api/ipfs/proxy/ipfs/QmWarm/file.png';
    expect(resolveIpfsUrl('ipfs://QmWarm/file.png')).toBe(dedicated);
    expect(resolveIpfsUrl('https://ipfs.io/ipfs/QmWarm/file.png')).toBe(dedicated);

    const candidates = getIpfsUrlCandidates('ipfs://QmWarm/file.png');
    expect(candidates[0]).toBe(dedicated);
    // Public gateways still trail as fallbacks for the onError chain.
    expect(candidates).toContain('https://ipfs.io/ipfs/QmWarm/file.png');
  });

  it('makes a custom-domain gateway config (e.g. media.loar.fun) the sync primary too', async () => {
    // Regression, 2026-09-19: normalizeDedicatedConfig used to reject any
    // gateway-config host that didn't literally end in `.mypinata.cloud`,
    // which would have silently dropped this custom domain back to the
    // public ipfs.io default — exactly the bug this file's fix addresses.
    const CUSTOM_DOMAIN_CFG = {
      base: 'https://media.loar.fun',
      host: 'media.loar.fun',
      token: '',
      isDedicated: true,
    };
    global.fetch = vi.fn((input: unknown) => {
      const href = typeof input === 'string' ? input : (input as Request).url;
      if (href.includes('/api/ipfs/gateway-config')) {
        return Promise.resolve({ ok: true, json: async () => CUSTOM_DOMAIN_CFG } as Response);
      }
      return Promise.reject(new Error(`unexpected fetch: ${href}`));
    }) as unknown as typeof fetch;

    const { primeIpfsGatewayConfig, resolveIpfsUrl } = await import('../ipfs-url');
    await primeIpfsGatewayConfig();

    expect(resolveIpfsUrl('ipfs://QmWarm/file.png')).toBe(
      'https://media.loar.fun/ipfs/QmWarm/file.png'
    );
  });

  it('never composes or caches a gateway token, even from an older server', async () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    });
    localStorage.setItem(
      'loar:ipfs-gateway-config:v1',
      JSON.stringify({ base: 'https://media.loar.fun', host: 'media.loar.fun', token: 'old' })
    );
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          base: 'https://media.loar.fun',
          host: 'media.loar.fun',
          token: 'tok_legacy_server',
          isDedicated: true,
        }),
      } as Response)
    ) as unknown as typeof fetch;

    const { primeIpfsGatewayConfig, resolveIpfsUrl } = await import('../ipfs-url');
    await primeIpfsGatewayConfig();

    expect(resolveIpfsUrl('ipfs://QmT/file.png')).toBe('https://media.loar.fun/ipfs/QmT/file.png');
    expect(localStorage.getItem('loar:ipfs-gateway-config:v1')).toBeNull();
    const cached = localStorage.getItem('loar:ipfs-gateway-config:v2') ?? '';
    expect(cached).toContain('media.loar.fun');
    expect(cached).not.toContain('tok_');
    vi.unstubAllGlobals();
  });

  it('ignores a schemeless / corrupted base from the endpoint (no unparseable URL)', async () => {
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          base: 'peach-impressive-moth-978.mypinata.cloud.',
          host: 'peach-impressive-moth-978.mypinata.cloud',
          token: 't',
          isDedicated: true,
        }),
      } as Response)
    ) as unknown as typeof fetch;

    const { primeIpfsGatewayConfig, resolveIpfsUrl } = await import('../ipfs-url');
    await primeIpfsGatewayConfig();

    const out = resolveIpfsUrl('ipfs://QmBad/file.png');
    expect(out).toBe('https://ipfs.io/ipfs/QmBad/file.png');
    expect(() => new URL(out)).not.toThrow();
  });

  it('tries the dedicated gateway before public ones when a stored bare *.mypinata.cloud URL fails', async () => {
    // Regression, 2026-09-19 (Cyber War editor): stored image URLs are raw
    // `<name>.mypinata.cloud/ipfs/<cid>` (no token; Pinata refuses them). The
    // failing URL shares only its CID with candidates[0] (our custom-domain
    // dedicated gateway), and CID-only matching made the rotator think
    // candidates[0] was already tried — hopping straight to ipfs.io/dweb.link
    // (429 storm) without ever requesting media.loar.fun.
    global.fetch = vi.fn((input: unknown) => {
      const href = typeof input === 'string' ? input : (input as Request).url;
      if (href.includes('/api/ipfs/gateway-config')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            base: 'https://media.loar.fun',
            host: 'media.loar.fun',
            token: '',
            isDedicated: true,
          }),
        } as Response);
      }
      return Promise.reject(new Error(`unexpected fetch: ${href}`));
    }) as unknown as typeof fetch;
    const { primeIpfsGatewayConfig, getNextIpfsFallback } = await import('../ipfs-url');
    await primeIpfsGatewayConfig();

    const dedicated = 'https://media.loar.fun/ipfs/QmStored';
    expect(
      getNextIpfsFallback('https://peach-impressive-moth-978.mypinata.cloud/ipfs/QmStored')
    ).toBe(dedicated);
    // Once the dedicated URL itself fails, the chain moves on to public gateways.
    expect(getNextIpfsFallback(dedicated)).toBe('https://ipfs.io/ipfs/QmStored');
  });

  it('does not throw or wedge when the config endpoint is unreachable', async () => {
    global.fetch = vi.fn(() => Promise.reject(new Error('offline'))) as unknown as typeof fetch;
    const { primeIpfsGatewayConfig, resolveIpfsUrl } = await import('../ipfs-url');
    await expect(primeIpfsGatewayConfig()).resolves.toBeUndefined();
    expect(resolveIpfsUrl('ipfs://QmX/f.png')).toBe('https://ipfs.io/ipfs/QmX/f.png');
  });
  it('handles a gateway base with a path prefix (GCS mirror) without leaking it onto ipfs.io', async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const href = String(input);
      if (href.endsWith('/api/ipfs/gateway-config')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            base: 'https://storage.googleapis.com/loar-db-ipfs',
            host: 'storage.googleapis.com',
            token: '',
            isDedicated: true,
          }),
        } as Response);
      }
      return Promise.reject(new Error(`unexpected fetch: ${href}`));
    }) as unknown as typeof fetch;
    const { primeIpfsGatewayConfig, resolveIpfsUrl, getIpfsUrlCandidates } =
      await import('../ipfs-url');
    await primeIpfsGatewayConfig();

    const gcs = 'https://storage.googleapis.com/loar-db-ipfs/ipfs/QmGcs';
    expect(resolveIpfsUrl(gcs)).toBe(gcs);
    expect(resolveIpfsUrl('ipfs://QmGcs')).toBe(gcs);
    // Retired custom domain and previously-mangled URLs route back to GCS.
    expect(resolveIpfsUrl('https://media.loar.fun/ipfs/QmGcs')).toBe(gcs);
    expect(resolveIpfsUrl('https://ipfs.io/loar-db-ipfs/ipfs/QmGcs')).toBe(gcs);
    const candidates = getIpfsUrlCandidates(gcs);
    expect(candidates[0]).toBe(gcs);
    expect(candidates).toContain('https://ipfs.io/ipfs/QmGcs');
    expect(candidates.some((c) => c.includes('ipfs.io/loar-db-ipfs'))).toBe(false);
  });
});
