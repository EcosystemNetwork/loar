/**
 * Security headers middleware — adds standard HTTP security headers
 * (HSTS, CSP, X-Frame-Options, etc.) to all responses.
 *
 * CSP uses a strict policy with explicit allowlists for known third-party
 * services (FAL, Pinata, Firebase, Lighthouse, etc.).
 */
import type { Context, Next } from 'hono';
import { randomBytes } from 'crypto';

/** Trusted domains for connect-src (API calls from the frontend). */
const TRUSTED_CONNECT = [
  "'self'",
  'https://*.fal.ai',
  'https://*.pinata.cloud',
  'https://gateway.pinata.cloud',
  'https://*.mypinata.cloud',
  'https://*.lighthouse.storage',
  'https://*.firebaseio.com',
  'https://firestore.googleapis.com',
  'https://*.googleapis.com',
  'https://rpc.sepolia.org',
  'https://sepolia.base.org',
  'https://*.meshy.ai',
  'https://api.coingecko.com',
  'https://*.ingest.us.sentry.io',
  // IPFS gateways — raceIpfsGateways() HEAD-probes these directly from the
  // client (apps/web/src/utils/ipfs-url.ts). Mirrors netlify.toml/index.html,
  // which already allowlist these for connect-src.
  'https://w3s.link',
  'https://*.w3s.link',
  'https://ipfs.io',
  'https://dweb.link',
  'https://*.dweb.link',
].join(' ');

/** Trusted domains for media-src (audio/video). */
const TRUSTED_MEDIA = [
  "'self'",
  'blob:',
  // Our own subdomains — covers a custom domain fronting the dedicated IPFS
  // gateway (e.g. media.loar.fun; see apps/server/src/routes/ipfs.ts's
  // PINATA_GATEWAY_URL) without needing a CSP change every time that
  // gateway domain changes. Mirrors connect-src's existing *.loar.fun entry.
  'https://*.loar.fun',
  'https://storage.googleapis.com',
  // Google-direct Veo's ephemeral Files API URL — only reached when the
  // mirror-to-permanent-storage step falls back (it requires an API key
  // to actually load, so this is a safety net, not the primary path).
  'https://generativelanguage.googleapis.com',
  'https://*.firebasestorage.app',
  // Legacy Firebase Storage download-URL host (v0/b/.../o/... with a token
  // query param) — img-src already trusts this; media-src needs it too so
  // video/audio objects served the same way aren't blocked.
  'https://firebasestorage.googleapis.com',
  'https://*.pinata.cloud',
  'https://gateway.pinata.cloud',
  'https://*.mypinata.cloud',
  'https://*.lighthouse.storage',
  'https://*.volces.com',
  'https://*.fal.ai',
  'https://*.fal.media',
  'https://w3s.link',
  'https://*.w3s.link',
  'https://ipfs.io',
  'https://dweb.link',
  'https://*.dweb.link',
  // Recognized as IPFS gateway hosts by ipfs-url.ts/ipfs.ts/img-resize.ts's
  // KNOWN_GATEWAY_HOSTS — kept in sync here so a legacy/imported media URL on
  // either host isn't silently CSP-blocked.
  'https://4everland.io',
  'https://*.4everland.io',
  'https://nftstorage.link',
  'https://*.nftstorage.link',
].join(' ');

/** Trusted domains for img-src. */
const TRUSTED_IMG = [
  "'self'",
  'data:',
  'blob:',
  // See TRUSTED_MEDIA above — same custom-domain-gateway rationale.
  'https://*.loar.fun',
  // GCS mirror of the former Pinata pins (PINATA_GATEWAY_URL → gs://loar-db-ipfs).
  'https://storage.googleapis.com',
  'https://*.pinata.cloud',
  'https://*.mypinata.cloud',
  'https://gateway.pinata.cloud',
  'https://*.lighthouse.storage',
  'https://firebasestorage.googleapis.com',
  'https://w3s.link',
  'https://*.w3s.link',
  'https://ipfs.io',
  'https://dweb.link',
  'https://*.dweb.link',
  'https://4everland.io',
  'https://*.4everland.io',
  'https://nftstorage.link',
  'https://*.nftstorage.link',
].join(' ');

export async function securityHeaders(c: Context, next: Next) {
  // Generate a per-request nonce for inline scripts (if any are needed)
  const nonce = randomBytes(16).toString('base64');
  c.set('cspNonce', nonce);

  // Set security headers BEFORE the handler runs so they're always included
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('X-XSS-Protection', '0');
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      `connect-src ${TRUSTED_CONNECT}`,
      `img-src ${TRUSTED_IMG}`,
      "font-src 'self' https://fonts.gstatic.com",
      `media-src ${TRUSTED_MEDIA}`,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      'upgrade-insecure-requests',
    ].join('; ')
  );
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  c.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  c.header('Cross-Origin-Resource-Policy', 'cross-origin');

  await next();
}
