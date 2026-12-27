import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// Initialize Sentry early — must be after dotenv so SENTRY_DSN is available
await import('./lib/sentry');

// Must use dynamic import — static imports are hoisted above dotenv.config()
const { initFirebase } = await import('./lib/firebase');
initFirebase();

const { validateEnv } = await import('./lib/env');
const env = validateEnv();

// Dynamic imports — must load after dotenv.config() above
const { serve } = await import('@hono/node-server');
const { trpcServer } = await import('@hono/trpc-server');
const { createContext } = await import('./lib/context');
const { appRouter } = await import('./routers/index');
const { Hono } = await import('hono');
const { cors } = await import('hono/cors');
const { logger } = await import('hono/logger');
const { imageRouter } = await import('./routes/image');
const { authRoutes } = await import('./routes/auth');
const { verifyAuth } = await import('./lib/auth');
const { hasScope } = await import('./lib/apiKeys');
const { securityHeaders } = await import('./middleware/security-headers');
const { rateLimiter, aiRateLimiter } = await import('./middleware/rate-limit');
const { errorHandler } = await import('./middleware/error-handler');
const { redactSecrets } = await import('./lib/redact-secrets');
const { csrfProtection } = await import('./middleware/csrf');
const { z } = await import('zod');

const app = new Hono();

// Global error handler
app.onError(errorHandler);

// Security headers on all responses
app.use('/*', securityHeaders);

// Support comma-separated CORS origins (e.g. "https://loar.fun,https://staging.loar.fun")
const allowedOrigins = (env.CORS_ORIGIN || 'http://localhost:3001')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

// CORS — registered BEFORE metrics/rate-limiting/everything else so it wraps
// the whole chain. #audit finding 2: hono/cors sets Access-Control-Allow-*
// headers on `c.res` before calling `next()`, so it only wins the race if it
// runs *first* — a middleware later in the chain that short-circuits (e.g.
// the rate limiter returning 429 without calling `next()`) never reaches a
// CORS middleware registered after it, so that response goes out with no
// CORS headers at all. Browsers can't read a response without them, so a
// rate-limited request surfaced as an opaque "blocked by CORS policy"
// network error instead of a readable 429 — hiding the real cause for every
// endpoint site-wide once a client crossed the limit.
app.use(
  '/*',
  cors({
    origin: (origin) => {
      // No Origin header = non-browser request (curl, server-to-server).
      // Return null to omit CORS headers entirely — auth middleware
      // enforces access control independently of CORS.
      if (!origin) return null;
      // Reject unknown origins instead of falling back to a default
      return allowedOrigins.includes(origin) ? origin : null;
    },
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
    credentials: true,
  })
);

// ── Prometheus /metrics — registered BEFORE rate limiting and auth so a
// scraper hitting it every 15s doesn't get throttled. Protected by bearer
// token when METRICS_AUTH_TOKEN is set; otherwise open (deploy on a private
// network or behind a reverse-proxy allowlist).
const { renderMetrics } = await import('./lib/metrics');
const { metricsMiddleware } = await import('./middleware/metrics');
app.get('/metrics', async (c) => {
  const expected = process.env.METRICS_AUTH_TOKEN;
  if (expected) {
    const auth = c.req.header('authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (token !== expected) {
      return c.text('Unauthorized', 401);
    }
  }
  const { body, contentType } = await renderMetrics();
  return c.text(body, 200, { 'Content-Type': contentType });
});

// Record request counts + durations for everything else.
app.use('/*', metricsMiddleware());

// Rate limiting: general backstop across every route that doesn't have its
// own dedicated bucket below (notably all of /trpc/*, which carries the bulk
// of normal page-navigation traffic — each route transition fires several
// batched tRPC calls). 100/min was sized back when this bucket was
// (accidentally) shared with every other rateLimiter() mount, so it was
// effectively refilled by ipfs/img/auth traffic too. Now that buckets are
// namespaced (see rate-limit.ts), this one absorbs 100% of /trpc/* traffic
// alone and 100/min turned out too tight for a single active session doing
// normal multi-page navigation — bumped for headroom. Abuse-sensitive routes
// keep their own tight dedicated buckets below regardless of this value.
//
// EXCLUDED: /api/img/* and /api/ipfs/* already have their own dedicated,
// appropriately-sized buckets below (240/min, 120/min — see mounts further
// down) sized for their legitimate high volume. SmartImage fires up to 6
// resize requests per image for its srcset (RESIZE_WIDTHS, see
// apps/web/src/components/SmartImage.tsx), so a single media-heavy page
// (e.g. a universe editor rendering many thumbnails) can burn through
// hundreds of /api/img requests in a burst. Letting those ALSO draw from
// this 300/min blanket meant that burst alone could exhaust it, after which
// completely unrelated /trpc/* batches sharing that IP (credits.getBalance,
// social.getUnreadCount, ...) started 429ing too — surfacing client-side as
// an opaque "Unable to transform response from server" instead of anything
// pointing at image loading.
const blanketLimiter = rateLimiter({ windowMs: 60_000, max: 300, name: 'blanket' });
app.use('/*', async (c, next) => {
  // The resize proxy is called as `/api/img?url=…`, so its path has no trailing slash.
  if (
    c.req.path === '/api/img' ||
    c.req.path.startsWith('/api/img/') ||
    c.req.path.startsWith('/api/ipfs/')
  ) {
    return next();
  }
  return blanketLimiter(c, next);
});

// Resize requests carry a storage URL whose token grants access to the file, so
// it must not reach the logs. The URL is itself a query value: `=` may be encoded.
app.use(
  logger((message, ...rest) =>
    console.log(message.replace(/(token(?:=|%3D))[^&%\s]+/gi, '$1***'), ...rest)
  )
);

// CSRF protection — validate Origin header on mutating requests.
// Must be AFTER CORS (which sets response headers) but BEFORE route handlers.
// Stripe webhook is excluded (uses its own signature verification).
app.use('/*', csrfProtection(allowedOrigins));

// Stripe webhook (must be before body-parsing middleware — needs raw body)
const { stripeWebhookRoutes } = await import('./routes/stripe-webhook');
app.route('/api/stripe', stripeWebhookRoutes);

// ── Auth rate limiting ──────────────────────────────────────────────────────
// Generous blanket backstop across ALL /auth/* routes. This is the ONLY bucket
// the read-only/session endpoints (/auth/me, /auth/refresh, /auth/revoke) draw
// from — sized high on purpose so session polling can never starve the login
// endpoints. The real abuse caps live in the tight per-route buckets below;
// a request consumes from BOTH the matching per-route bucket AND this blanket.
//
// History: this used to be a single 20/min bucket shared by everything, so a
// transient backend 504 + a handful of failed-login retries emptied it and
// locked the user out of logging in with a 429. Per-route isolation prevents
// that cascade while keeping the sensitive endpoints tightly capped.
app.use('/auth/*', rateLimiter({ windowMs: 60_000, max: 120, name: 'auth' }));

// Tight per-route buckets for the sensitive / expensive endpoints. These MUST
// be registered before the route mounts below so the middleware wraps the
// handlers (Hono matches handlers in registration order).
//
// nonce: each call is a Firestore write — an attacker on the shared bucket
//   could otherwise pull ~29k nonces/day per IP, burning quota + outrunning the
//   15-min cleanup sweep. Legit clients call it once per login, so 6/min is ample.
app.use('/auth/nonce', rateLimiter({ windowMs: 60_000, max: 6, name: 'auth-nonce' }));
// verify: SIWE signature verification — wallet-auth entry point. Tighter than
//   the old 20/min blanket; one honest login needs a single call.
app.use('/auth/verify', rateLimiter({ windowMs: 60_000, max: 15, name: 'auth-verify' }));
// register: sends an OTP email — IP backstop for the per-email 3-per-15min cap;
//   blunts cross-email enumeration / mail-bombing from one source. The per-email
//   cap is the real mail-bomb guard, so keep this IP limit loose enough that a
//   few honest retries — or several legit users behind one NAT/CGNAT IP — don't
//   collide and get 429'd mid-signin.
app.use(
  '/auth/circle/register',
  rateLimiter({ windowMs: 60_000, max: 20, name: 'auth-circle-register' })
);
// verify-otp: OTP brute-force backstop (the per-OTP 5-attempt cap also applies).
app.use(
  '/auth/circle/verify-otp',
  rateLimiter({ windowMs: 60_000, max: 15, name: 'auth-circle-verify-otp' })
);
// social: each call verifies a real Google idToken + provisions/looks-up a
//   Circle wallet. 15/min leaves room for a few honest retries during a backend
//   blip without the old lockout, while still capping token-replay abuse.
app.use(
  '/auth/circle/social',
  rateLimiter({ windowMs: 60_000, max: 15, name: 'auth-circle-social' })
);

app.route('/auth', authRoutes);

// Circle Developer Controlled Wallet auth routes (email/social login)
const { circleAuthRoutes } = await import('./routes/circle-auth');
app.route('/auth/circle', circleAuthRoutes);

// SIWS — Sign-In With Solana. Issues JWTs with ns='solana' for users
// connecting via Phantom/Solflare/Backpack. Reuses /auth/nonce upstream and
// the shared /auth/* rate-limit bucket (SIWS verify cost ≈ SIWE verify).
const { siwsAuthRoutes } = await import('./routes/siws-auth');
app.route('/auth/solana', siwsAuthRoutes);

// Solana wallet provisioning + tx status (Circle DCW Solana).
const { solanaRoutes } = await import('./routes/solana');
app.route('/api/solana', solanaRoutes);

// Solana Pay — payment intents + on-chain settlement detection. Tighter
// limit: /status hits Helius RPC, /intent does a Firestore write.
app.use('/api/solana-pay/*', rateLimiter({ windowMs: 60_000, max: 30, name: 'solana-pay' }));
const { solanaPayRoutes } = await import('./routes/solana-pay');
app.route('/api/solana-pay', solanaPayRoutes);

// Squads multisig — Solana parity with Gnosis Safe for shared Universe ownership.
app.use('/api/squads/*', rateLimiter({ windowMs: 60_000, max: 30, name: 'squads' }));
const { squadsRoutes } = await import('./routes/squads');
app.route('/api/squads', squadsRoutes);

// $LOAR cross-chain bridge (EVM ↔ Solana). Custodial backend today; returns
// 503 until bridge env vars are set. Auto-switches to Wormhole NTT when its
// manager contracts are configured.
app.use('/api/bridge/*', rateLimiter({ windowMs: 60_000, max: 20, name: 'bridge' }));
const { bridgeRoutes } = await import('./routes/bridge');
app.route('/api/bridge', bridgeRoutes);
// Boot-time audit: warns if bridge env vars are partially set.
const { auditBridgeConfig } = await import('./lib/bridge-custodial');
auditBridgeConfig();

// Circle transaction proxy — server-side contract execution via Circle KMS
const { txProxyRoutes } = await import('./routes/tx-proxy');
app.route('/api/tx', txProxyRoutes);

// Add image serving routes
app.route('/images', imageRouter);

// Unstoppable Domains reverse-resolve proxy (browser → server → UD).
const { unstoppableRoutes } = await import('./routes/unstoppable');
app.route('/api/ud', unstoppableRoutes);

// ENS — resolver helpers + CCIP-Read gateway for offchain agent subnames.
const { ensRoutes } = await import('./routes/ens');
app.route('/api/ens', ensRoutes);

// Agent self-registration — headless sign-up (keypair signature → scoped API
// key). Unauthenticated and mints keys, so it gets tight per-IP caps; the
// challenge endpoint writes a nonce doc per call.
app.use(
  '/api/agents/challenge',
  rateLimiter({ windowMs: 60_000, max: 10, name: 'agent-challenge' })
);
app.use('/api/agents/register', rateLimiter({ windowMs: 60_000, max: 5, name: 'agent-register' }));
const { agentRoutes } = await import('./routes/agents');
app.route('/api/agents', agentRoutes);

// Universe API — REST mirror of the universeApi tRPC router for game engines
// and art tools (docs/universe-api.md). Reads are cheap; writes can carry up
// to 12MB of base64 (100MB raw on /uploads) and write docs, so they get a
// lower cap. Uploads also have a per-wallet daily byte allowance.
app.use('/v1/universes/*', rateLimiter({ windowMs: 60_000, max: 120, name: 'universe-api' }));
const universeApiWriteLimiter = rateLimiter({
  windowMs: 60_000,
  max: 20,
  name: 'universe-api-write',
});
app.on(['POST', 'PATCH', 'DELETE'], '/v1/universes/*', universeApiWriteLimiter);
// Public, machine-readable description of the routes below (OpenAPI 3.1).
const { buildOpenApiDocument } = await import('./routes/universe-api.openapi');
app.get('/v1/openapi.json', (c) => {
  c.header('Cache-Control', 'public, max-age=300');
  c.header('Access-Control-Allow-Origin', '*');
  return c.json(buildOpenApiDocument());
});
const { universeApiRoutes } = await import('./routes/universe-api');
app.route('/v1/universes', universeApiRoutes);

// x402 — pay-per-call demo settled in USDC on Arc. Each settle is an on-chain
// `transferWithAuthorization` (RPC + gas paid by the platform signer) on an
// UNAUTHENTICATED request. An attacker rotating IPs/addresses on the shared
// 100/min IP bucket could burn RPC quota + gas, so cap /api/x402/* tightly.
app.use('/api/x402/*', rateLimiter({ windowMs: 60_000, max: 15, name: 'x402' }));
const { x402Routes } = await import('./routes/x402');
app.route('/api/x402', x402Routes);

// IPFS URL resolver — server-side Pinata gateway token stays on the server
// (WEB-1). Clients pass an ipfs:// URL or known gateway URL and get back a
// signed gateway URL they can use directly. Public, rate-limited by shared
// IP bucket below.
const { ipfsRoutes } = await import('./routes/ipfs');
// The content proxy serves every IPFS asset on a media-heavy page, so it gets
// its own larger bucket; resolve/gateway-config keep the 120/min one.
const ipfsLimiter = rateLimiter({ windowMs: 60_000, max: 120, name: 'ipfs' });
const ipfsProxyLimiter = rateLimiter({ windowMs: 60_000, max: 600, name: 'ipfs-proxy' });
app.use('/api/ipfs/*', (c, next) =>
  c.req.path.startsWith('/api/ipfs/proxy/') ? ipfsProxyLimiter(c, next) : ipfsLimiter(c, next)
);
// /gateway-config no longer returns PINATA_GATEWAY_TOKEN (clients get the
// /api/ipfs/proxy base instead); it is primed once per session, so a tight
// bucket still costs real clients nothing.
app.use(
  '/api/ipfs/gateway-config',
  rateLimiter({ windowMs: 60_000, max: 10, name: 'ipfs-gateway-config' })
);
app.route('/api/ipfs', ipfsRoutes);

// Image resize proxy (sharp). Powers SmartImage's srcset on the web app —
// snaps requested widths to a fixed ladder, content-negotiates webp/avif,
// LRU-caches in-process. Public, gateway-allowlisted, rate-limited.
const { imgResizeRoutes } = await import('./routes/img-resize');
app.use('/api/img/*', rateLimiter({ windowMs: 60_000, max: 240, name: 'img' }));
app.route('/api/img', imgResizeRoutes);

// Link-preview pages for social crawlers (Open Graph tags + redirect to the SPA).
// Public and cheap, but each hit fans out to the indexer, so keep it rate-limited.
const { shareRoutes } = await import('./routes/share');
app.use('/share/*', rateLimiter({ windowMs: 60_000, max: 120, name: 'share' }));
app.route('/share', shareRoutes);

// Admin cost ledger CSV download (admin-address-gated). Lives outside tRPC
// because tRPC batches JSON — CSV streaming is simpler as a plain REST route.
const { adminCostRoutes } = await import('./routes/admin-cost');
app.route('/api/admin/cost', adminCostRoutes);

// MCP Gateway service endpoints — called by apps/mcp-gateway for per-session
// key minting. Service-key gated (not user-accessible). R2-3: a dedicated tight
// bucket on top of the service-key check — each mint miss is a Firestore write
// + an apiKeys doc, so a leaked MCP_GATEWAY_SERVICE_KEY shouldn't also get the
// blanket 300/min.
app.use('/api/internal/*', rateLimiter({ windowMs: 60_000, max: 30, name: 'mcp-internal' }));
const { mcpGatewayRoutes } = await import('./routes/mcp-gateway');
app.route('/api', mcpGatewayRoutes);

// MCP upload grants. The PUT body is the file; the grant is an HMAC, so this
// route never fetches a caller-supplied URL.
app.use('/api/mcp/upload', rateLimiter({ windowMs: 60_000, max: 20, name: 'mcp-upload' }));
const { mcpUploadRoutes } = await import('./routes/mcp-upload');
app.route('/api', mcpUploadRoutes);

// Paymaster proxy (POST /api/paymaster/sponsor). Pluggable provider —
// pimlico / biconomy based on env. Stricter rate limit because each call
// translates to a vendor-side spend.
app.use('/api/paymaster/*', rateLimiter({ windowMs: 60_000, max: 20, name: 'paymaster' }));
const { paymasterRoutes } = await import('./routes/paymaster');
app.route('/api/paymaster', paymasterRoutes);

// Own-GPU agents (`loar gpu start`). Connecting is open to anyone, so it gets
// its own limits. An agent polls every 3s while its owner decides.
app.use('/api/gpu/connect', rateLimiter({ windowMs: 60_000, max: 5, name: 'gpu-connect' }));
app.use('/api/gpu/connect/poll', rateLimiter({ windowMs: 60_000, max: 60, name: 'gpu-poll' }));
const { gpuAgentRoutes } = await import('./routes/gpu-agent');
app.route('/api/gpu', gpuAgentRoutes);

// Sepolia ETH drip for empty Circle wallets. No-ops with status
// `unconfigured` until SEPOLIA_DRIP_PRIVATE_KEY is set. Tight limit: each
// configured call spends sponsor ETH.
app.use('/api/faucet/*', rateLimiter({ windowMs: 60_000, max: 10, name: 'faucet-drip' }));
const { sepoliaDripRoutes } = await import('./routes/sepolia-drip');
app.route('/api/faucet/sepolia', sepoliaDripRoutes);

/**
 * Sanitize a browser-supplied filename before it reaches any storage backend.
 * See SRV-6: path separators, NULs, leading dots, and oversized names can
 * surprise backends that treat the name as a key. We normalize to
 * `[A-Za-z0-9._-]`, preserve at most one extension, and cap to 128 chars.
 */
function sanitizeUploadFilename(raw: string): string {
  const fallback = 'upload.bin';
  if (typeof raw !== 'string' || raw.length === 0) return fallback;

  // Strip any path components the browser sent (IE does this, some mobile
  // browsers do too) and null/control chars.
  const basename = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex -- intentional: strip null + control chars from uploaded filenames
  const stripped = basename.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!stripped) return fallback;

  const dot = stripped.lastIndexOf('.');
  let name = dot > 0 ? stripped.slice(0, dot) : stripped;
  let ext = dot > 0 ? stripped.slice(dot + 1) : '';

  name = name
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 96);
  ext = ext.replace(/[^A-Za-z0-9]+/g, '').slice(0, 16);

  if (!name) name = 'upload';
  return ext ? `${name}.${ext}` : name;
}

/** Detect MIME type from file magic bytes. Returns null if unrecognised. */
function detectMimeFromMagic(header: Buffer): string | null {
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return 'image/jpeg';
  if (header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47)
    return 'image/png';
  if (header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46) return 'image/gif';
  if (
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x45 &&
    header[10] === 0x42 &&
    header[11] === 0x50
  )
    return 'image/webp';
  if (header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46)
    return 'application/pdf';
  // MP4/QuickTime (ftyp box)
  if (header[4] === 0x66 && header[5] === 0x74 && header[6] === 0x79 && header[7] === 0x70)
    return 'video/mp4';
  // WebM/MKV (EBML header)
  if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3)
    return 'video/webm';
  // MP3 (ID3 tag or sync word)
  if (
    (header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) ||
    (header[0] === 0xff && (header[1] & 0xe0) === 0xe0)
  )
    return 'audio/mpeg';
  // OGG
  if (header[0] === 0x4f && header[1] === 0x67 && header[2] === 0x67 && header[3] === 0x53)
    return 'audio/ogg';
  // FLAC
  if (header[0] === 0x66 && header[1] === 0x4c && header[2] === 0x61 && header[3] === 0x43)
    return 'audio/flac';
  // WAV (RIFF + WAVE)
  if (
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x41 &&
    header[10] === 0x56 &&
    header[11] === 0x45
  )
    return 'audio/wav';
  return null;
}

// Direct file upload endpoint (multipart form, bypasses tRPC for large files)
// Stricter rate limit: 10 uploads per minute per IP
app.use('/api/upload', rateLimiter({ windowMs: 60_000, max: 10, name: 'upload' }));
app.post('/api/upload', async (c) => {
  const { getCookie } = await import('hono/cookie');
  const cookieToken = getCookie(c, 'siwe-session');
  const user = await verifyAuth(c.req.raw.headers, cookieToken);
  if (!user) {
    return c.json({ code: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
  }
  // Same scope as storage.upload, so a read-only key cannot write files.
  if (!hasScope(user.apiKeyPermissions, 'generation.create')) {
    return c.json(
      { code: 'FORBIDDEN', message: 'API key lacks required permission: generation.create' },
      403
    );
  }

  try {
    const body = await c.req.parseBody();
    const file = body['file'];

    if (!(file instanceof File)) {
      return c.json({ code: 'BAD_REQUEST', message: 'No file provided' }, 400);
    }

    // Server-side magic byte validation — don't trust client-supplied MIME types
    const headerBytes = Buffer.from(await file.slice(0, 12).arrayBuffer());
    const detectedMime = detectMimeFromMagic(headerBytes);

    // When magic byte detection succeeds, use the detected MIME. When it fails,
    // cross-check the client-supplied MIME against the file extension to prevent
    // MIME spoofing (e.g. uploading an executable with a fake image/png type).
    let clientMime: string;
    if (detectedMime) {
      clientMime = detectedMime;
    } else {
      // Magic detection failed — validate that client MIME is consistent with extension
      const extMimeMap: Record<string, string[]> = {
        jpg: ['image/jpeg'],
        jpeg: ['image/jpeg'],
        png: ['image/png'],
        gif: ['image/gif'],
        webp: ['image/webp'],
        mp4: ['video/mp4', 'video/quicktime'],
        mov: ['video/quicktime', 'video/mp4'],
        webm: ['video/webm'],
        avi: ['video/x-msvideo'],
        mkv: ['video/x-matroska'],
        mp3: ['audio/mpeg'],
        wav: ['audio/wav', 'audio/x-wav'],
        ogg: ['audio/ogg'],
        flac: ['audio/flac'],
        pdf: ['application/pdf'],
        // SVG removed: admin-moderation UI opens the stored URL via
        // <a target="_blank"> on user-controlled IPFS gateway domains, and
        // SVG is a script-executing format. Rasterize client-side or accept
        // as a sandboxed preview only — not as a generic upload target.
      };
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const expectedMimes = extMimeMap[ext];
      if (expectedMimes && file.type && !expectedMimes.includes(file.type)) {
        return c.json(
          {
            code: 'BAD_REQUEST',
            message: `MIME type "${file.type}" does not match file extension ".${ext}"`,
          },
          400
        );
      }
      clientMime = file.type || 'application/octet-stream';
    }

    const allowedMimeTypes = new Set([
      // Video
      'video/mp4',
      'video/webm',
      'video/quicktime',
      'video/x-msvideo',
      'video/x-matroska',
      // Raster images
      'image/jpeg',
      'image/png',
      'image/gif',
      'image/webp',
      'image/tiff',
      'image/bmp',
      'image/avif',
      'image/heic',
      'image/heif',
      // Design formats with standard MIME types
      'image/vnd.adobe.photoshop',
      'image/x-xcf',
      'application/postscript',
      // 3D models
      'model/gltf+json',
      'model/gltf-binary',
      'model/obj',
      'model/stl',
      // Audio
      'audio/mpeg',
      'audio/wav',
      'audio/x-wav',
      'audio/ogg',
      'audio/flac',
      'audio/aac',
      'audio/mp4',
      // Documents / reference
      'application/pdf',
    ]);
    // Extensions for proprietary art formats browsers report as application/octet-stream
    const allowedBinaryExtensions = new Set([
      // 3D / animation
      'blend',
      'fbx',
      'ma',
      'mb',
      'max',
      'c4d',
      'zpr',
      'ztl',
      'dae',
      'abc',
      '3ds',
      'lwo',
      // Design app native
      'psd',
      'psb',
      'kra',
      'clip',
      'procreate',
      'sketch',
      'afdesign',
      'afphoto',
      'afpub',
      'cdr',
      // Texture / HDR
      'exr',
      'hdr',
      'tga',
      'dds',
    ]);
    const fileExt = file.name.split('.').pop()?.toLowerCase() ?? '';
    const isOctetStream = clientMime === 'application/octet-stream' || clientMime === '';
    if (
      !allowedMimeTypes.has(clientMime) &&
      !(isOctetStream && allowedBinaryExtensions.has(fileExt))
    ) {
      return c.json(
        { code: 'BAD_REQUEST', message: `Unsupported file type: ${clientMime || fileExt}` },
        400
      );
    }

    if (file.size > 200 * 1024 * 1024) {
      return c.json({ code: 'PAYLOAD_TOO_LARGE', message: 'File too large (max 200MB)' }, 413);
    }

    const { getStorageManager } = await import('./services/storage');
    const manager = getStorageManager();
    const buffer = Buffer.from(await file.arrayBuffer());

    // Pre-upload: compute local perceptual hash for dedup / copyright lookup.
    // CSAM vendor scan runs post-upload against the hosted URL (vendors need
    // a fetch-able URL, and base64 payloads blow past their size limits).
    let fingerprintHash: string | undefined;
    if (clientMime.startsWith('image/') || clientMime.startsWith('video/')) {
      try {
        const { scanUpload } = await import('./services/fingerprint');
        const verdict = await scanUpload({
          url: '',
          bytes: buffer,
          mimeType: clientMime,
          kind: clientMime.startsWith('video/') ? 'video' : 'image',
        });
        fingerprintHash = verdict.fingerprint?.hash;
      } catch (err) {
        console.warn('[upload] pre-upload fingerprint failed:', err);
      }
    }

    // SRV-6: sanitize the browser-supplied filename before passing it to any
    // storage backend. Previous code forwarded `file.name` verbatim, leaving
    // path separators, NULs, control chars, and oversized names to the
    // backend's own (sometimes permissive) handling. Normalize to a small
    // ASCII-safe set and cap length; extension is preserved when present.
    const sanitizedFilename = sanitizeUploadFilename(file.name);

    // CSAM gate: scan the bytes before storing, so no URL exists for content
    // that has not passed. Fails closed (see lib/upload-gate).
    const { assertUploadSafe, UploadBlockedError } = await import('./lib/upload-gate');
    try {
      await assertUploadSafe({
        bytes: buffer,
        declaredMime: clientMime,
        uploaderUid: user.uid,
        source: 'api-upload',
      });
    } catch (err) {
      if (err instanceof UploadBlockedError) {
        return c.json(
          { code: err.code, message: err.message },
          err.code === 'CSAM_BLOCKED' ? 422 : 503
        );
      }
      throw err;
    }

    const manifest = await manager.upload(buffer, sanitizedFilename, clientMime);

    return c.json({
      manifest,
      ...(fingerprintHash ? { fingerprint: { algorithm: 'ahash', hash: fingerprintHash } } : {}),
    });
  } catch (error) {
    console.error('Direct upload error:', error);
    return c.json(
      {
        code: 'INTERNAL_SERVER_ERROR',
        message: `Upload failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      },
      500
    );
  }
});

// ── Clip / episode download proxy ──────────────────────────────────
// Fixes what the old ad-hoc `<a download>` links couldn't guarantee: a real
// `Content-Disposition: attachment` response header so the browser actually
// saves a file instead of navigating to it (remote hosts don't reliably set
// this themselves, and the `download` attribute is ignored cross-origin).
// Works for any clip URL — generated, merged, or imported — and for an
// episode's final `exportUrl`.
//
// SRV/F3: this route streams the fetched bytes straight back to the caller, so
// an unauthenticated + unbounded `url` param is an open forward proxy (traffic
// laundering through the server IP) and — via a DNS-rebinding race — an
// internal-network probe. Hardening:
//   1. Require a valid session (same bar as every other authed route).
//   2. Only proxy hosts LOAR actually serves media from (isAllowedMediaHost).
//   3. Fetch via safeFetch(), which pins the validated IP through the TCP
//      connect so DNS cannot rebind between the check and the request (F2).
app.use('/api/clips/download', rateLimiter({ windowMs: 60_000, max: 30, name: 'clips-download' }));
app.get('/api/clips/download', async (c) => {
  const url = c.req.query('url');
  const filenameParam = c.req.query('filename');
  if (!url) {
    return c.json({ code: 'BAD_REQUEST', message: 'Missing url' }, 400);
  }

  const { getCookie } = await import('hono/cookie');
  const authedUser = await verifyAuth(c.req.raw.headers, getCookie(c, 'siwe-session'));
  if (!authedUser) {
    return c.json({ code: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
  }

  const { isAllowedMediaHost } = await import('./lib/media-hosts');
  if (!isAllowedMediaHost(url)) {
    return c.json({ code: 'FORBIDDEN', message: 'URL host is not an allowed media host' }, 403);
  }

  try {
    const { safeFetch } = await import('./lib/url-validator');

    const upstream = await safeFetch(url, {
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    });
    if (!upstream.ok || !upstream.body) {
      return c.json(
        { code: 'BAD_GATEWAY', message: `Upstream fetch failed: HTTP ${upstream.status}` },
        502
      );
    }

    let pathname = '';
    try {
      pathname = new URL(url).pathname;
    } catch {
      /* host already validated above; ignore */
    }
    const rawName = filenameParam || pathname.split('/').pop() || 'clip.mp4';
    const safeName = sanitizeUploadFilename(rawName);
    const contentLength = upstream.headers.get('content-length');

    c.header('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
    c.header('Content-Disposition', `attachment; filename="${safeName}"`);
    if (contentLength) c.header('Content-Length', contentLength);

    return c.body(upstream.body);
  } catch (error) {
    console.error('Clip download proxy error:', error);
    return c.json(
      {
        code: 'INTERNAL_SERVER_ERROR',
        message: `Download failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      },
      500
    );
  }
});

// ── Public DMCA takedown REST endpoint ─────────────────────────────
// External reporters can't use tRPC, so this mirrors moderation.submitTakedown as REST.
// Strict rate limit: 3 requests per minute per IP to prevent mass-flagging abuse
app.use('/api/takedown', rateLimiter({ windowMs: 60_000, max: 3, name: 'takedown' }));
app.post('/api/takedown', async (c) => {
  // Enforces 17 U.S.C. § 512(c)(3)(A) statutory elements. See moderation
  // router for the same schema applied to the tRPC path.
  const takedownSchema = z.object({
    contentId: z.string().min(1),
    claimantName: z.string().min(1).max(200),
    claimantEmail: z.string().email(),
    claimantAddress: z.string().min(10).max(500), // § 512(c)(3)(A)(iv)
    claimantPhone: z.string().min(7).max(30), // § 512(c)(3)(A)(iv)
    copyrightWork: z.string().min(1).max(500),
    explanation: z.string().min(20).max(5000),
    goodFaith: z.literal(true), // § 512(c)(3)(A)(v)
    swornStatement: z.literal(true), // § 512(c)(3)(A)(vi)
    signature: z.string().min(2).max(200), // § 512(c)(3)(A)(i)
  });

  try {
    const body = await c.req.json();
    const parsed = takedownSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          code: 'BAD_REQUEST',
          message: 'Validation failed',
          errors: parsed.error.flatten().fieldErrors,
        },
        400
      );
    }
    const {
      contentId,
      claimantName,
      claimantEmail,
      claimantAddress,
      claimantPhone,
      copyrightWork,
      explanation,
      signature,
    } = parsed.data;

    // § 512(c)(3)(A)(i) identity binding — see moderation.submitTakedown.
    const sigLc = signature.trim().toLowerCase();
    const nameLc = claimantName.trim().toLowerCase();
    if (sigLc !== nameLc) {
      return c.json(
        { code: 'BAD_REQUEST', message: 'Signature must match the claimant name exactly.' },
        400
      );
    }

    const { firebaseAvailable: fbAvail, db: fireDb } = await import('./lib/firebase');
    if (!fbAvail || !fireDb) {
      return c.json({ code: 'SERVICE_UNAVAILABLE', message: 'Service not available' }, 503);
    }

    const claimantEmailLower = claimantEmail.toLowerCase();

    // Rate limit per claimant email (5/day) + per-contentId flood cap (5/h)
    // via shared limiter store. The per-content bucket is the censorship-
    // flood defense — disposable-email rotation bypasses per-email alone.
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const recentByEmail = await fireDb
      .collection('takedownRequests')
      .where('claimantEmailLower', '==', claimantEmailLower)
      .where('createdAt', '>=', oneDayAgo)
      .limit(5)
      .get();
    if (recentByEmail.size >= 5) {
      return c.json(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many takedown requests from this email. Try again tomorrow.',
        },
        429
      );
    }
    const { consumeRateLimit } = await import('./middleware/rate-limit');
    const { blocked: contentBlocked } = await consumeRateLimit(
      `takedown:content:${contentId}`,
      60 * 60 * 1000,
      5
    );
    if (contentBlocked) {
      return c.json(
        {
          code: 'TOO_MANY_REQUESTS',
          message:
            'This content has received several takedown notices recently. Please try again later.',
        },
        429
      );
    }

    const now = new Date();
    const request = {
      contentId,
      claimantName,
      claimantEmail,
      claimantEmailLower,
      claimantAddress,
      claimantPhone,
      copyrightWork,
      explanation,
      signature,
      goodFaithAttested: true,
      swornAttested: true,
      status: 'pending',
      createdAt: now.toISOString(),
    };

    const ref = await fireDb.collection('takedownRequests').add(request);

    // Do NOT auto-flag content on takedown submission. The tRPC path deliberately
    // omits this step to prevent abuse of the DMCA process for censorship.
    // Content status transitions require admin review via admin.moderation.*.

    return c.json({
      id: ref.id,
      status: 'pending',
      message: 'Takedown request received. We will review within 72 hours.',
    });
  } catch (error) {
    console.error('DMCA takedown error:', error);
    return c.json(
      { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to process takedown request' },
      500
    );
  }
});

// ── Public DMCA counter-notice REST endpoint (no auth required) ──────
// Respondents can file a counter-notice to dispute a takedown per 17 U.S.C. § 512(g).
// Rate limit: 3 requests per minute per IP
app.use('/api/counter-notice', rateLimiter({ windowMs: 60_000, max: 3, name: 'counter-notice' }));
app.post('/api/counter-notice', async (c) => {
  const counterNoticeSchema = z.object({
    takedownRequestId: z.string().min(1),
    respondentName: z.string().min(1).max(200),
    respondentEmail: z.string().email(),
    respondentAddress: z.string().min(10).max(500), // Physical address required by DMCA
    explanation: z.string().min(50).max(5000),
    consentToJurisdiction: z.literal(true),
    perjuryStatement: z.literal(true),
  });

  try {
    // Require authenticated wallet: the § 512(g) counter-notice must come from
    // the subscriber whose content was flagged, not an anonymous caller.
    const { getCookie } = await import('hono/cookie');
    const authedUser = await verifyAuth(c.req.raw.headers, getCookie(c, 'siwe-session'));
    if (!authedUser) {
      return c.json({ code: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
    }
    if (authedUser.apiKeyId) {
      return c.json(
        { code: 'FORBIDDEN', message: 'This route requires a session token, not an API key' },
        403
      );
    }

    const body = await c.req.json();
    const parsed = counterNoticeSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          code: 'BAD_REQUEST',
          message: 'Validation failed',
          errors: parsed.error.flatten().fieldErrors,
        },
        400
      );
    }
    const { takedownRequestId, respondentName, respondentEmail, respondentAddress, explanation } =
      parsed.data;

    const { firebaseAvailable: fbAvail, db: fireDb } = await import('./lib/firebase');
    if (!fbAvail || !fireDb) {
      return c.json({ code: 'SERVICE_UNAVAILABLE', message: 'Service not available' }, 503);
    }

    // Verify the referenced takedown request exists
    const takedownDoc = await fireDb.collection('takedownRequests').doc(takedownRequestId).get();
    if (!takedownDoc.exists) {
      return c.json({ code: 'NOT_FOUND', message: 'Takedown request not found' }, 404);
    }

    // Only the owner of the flagged content may file a counter-notice. This
    // prevents anonymous bulk counter-notices that would flip takedown state
    // and trigger the dmca-putback cron against content the caller has no
    // claim to.
    const td = takedownDoc.data() as { contentId?: string } | undefined;
    if (!td?.contentId) {
      return c.json({ code: 'NOT_FOUND', message: 'Takedown is missing target content' }, 404);
    }
    const contentDoc = await fireDb.collection('content').doc(td.contentId).get();
    const contentCreatorUid = contentDoc.data()?.creatorUid as string | undefined;
    if (!contentCreatorUid || contentCreatorUid.toLowerCase() !== authedUser.uid.toLowerCase()) {
      return c.json(
        { code: 'FORBIDDEN', message: 'Only the content owner may file a counter-notice' },
        403
      );
    }

    // Prevent duplicate counter-notices for the same takedown from the same
    // email. Firestore `where` is case-sensitive, so we dedup on a normalized
    // lowercase copy — an attacker otherwise bypasses dedup by varying case
    // ("Owner@X" vs "owner@x") and spams the claimant with repeat notices.
    const respondentEmailLower = respondentEmail.toLowerCase();
    const existing = await fireDb
      .collection('counterNotices')
      .where('takedownRequestId', '==', takedownRequestId)
      .where('respondentEmailLower', '==', respondentEmailLower)
      .limit(1)
      .get();
    if (!existing.empty) {
      return c.json(
        {
          code: 'CONFLICT',
          message: 'A counter-notice for this takedown from this email already exists',
        },
        409
      );
    }

    const now = new Date();
    const counterNotice = {
      takedownRequestId,
      respondentName,
      respondentEmail,
      respondentEmailLower,
      respondentAddress,
      explanation,
      status: 'pending', // pending | reviewed | rejected
      createdAt: now.toISOString(),
    };

    const ref = await fireDb.collection('counterNotices').add(counterNotice);

    // Update the original takedown request status
    await fireDb.collection('takedownRequests').doc(takedownRequestId).update({
      status: 'counter_notice_received',
      counterNoticeId: ref.id,
      counterNoticeReceivedAt: now.toISOString(),
    });

    // § 512(g)(2)(B): notify the original claimant so they have a fair
    // chance to file a court action before the hold period expires.
    // Fire-and-forget — the counter-notice is already durably stored;
    // email failures are an operator concern, not a user-facing one.
    try {
      const td = takedownDoc.data() as {
        contentId?: string;
        claimantName?: string;
        claimantEmail?: string;
        copyrightWork?: string;
        createdAt?: string;
      };
      if (td.claimantEmail) {
        const { emailCounterNoticeToClaimant } = await import('./lib/dmca-email');
        void emailCounterNoticeToClaimant(
          {
            id: takedownRequestId,
            contentId: td.contentId ?? '',
            claimantName: td.claimantName,
            claimantEmail: td.claimantEmail,
            copyrightWork: td.copyrightWork,
            createdAt: td.createdAt ?? now.toISOString(),
          },
          {
            id: ref.id,
            respondentName,
            respondentEmail,
            respondentAddress,
            explanation,
            createdAt: now.toISOString(),
          }
        );
      }
    } catch (emailErr) {
      console.warn('[dmca] counter-notice email dispatch failed:', emailErr);
    }

    return c.json({
      id: ref.id,
      status: 'pending',
      message:
        'Counter-notice received. Under DMCA § 512(g), the original claimant has 10-14 business days ' +
        'to file a court action. If no action is filed, the content may be restored.',
    });
  } catch (error) {
    console.error('DMCA counter-notice error:', error);
    return c.json(
      { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to process counter-notice' },
      500
    );
  }
});

// ── Takedown status endpoint ─────────────────────────────────────────
// Gated to parties with standing: the content owner, the original claimant
// (matched by verified email), or an admin. Previously anonymous — leaking
// takedown IDs lets an attacker use `/api/counter-notice` to flip state on
// arbitrary takedowns, and discloses DMCA dispute correlation with content.
app.get('/api/takedown/:id/status', async (c) => {
  try {
    const takedownId = c.req.param('id');

    const { firebaseAvailable: fbAvail, db: fireDb } = await import('./lib/firebase');
    if (!fbAvail || !fireDb) {
      return c.json({ code: 'SERVICE_UNAVAILABLE', message: 'Service not available' }, 503);
    }

    const { getCookie } = await import('hono/cookie');
    const authedUser = await verifyAuth(c.req.raw.headers, getCookie(c, 'siwe-session'));
    if (!authedUser) {
      return c.json({ code: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
    }
    if (authedUser.apiKeyId) {
      return c.json(
        { code: 'FORBIDDEN', message: 'This route requires a session token, not an API key' },
        403
      );
    }

    const takedownDoc = await fireDb.collection('takedownRequests').doc(takedownId).get();
    if (!takedownDoc.exists) {
      return c.json({ code: 'NOT_FOUND', message: 'Takedown request not found' }, 404);
    }

    const takedown = takedownDoc.data()!;
    const contentId: string | undefined = takedown.contentId;
    let contentCreatorUid: string | undefined;
    if (contentId) {
      const contentDoc = await fireDb.collection('content').doc(contentId).get();
      contentCreatorUid = contentDoc.data()?.creatorUid;
    }

    // SRV-9: delegate to the authoritative allowlist in lib/trpc.ts so there
    // is exactly one parser. Previously every takedown-status call re-split
    // the env vars; any future tightening of admin rules only needs to touch
    // the single isAdminAddress helper.
    const { isAdminAddress } = await import('./lib/trpc');
    const callerAddr = authedUser.address ?? authedUser.uid;
    const isAdmin = isAdminAddress(callerAddr);

    const isContentOwner =
      !!contentCreatorUid && contentCreatorUid.toLowerCase() === authedUser.uid.toLowerCase();

    if (!isAdmin && !isContentOwner) {
      // Return 404 (not 403) so status lookups don't double as existence oracles.
      return c.json({ code: 'NOT_FOUND', message: 'Takedown request not found' }, 404);
    }

    const result: Record<string, unknown> = {
      id: takedownId,
      status: takedown.status,
      createdAt: takedown.createdAt,
      contentId: takedown.contentId,
    };

    // Include counter-notice info if one exists
    if (takedown.counterNoticeId) {
      const cnDoc = await fireDb.collection('counterNotices').doc(takedown.counterNoticeId).get();
      if (cnDoc.exists) {
        const cn = cnDoc.data()!;
        result.counterNotice = {
          id: cnDoc.id,
          status: cn.status,
          createdAt: cn.createdAt,
        };
      }
    }

    return c.json(result);
  } catch (error) {
    console.error('Takedown status error:', error);
    return c.json(
      { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to fetch takedown status' },
      500
    );
  }
});

// AI generation per-route rate limits — tiered by provider cost + latency so
// expensive paths can't drain the worker queue or the provider's per-key QPS
// budget. Per-IP + per-wallet buckets, plus a 200/day ceiling (in rate-limit.ts).
//
// Tuning notes:
//  - Limits are per-minute. The 200/day wallet ceiling is shared across
//    everything, so raising a single route's /min does not uncap overall spend.
//  - Several routes below (studio, episodes, editing, lipsync, sceneAudio,
//    cutdown, characterPipeline) were previously UNLIMITED beyond the global
//    100/min IP — a hole in the abuse surface. Adding starter limits here;
//    tune after observing real usage on the Board 2 Grafana panel.
// One mount on /trpc/* with a tier table — NOT one Hono glob per router:
// a batched call (`/trpc/credits.getBalance,generation.x`) only matches the
// glob of its FIRST procedure, so per-router mounts were skipped by any batch
// led by a cheap call (audit R4-2). `aiRateLimiter` splits the batch and
// charges every AI mutation in it. Entries ending in '.' are router prefixes.
app.use(
  '/trpc/*',
  aiRateLimiter([
    { match: 'generation.', windowMs: 60_000, max: 3 }, // video ~$0.25, 2–5 min
    { match: 'studio.', windowMs: 60_000, max: 2 }, // orchestrator — fans out
    { match: 'characterPipeline.', windowMs: 60_000, max: 2 }, // full pipeline ~$0.34
    // Only the heavy script→clips generator burns AI budget. Read-only routes
    // (`feed`, `get`, `list`, `topUniverses`) and status polls must not share
    // this bucket — the home page rail polls `episodes.feed`.
    { match: 'episodes.generateFromScript', windowMs: 60_000, max: 2 },
    { match: 'cutdown.', windowMs: 60_000, max: 5 }, // video reframe, medium-heavy
    { match: 'threed.', windowMs: 60_000, max: 5 }, // Meshy polling, ~$0.15
    { match: 'lipsync.', windowMs: 60_000, max: 10 }, // medium
    { match: 'editing.', windowMs: 60_000, max: 15 }, // inpaint/upscale, varies
    { match: 'sceneAudio.', windowMs: 60_000, max: 10 }, // medium
    { match: 'audio.', windowMs: 60_000, max: 20 }, // music gen ~15s
    { match: 'voice.', windowMs: 60_000, max: 30 }, // TTS, short + cheap
    { match: 'image.', windowMs: 60_000, max: 30 }, // image gen ~$0.04, fast
    // Headless pipeline render spends the caller's BYOK quota. Compile,
    // canon, and asset registration are not in this tier.
    { match: 'pipeline.render', windowMs: 60_000, max: 10 },
    // Was UNLIMITED beyond the global IP cap until the Lab feature audit
    // (2026-08-23) — zai.* carries 8 expensiveProcedure mutations including
    // Veo video generation. Tiered like generation.*.
    { match: 'zai.', windowMs: 60_000, max: 5 },
    // VLM runs on the platform Google key (not BYOK) — audit R4-7.
    { match: 'vlm.', windowMs: 60_000, max: 20 },
  ])
);

// ── Job status SSE (real-time generation progress) ───────────────────
const { jobStatusRouter } = await import('./routes/job-status');
app.route('/api/jobs', jobStatusRouter);

// ── SSE: Real-time collaboration stream ──────────────────────────────
app.get('/api/collaboration/stream/:entityId', async (c) => {
  const entityId = c.req.param('entityId');
  if (!entityId) return c.json({ error: 'entityId required' }, 400);

  // Auth check — extract cookie token from Hono context
  let user: any;
  try {
    const { getCookie } = await import('hono/cookie');
    const cookieToken = getCookie(c, 'siwe-session');
    const headers = new Headers();
    const apiKey = c.req.header('X-API-Key');
    if (apiKey) headers.set('X-API-Key', apiKey);
    const authHeader = c.req.header('Authorization');
    if (authHeader) headers.set('Authorization', authHeader);
    user = await verifyAuth(headers, cookieToken);
    if (!user) return c.json({ error: 'Unauthorized' }, 401);
  } catch {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const { db: fireDb } = await import('./lib/firebase');
  if (!fireDb) return c.json({ error: 'Firebase not configured' }, 503);

  // Verify the user has access to this entity (must be creator or public)
  const entityDoc = await fireDb.collection('entities').doc(entityId).get();
  if (!entityDoc.exists) return c.json({ error: 'Entity not found' }, 404);
  const entityData = entityDoc.data()!;
  const isOwner = entityData.creatorUid?.toLowerCase() === user.uid.toLowerCase();
  const isPublic = entityData.visibility !== 'private';
  if (!isOwner && !isPublic) {
    return c.json({ error: 'You do not have access to this entity' }, 403);
  }

  // Set up SSE
  c.header('Content-Type', 'text/event-stream');
  c.header('Cache-Control', 'no-cache');
  c.header('Connection', 'keep-alive');

  const ALLOWED_SSE_EVENTS = new Set([
    'entity_update',
    'presence',
    'locks',
    'connected',
    'heartbeat',
  ]);

  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (event: string, data: any) => {
        if (!ALLOWED_SSE_EVENTS.has(event)) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      // Watch entity document for changes
      const entityUnsub = fireDb
        .collection('entities')
        .doc(entityId)
        .onSnapshot(
          (snap) => {
            if (snap.exists) {
              send('entity_update', { id: snap.id, ...snap.data() });
            }
          },
          (err) => {
            console.error('Entity snapshot error:', err);
          }
        );

      // Watch edit sessions for this entity
      const sessionsUnsub = fireDb
        .collection('editSessions')
        .where('entityId', '==', entityId)
        .where('status', '==', 'active')
        .onSnapshot(
          (snap) => {
            const editors = snap.docs.map((doc) => ({
              sessionId: doc.data().sessionId,
              userId: doc.data().userId,
              displayName: doc.data().displayName,
              activeField: doc.data().activeField,
              walletAddress: doc.data().walletAddress,
            }));
            send('presence', { editors });
          },
          (err) => {
            console.error('Sessions snapshot error:', err);
          }
        );

      // Watch field locks
      const locksUnsub = fireDb
        .collection('fieldLocks')
        .doc(entityId)
        .onSnapshot(
          (snap) => {
            if (snap.exists) {
              const locks: Record<string, any> = {};
              const data = snap.data() || {};
              for (const [field, lock] of Object.entries(data)) {
                if (field === '_entityId') continue;
                locks[field] = {
                  userId: (lock as any).userId,
                  displayName: (lock as any).displayName,
                };
              }
              send('locks', { lockedFields: locks });
            }
          },
          (err) => {
            console.error('Locks snapshot error:', err);
          }
        );

      // Send initial heartbeat
      send('connected', { entityId, userId: user.uid });

      // Heartbeat every 30s to keep connection alive
      const heartbeatInterval = setInterval(() => {
        try {
          send('heartbeat', { ts: Date.now() });
        } catch {
          clearInterval(heartbeatInterval);
        }
      }, 30_000);

      // Cleanup on disconnect
      c.req.raw.signal.addEventListener('abort', () => {
        entityUnsub();
        sessionsUnsub();
        locksUnsub();
        clearInterval(heartbeatInterval);
      });
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
});

app.use(
  '/trpc/*',
  trpcServer({
    router: appRouter,
    createContext: (_opts, context) => {
      return createContext({ context });
    },
    /**
     * tRPC catches procedure errors internally and serialises them to the
     * client, so they never reach Hono's app.onError. Without this hook a 500
     * left nothing in the logs but the access-log line — a real provider
     * failure (e.g. Veo returning 404 for a model id) was undiagnosable from
     * the server side and had to be reverse-engineered from the client.
     *
     * Only INTERNAL_SERVER_ERROR is logged: the 4xx-mapped codes (UNAUTHORIZED,
     * BAD_REQUEST, ...) are expected control flow and would drown the signal.
     * `error.cause` carries the underlying provider error; it is redacted
     * because provider messages sometimes echo the request, including keys.
     */
    onError: ({ error, path, type }) => {
      if (error.code !== 'INTERNAL_SERVER_ERROR') return;
      const cause = error.cause instanceof Error ? error.cause : undefined;
      // A user dispatching without a BYOK key is expected control flow (the
      // client shows the add-key modal), not a bug — same treatment as
      // FeatureDisabledError in lib/feature-guards.ts. Skip the noisy
      // 500-shaped log + Sentry report for it.
      if (cause?.name === 'NoKeyAvailableError') return;
      console.error(
        `[trpc] ${type} ${path ?? '<unknown>'} failed: ` +
          redactSecrets(cause?.message ?? error.message)
      );
      if (cause?.stack) console.error(redactSecrets(cause.stack));
      void import('./lib/sentry').then(({ captureException, sentryEnabled }) => {
        if (sentryEnabled) captureException(cause ?? error, { extra: { path, type } });
      });
    },
  })
);

app.get('/', (c) => {
  return c.text('OK');
});

/**
 * Bound a health probe so a hung dependency cannot hang the whole endpoint.
 *
 * Every check below talks to Redis, and none of the underlying clients carry a
 * timeout: ioredis queues commands while a connection is down (enableOfflineQueue
 * defaults to true), so `ping()` on a silently-dropped socket never settles.
 * With no deadline here, `/health` hung indefinitely — past Railway's 30s
 * healthcheckTimeout — so the platform marked healthy deploys as failed and
 * restart-looped them. A probe must always answer; "degraded" is an answer,
 * hanging is not.
 */
const HEALTH_CHECK_TIMEOUT_MS = 3_000;

function withHealthTimeout<T>(p: Promise<T>, fallback: T): Promise<T> {
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), HEALTH_CHECK_TIMEOUT_MS)),
  ]);
}

app.get('/health', async (c) => {
  const { firebaseAvailable } = await import('./lib/firebase');
  const { getPricingStatus } = await import('./services/pricing/heartbeat');
  const { isRedisHealthy } = await import('./lib/redis');

  const redisHealthy = await withHealthTimeout(isRedisHealthy(), false);

  const checks: Record<string, string> = {
    firebase: firebaseAvailable ? 'ok' : 'degraded',
    redis: process.env.REDIS_URL ? (redisHealthy ? 'ok' : 'degraded') : 'not_configured',
  };

  // Queue metrics (if Redis is configured)
  let queueMetrics: any = null;
  let circuitBreakers: any = null;
  if (process.env.REDIS_URL) {
    try {
      const { getQueueMetrics } = await import('./lib/queue');
      queueMetrics = await withHealthTimeout(getQueueMetrics(), null);
      checks.queue = queueMetrics ? (queueMetrics.healthy ? 'ok' : 'degraded') : 'degraded';
    } catch {
      checks.queue = 'not_initialized';
    }

    try {
      const { getAllCircuitStates } = await import('./lib/circuit-breaker');
      circuitBreakers = await withHealthTimeout(getAllCircuitStates(), null);
    } catch {
      // Not initialized yet
    }
  }

  const status = Object.values(checks).every(
    (v) => v === 'ok' || v === 'not_configured' || v === 'not_initialized'
  )
    ? 'healthy'
    : 'degraded';

  return c.json({
    status,
    service: 'loar-server',
    version: process.env.npm_package_version || '0.0.0',
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    env: env.NODE_ENV,
    checks,
    pricing: getPricingStatus(),
    ...(queueMetrics ? { queue: queueMetrics } : {}),
    ...(circuitBreakers && Object.keys(circuitBreakers).length > 0 ? { circuitBreakers } : {}),
  });
});

// ── Start generation worker (in-process, if Redis configured) ─────────
if (process.env.REDIS_URL) {
  if (process.env.GENERATION_WORKER_DISABLED !== 'true') {
    import('./workers/generation.worker')
      .then(({ startGenerationWorker, startUploadWorker }) => {
        const concurrency = parseInt(process.env.WORKER_CONCURRENCY || '5', 10);
        startGenerationWorker(concurrency);
        startUploadWorker(Math.max(1, Math.min(concurrency, 4)));
      })
      .catch((err) => console.warn('[worker] Failed to start generation worker:', err));
  }

  // VLM worker — only spins up when GOOGLE_API_KEY is present, since every
  // kind of VLM job requires Gemini access. Opt out via VLM_WORKER_DISABLED=true.
  if (process.env.GOOGLE_API_KEY && process.env.VLM_WORKER_DISABLED !== 'true') {
    import('./workers/vlm.worker')
      .then(({ startVlmWorker }) => startVlmWorker())
      .catch((err) => console.warn('[vlm-worker] Failed to start VLM worker:', err));
  }

  // Webhook worker — delivers signed POSTs for MCP agent integration. Only
  // starts when WEBHOOK_SIGNING_SECRET is configured; otherwise enqueue calls
  // are silent no-ops and the worker would have nothing to sign.
  // See docs/prd-mcp-integration.md §2.
  if (process.env.WEBHOOK_SIGNING_SECRET) {
    import('./workers/webhook.worker')
      .then(({ startWebhookWorker }) => startWebhookWorker())
      .catch((err) => console.warn('[webhook-worker] Failed to start webhook worker:', err));
  }
}

// ── Graceful shutdown ──────────────────────────────────────────────────
async function gracefulShutdown(signal: string) {
  console.log(`\n[server] Received ${signal} — shutting down gracefully...`);
  const shutdownOps: Promise<void>[] = [];

  // Close the cost-controls cache-invalidation subscriber BEFORE quitting
  // the shared Redis client — quit() on the parent connection cascades to
  // the duplicated subscriber, but doing it explicitly first means we
  // flush any in-flight messages cleanly.
  try {
    const { shutdownControlsSubscriber } = await import('./services/cost-tracker');
    shutdownOps.push(shutdownControlsSubscriber());
  } catch {
    // Cost-tracker optional in dev — skip if unavailable
  }

  try {
    const { shutdownRedis } = await import('./lib/redis');
    shutdownOps.push(shutdownRedis());
  } catch {
    // Redis optional in dev — skip if unavailable
  }

  if (process.env.REDIS_URL) {
    try {
      const { stopGenerationWorker } = await import('./workers/generation.worker');
      shutdownOps.push(stopGenerationWorker());
    } catch {
      // Optional shutdown step — module may not be loaded
    }

    try {
      const { stopVlmWorker } = await import('./workers/vlm.worker');
      shutdownOps.push(stopVlmWorker());
    } catch {
      // Optional — VLM worker may be disabled or not loaded
    }

    try {
      const { stopWebhookWorker } = await import('./workers/webhook.worker');
      shutdownOps.push(stopWebhookWorker());
    } catch {
      // Optional — webhook worker only starts when WEBHOOK_SIGNING_SECRET set
    }

    try {
      const { shutdownQueues } = await import('./lib/queue');
      shutdownOps.push(shutdownQueues());
    } catch {
      // Optional shutdown step — module may not be loaded
    }
  }

  await Promise.allSettled(shutdownOps);
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('uncaughtException', async (error) => {
  console.error('Uncaught Exception:', error);
  const { captureException, sentryEnabled } = await import('./lib/sentry');
  if (sentryEnabled) captureException(error);
});

process.on('unhandledRejection', async (reason, promise) => {
  console.error('Unhandled Promise Rejection at:', promise, 'Reason:', reason);
  const { captureException, sentryEnabled } = await import('./lib/sentry');
  if (sentryEnabled && reason instanceof Error) captureException(reason);
});

// Start pricing heartbeat (12-hour cycle)
import('./services/pricing/heartbeat')
  .then(({ startPricingHeartbeat }) => startPricingHeartbeat())
  .catch((err) => console.warn('[pricing] Failed to start heartbeat:', err));

// Abuse-detect scan (opt-in via ABUSE_DETECT_ENABLED=true). Only one replica
// should run this in a multi-replica deploy — gate on e.g. a dedicated
// worker hostname or a Redis-locked leader election before turning on
// globally.
import('./jobs/abuse-detect')
  .then(({ startAbuseDetectJob }) => startAbuseDetectJob())
  .catch((err) => console.warn('[abuse-detect] failed to start:', err));

// DMCA § 512(g) counter-notice auto-putback (opt-in via DMCA_PUTBACK_ENABLED=true).
// Like abuse-detect, only ONE replica should run this to avoid duplicate writes.
import('./jobs/dmca-putback')
  .then(({ startDmcaPutbackJob }) => startDmcaPutbackJob())
  .catch((err) => console.warn('[dmca-putback] failed to start:', err));

// Cost / margin alert sweep (opt-in via COST_ALERT_ENABLED=true). Same
// one-replica rule as the other background jobs.
import('./jobs/cost-alerts')
  .then(({ startCostAlertJob }) => startCostAlertJob())
  .catch((err) => console.warn('[cost-alerts] failed to start:', err));

// Tripo world-building jobs run in-process; resume any a redeploy/crash left
// orphaned (stale heartbeat). Claims are transactional, so it's replica-safe.
// Disable with TRIPO_RESUME_OFF=1. See services/tripo-world/runner.ts.
import('./services/tripo-world/runner')
  .then(({ startTripoResumeJob }) => startTripoResumeJob())
  .catch((err) => console.warn('[tripo-world] resume job failed to start:', err));

// Script-to-episode jobs also run in-process. Same transactional claim.
import('./routers/episodes/episodes.routes')
  .then(({ startScriptJobResume }) => startScriptJobResume())
  .catch((err) => console.warn('[script-to-episode] resume job failed to start:', err));

// Fail own-GPU jobs whose machine never came back. Transactional, replica-safe.
import('./services/gpu-agent')
  .then(({ startGpuJobSweep }) => startGpuJobSweep())
  .catch((err) => console.warn('[gpu-agent] sweep failed to start:', err));

// Keep the `users` collection (what /admin/dashboard counts) in sync with
// `userAccounts`. Runs by default — cheap, idempotent, count-guarded. Disable
// with USER_RECONCILE_OFF=1. See apps/server/src/jobs/reconcile-users.ts.
import('./jobs/reconcile-users')
  .then(({ startUserReconcileJob }) => startUserReconcileJob())
  .catch((err) => console.warn('[reconcile-users] failed to start:', err));

// Token price-alert sweep (opt-in via TOKEN_ALERT_ENABLED=true, one replica).
// Pushes FCM notifications when a user's price threshold is crossed.
import('./jobs/token-alerts')
  .then(({ startTokenAlertJob }) => startTokenAlertJob())
  .catch((err) => console.warn('[token-alerts] failed to start:', err));

// Token event notifications — new launch by a followed creator, watched token
// graduated/halted (opt-in via TOKEN_EVENTS_ENABLED=true, one replica).
import('./jobs/token-events')
  .then(({ startTokenEventJob }) => startTokenEventJob())
  .catch((err) => console.warn('[token-events] failed to start:', err));

const port = env.PORT;

console.log(`Starting server on port ${port}`);
console.log(`CORS origin: ${env.CORS_ORIGIN || 'http://localhost:3001 (default)'}`);
console.log(`Environment: ${env.NODE_ENV}`);

// Pricing audit — surfaces $0-cost ByteDance entries on boot so silent
// margin loss can't hide. Set LLM_PRICING_AUDIT_OFF=1 to suppress. The
// audit must never block server startup; any failure to load or run is
// logged and swallowed.
import('./lib/pricing-audit')
  .then(({ auditPricingOnBoot }) => {
    try {
      auditPricingOnBoot();
    } catch (err) {
      console.warn('[pricing-audit] boot audit failed:', (err as Error).message);
    }
  })
  .catch((err) => {
    console.warn('[pricing-audit] module load failed:', (err as Error).message);
  });

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Server listening on http://localhost:${info.port}`);
});

// Video generation (Seedance, Veo, etc.) can take 2-5 minutes.
// Default Node.js HTTP server timeout (2 min) kills connections mid-generation.
if ('requestTimeout' in server) {
  (server as any).requestTimeout = 600_000; // 10 minutes
  (server as any).headersTimeout = 600_000;
  (server as any).keepAliveTimeout = 620_000;
}
