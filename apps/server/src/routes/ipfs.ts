/**
 * IPFS resolver — issues short-lived gateway URLs to clients.
 *
 * WEB-1: previously the dedicated Pinata gateway token was bundled into the
 * web app via VITE_PINATA_GATEWAY_TOKEN. Anyone could lift it from the JS
 * bundle and proxy unlimited content through our gateway. The token now
 * lives only on the server, and clients ask this endpoint to compose URLs.
 *
 * GET /api/ipfs/resolve?url=<ipfs-url-or-cid-path>
 *   Returns: { url: string, expiresAt: number }
 * GET /api/ipfs/proxy/ipfs/<cid>[/path]
 *   Streams from the dedicated gateway with the token added server-side.
 *   Public — no auth required (we already pay for these CIDs to be hot, and
 *   gating reads would break OG cards / unfurlers). Rate-limited per IP via
 *   the shared response cache.
 */
import { Hono } from 'hono';

const router = new Hono();

// Path-style default — fast for our CIDv0 content. A dedicated
// PINATA_GATEWAY_URL (+ token) overrides this when configured.
const PUBLIC_GATEWAY = 'https://ipfs.io';

function gatewayBase(): string {
  return (process.env.PINATA_GATEWAY_URL || PUBLIC_GATEWAY).trim().replace(/\/$/, '');
}

function gatewayHost(): string {
  try {
    return new URL(gatewayBase()).host;
  } catch {
    return '';
  }
}

function gatewayToken(): string {
  return (process.env.PINATA_GATEWAY_TOKEN || '').trim();
}

// cloudflare-ipfs.com removed 2026-08-24 — Cloudflare shut down its public
// IPFS gateway (NXDOMAIN now); see apps/web/src/utils/ipfs-url.ts.
const KNOWN_GATEWAY_HOSTS = new Set<string>([
  'gateway.pinata.cloud',
  'w3s.link',
  'ipfs.io',
  'dweb.link',
  '4everland.io',
  'nftstorage.link',
]);

// True whenever PINATA_GATEWAY_URL points somewhere other than a known
// public, unauthenticated gateway — covers both the literal
// `.mypinata.cloud` subdomain and any custom domain fronting it (e.g.
// `media.loar.fun`). Checking against the known-public set, rather than
// pattern-matching one specific hostname shape, means switching to a custom
// domain (or any future gateway) doesn't silently break token issuance
// again, while an operator deliberately pointing PINATA_GATEWAY_URL at a
// plain public gateway (e.g. gateway.pinata.cloud) still never leaks a
// token for it.
function isDedicatedGateway(): boolean {
  return !KNOWN_GATEWAY_HOSTS.has(gatewayHost());
}

// Hosts that serve our own CID-addressed content after the Pinata → GCS
// migration: the bucket mirror and the legacy custom gateway domain.
const GCS_MIRROR_HOST = 'storage.googleapis.com';
const GCS_MIRROR_PREFIX = '/loar-db-ipfs';
const LEGACY_OWN_HOSTS = new Set<string>(['media.loar.fun']);

function isAcceptableSourceHost(host: string): boolean {
  if (!host) return false;
  if (host === GCS_MIRROR_HOST) return true; // path prefix enforced in extractCidPath
  if (LEGACY_OWN_HOSTS.has(host)) return true;
  if (host.endsWith('.mypinata.cloud')) return true;
  if (host === gatewayHost()) return true;
  if (KNOWN_GATEWAY_HOSTS.has(host)) return true;
  if (host.endsWith('.ipfs.dweb.link')) return true;
  if (host.endsWith('.ipfs.w3s.link')) return true;
  return false;
}

const CID_PATH_RE = /^[A-Za-z0-9]+(?:\/[A-Za-z0-9._\-/]*)?$/;

function extractCidPath(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('ipfs://')) {
    const path = trimmed.slice('ipfs://'.length).replace(/^ipfs\//, '');
    return CID_PATH_RE.test(path) ? path : null;
  }
  // Accept bare CID or "cid/path".
  if (!trimmed.includes('://')) {
    return CID_PATH_RE.test(trimmed) ? trimmed : null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!isAcceptableSourceHost(parsed.host)) return null;

  const subdomainMatch = parsed.host.match(/^([^.]+)\.ipfs\./);
  if (subdomainMatch) {
    const cid = subdomainMatch[1];
    const rest = parsed.pathname.replace(/^\//, '');
    const cidPath = rest ? `${cid}/${rest}` : cid;
    return CID_PATH_RE.test(cidPath) ? cidPath : null;
  }
  let pathname = parsed.pathname;
  if (parsed.host === GCS_MIRROR_HOST) {
    // Only our own bucket — never arbitrary GCS objects.
    if (!pathname.startsWith(`${GCS_MIRROR_PREFIX}/ipfs/`)) return null;
    pathname = pathname.slice(GCS_MIRROR_PREFIX.length);
  }
  const pathMatch = pathname.match(/^\/ipfs\/(.+)$/);
  if (pathMatch) {
    const cidPath = pathMatch[1];
    return CID_PATH_RE.test(cidPath) ? cidPath : null;
  }
  return null;
}

/**
 * Public origin of this API, used to build proxy URLs. PUBLIC_API_URL first
 * (the request's own host can be an internal Railway hostname behind the
 * edge), then the forwarded/request origin.
 */
function apiOrigin(c: { req: { url: string; header: (k: string) => string | undefined } }) {
  const configured = process.env.PUBLIC_API_URL?.trim().replace(/\/$/, '');
  if (configured) return configured;
  const url = new URL(c.req.url);
  const proto =
    c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() || url.protocol.slice(0, -1);
  const host = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || url.host;
  return `${proto}://${host}`;
}

/** Base clients compose `${base}/ipfs/<cid>` against for the dedicated gateway. */
function proxyBase(c: Parameters<typeof apiOrigin>[0]): string {
  return `${apiOrigin(c)}/api/ipfs/proxy`;
}

/**
 * GET /api/ipfs/gateway-config
 *   Returns: { base, host, token: '', isDedicated }
 *
 * The client primes this once per session (see apps/web/src/utils/ipfs-url.ts
 * `primeIpfsGatewayConfig`) so it can compose gateway URLs synchronously for
 * first paint.
 *
 * PINATA_GATEWAY_TOKEN is never returned. For a dedicated gateway, `base`
 * points at this server's `/api/ipfs/proxy`, which adds the token upstream as
 * a request header. Before, this unauthenticated endpoint returned the raw
 * token and web/mobile cached it in plaintext storage, so one call yielded a
 * reusable credential for the dedicated gateway that bypassed this server.
 * `token` stays in the response (always '') for older clients.
 */
router.get('/gateway-config', (c) => {
  // A token-gated dedicated gateway is reached only through the proxy; a
  // dedicated gateway without a token (e.g. the GCS mirror) is used directly.
  const isDedicated = isDedicatedGateway();
  const base = isDedicated && gatewayToken() ? proxyBase(c) : gatewayBase();
  let host = '';
  try {
    host = new URL(base).host;
  } catch {
    host = '';
  }
  c.header('Cache-Control', 'private, max-age=30');
  return c.json({ base, host, token: '', isDedicated });
});

router.get('/resolve', (c) => {
  const raw = c.req.query('url') ?? c.req.query('cid') ?? '';
  if (raw.length > 2048) {
    return c.json({ error: 'url too long' }, 400);
  }
  const cidPath = extractCidPath(raw);
  if (!cidPath) {
    return c.json({ error: 'invalid ipfs reference' }, 400);
  }

  // Dedicated gateway → server-side proxy URL (no credential in the URL).
  // Public gateway → plain gateway URL. Either way the response carries no
  // secret, but keep it out of shared caches: the proxy origin can differ
  // per deployment and the old public caching let one cached copy (token
  // included) serve every caller.
  const base = isDedicatedGateway() && gatewayToken() ? proxyBase(c) : gatewayBase();
  const url = new URL(`${base}/ipfs/${cidPath}`);

  c.header('Cache-Control', 'private, no-store');
  return c.json({
    url: url.toString(),
    expiresAt: Date.now() + 5 * 60_000,
  });
});

/** Response headers passed through from the gateway. */
const PROXY_PASS_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
];
/** Types that could run script if opened top-level on the API origin. */
const ACTIVE_CONTENT_RE = /^(text\/html|application\/xhtml|text\/xml|application\/xml|image\/svg)/i;

/**
 * GET /api/ipfs/proxy/ipfs/<cid>[/path]
 *
 * Streams content from the dedicated gateway, sending PINATA_GATEWAY_TOKEN as
 * the `x-pinata-gateway-token` header so the token never leaves the server.
 * Only CID paths are accepted (no arbitrary upstream URL), redirects are
 * refused, and Range requests pass through for video seeking. Responses are
 * content-addressed, so they can be cached publicly. Content is sandboxed so
 * HTML/SVG pinned to IPFS can't run script on the API origin.
 */
router.get('/proxy/ipfs/*', async (c) => {
  const token = gatewayToken();
  if (!isDedicatedGateway() || !token) return c.json({ error: 'not found' }, 404);
  const prefix = '/proxy/ipfs/';
  const idx = c.req.path.indexOf(prefix);
  const cidPath = idx >= 0 ? decodeURIComponent(c.req.path.slice(idx + prefix.length)) : '';
  if (!cidPath || cidPath.length > 1024 || !CID_PATH_RE.test(cidPath) || cidPath.includes('..')) {
    return c.json({ error: 'invalid ipfs reference' }, 400);
  }

  const headers: Record<string, string> = { 'x-pinata-gateway-token': token };
  const range = c.req.header('range');
  if (range && /^bytes=[0-9,\- ]+$/.test(range)) headers.range = range;

  let upstream: Response;
  try {
    upstream = await fetch(`${gatewayBase()}/ipfs/${cidPath}`, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return c.json({ error: 'gateway unavailable' }, 502);
  }
  if (upstream.status !== 200 && upstream.status !== 206) {
    await upstream.body?.cancel().catch(() => undefined);
    const status = upstream.status === 404 ? 404 : 502;
    return c.json({ error: 'gateway error' }, status);
  }

  const out = new Headers();
  for (const h of PROXY_PASS_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  const type = out.get('content-type') ?? '';
  if (ACTIVE_CONTENT_RE.test(type)) out.set('content-type', 'application/octet-stream');
  out.set('x-content-type-options', 'nosniff');
  out.set('content-security-policy', "default-src 'none'; sandbox");
  out.set('cross-origin-resource-policy', 'cross-origin');
  out.set('cache-control', 'public, max-age=31536000, immutable');
  return new Response(upstream.body, { status: upstream.status, headers: out });
});

export const ipfsRoutes = router;
