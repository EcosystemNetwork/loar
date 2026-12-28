/**
 * Login sessions: issues, verifies, refreshes and revokes the session JWT.
 *
 * The `siwe-` names (SIWE_JWT_SECRET, the `siwe-session` cookie) date from
 * wallet sign-in. They stay so a deploy does not sign everyone out.
 */
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { db, firebaseAvailable } from './firebase';
import { checksumAccountId } from './account-id';

// Firestore's client has no default deadline — if the configured Firestore
// (or, in local dev, the emulator) is unreachable or wedged, an `await` on a
// `.get()`/`.set()`/`runTransaction()` call hangs forever instead of
// rejecting. On the auth hot path (session checks) that turns a backend blip into a permanently-hung request — no
// timeout, no error, just a held-open connection — for every endpoint below.
// Bound every such call so a Firestore outage fails fast (503-able) instead
// of hanging; the in-memory fallback paths alongside these are unaffected.
const FIRESTORE_OP_TIMEOUT_MS = 8000;

class FirestoreTimeoutError extends Error {
  constructor(op: string) {
    super(`Firestore operation "${op}" timed out after ${FIRESTORE_OP_TIMEOUT_MS}ms`);
    this.name = 'FirestoreTimeoutError';
  }
}

function withTimeout<T>(promise: Promise<T>, op: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new FirestoreTimeoutError(op)), FIRESTORE_OP_TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

// JWT Secret Rotation Procedure (INFRA-02):
// 1. Set SIWE_JWT_SECRET_PREVIOUS = current SIWE_JWT_SECRET value
// 2. Set SIWE_JWT_SECRET = new secret value
// 3. Deploy — new tokens signed with new secret, old tokens still verify
// 4. After 24h (JWT TTL), remove SIWE_JWT_SECRET_PREVIOUS

const jwtSecretRaw = process.env.SIWE_JWT_SECRET;
if (!jwtSecretRaw || jwtSecretRaw.length < 32) {
  throw new Error(
    'SIWE_JWT_SECRET must be set and at least 32 characters. Generate one with: openssl rand -hex 32'
  );
}
const JWT_SECRET = new TextEncoder().encode(jwtSecretRaw);

const jwtSecretPreviousRaw = process.env.SIWE_JWT_SECRET_PREVIOUS;
const JWT_SECRET_PREVIOUS = jwtSecretPreviousRaw
  ? new TextEncoder().encode(jwtSecretPreviousRaw)
  : null;

const JWT_ISSUER = 'loar-server';
const JWT_AUDIENCE = 'loar-app';
const JWT_EXPIRY_SEC = 24 * 60 * 60;

/**
 * Absolute session lifetime. Refresh rotates the 24h token but keeps the
 * original sign-in time (`sat`), and refuses to extend a session past this
 * cap, so a stolen token can't be refreshed forever. Default 30 days.
 */
export function sessionMaxLifetimeSec(): number {
  const raw = Number(process.env.SIWE_SESSION_MAX_LIFETIME_SEC);
  return Number.isFinite(raw) && raw >= 3600 ? Math.floor(raw) : 30 * 24 * 60 * 60;
}

export interface SessionPayload extends JWTPayload {
  /** Account ID, in checksummed form. */
  sub: string;
  iat: number;
  /** Set only on old Solana wallet sessions, which are no longer accepted. */
  ns?: string;
  /** Original sign-in time (seconds); preserved across refresh. Absent ⇒ legacy, use `iat`. */
  sat?: number;
}

/**
 * Issue a signed session JWT for an account ID.
 *
 * `sessionStartedAt` is the original sign-in time in seconds. Refresh passes
 * it through; a new sign-in leaves it out.
 */
export async function issueSessionToken(
  accountId: string,
  opts: { sessionStartedAt?: number } = {}
): Promise<string> {
  const jti = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');

  const now = Math.floor(Date.now() / 1000);
  const sat = opts.sessionStartedAt ?? now;

  // Never issue a token that outlives the session's absolute cap.
  const exp = Math.min(now + JWT_EXPIRY_SEC, sat + sessionMaxLifetimeSec());

  return new SignJWT({ sub: checksumAccountId(accountId), sat })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt(now)
    .setJti(jti)
    .setExpirationTime(exp)
    .sign(JWT_SECRET);
}

// ── Token blacklist (in-memory, or Firestore if available) ──────────────
// Used to revoke tokens before they expire naturally.
// Bounded to MAX_BLACKLIST_SIZE entries to prevent memory exhaustion.
const MAX_BLACKLIST_SIZE = 10_000;
const memoryBlacklist = new Map<string, number>();

// Clean up in-memory blacklist every 30 minutes. Evict entries older than
// 24 h (JWT TTL) instead of clearing everything when the set gets large.
setInterval(
  () => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000; // JWT TTL
    for (const [jti, revokedAt] of memoryBlacklist) {
      if (revokedAt < cutoff) memoryBlacklist.delete(jti);
    }
  },
  30 * 60 * 1000
);

/** Blacklist a JWT so it cannot be used even before expiry. */
export async function revokeToken(jti: string): Promise<void> {
  const col = firebaseAvailable ? db.collection('revokedTokens') : null;
  if (col) {
    await withTimeout(col.doc(jti).set({ revokedAt: new Date() }), 'revokeToken.set');
  } else {
    // Evict oldest entries if at capacity (LRU-style eviction)
    if (memoryBlacklist.size >= MAX_BLACKLIST_SIZE) {
      const keysToRemove = [...memoryBlacklist.entries()]
        .sort((a, b) => a[1] - b[1])
        .slice(0, Math.floor(MAX_BLACKLIST_SIZE * 0.1))
        .map(([k]) => k);
      for (const k of keysToRemove) memoryBlacklist.delete(k);
    }
    memoryBlacklist.set(jti, Date.now());
  }
}

/** Check if a token has been revoked. */
async function isTokenRevoked(jti: string): Promise<boolean> {
  const col = firebaseAvailable ? db.collection('revokedTokens') : null;
  if (col) {
    const doc = await withTimeout(col.doc(jti).get(), 'isTokenRevoked.get');
    return doc.exists;
  }
  return memoryBlacklist.has(jti);
}

/** Verify a session JWT. Returns the payload or null if invalid/expired/revoked.
 *  Supports secret rotation: tries the current secret first, then falls back to
 *  SIWE_JWT_SECRET_PREVIOUS if set (see INFRA-02 rotation procedure above). */
export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  const result = await verifySessionTokenDetailed(token);
  // Solana wallet sessions have a base58 subject that is not an account ID.
  if (!result || result.payload.ns === 'solana') return null;
  return result.payload;
}

/** Verify a session JWT and return which secret validated it. Callers
 *  that mint a new token from an old one (refreshSessionToken) use this to
 *  refuse extending sessions that only verified against the previous secret,
 *  so a leaked pre-rotation token does not become durable post-rotation. */
async function verifySessionTokenDetailed(
  token: string
): Promise<{ payload: SessionPayload; secret: 'current' | 'previous' } | null> {
  const verifyOpts = { issuer: JWT_ISSUER, audience: JWT_AUDIENCE };

  try {
    const { payload } = await jwtVerify(token, JWT_SECRET, verifyOpts);
    if (payload.jti && (await isTokenRevoked(payload.jti))) return null;
    return { payload: payload as SessionPayload, secret: 'current' };
  } catch {
    if (!JWT_SECRET_PREVIOUS) return null;
    try {
      const { payload } = await jwtVerify(token, JWT_SECRET_PREVIOUS, verifyOpts);
      if (payload.jti && (await isTokenRevoked(payload.jti))) return null;
      console.warn(
        '[session] Token verified with previous secret — rotation still in progress. ' +
          'Remove SIWE_JWT_SECRET_PREVIOUS after 24h.'
      );
      return { payload: payload as SessionPayload, secret: 'previous' };
    } catch {
      return null;
    }
  }
}

/**
 * Refresh a session token. Returns a new JWT if the existing one is valid
 * AND was signed with the CURRENT secret. Tokens that only verify against
 * the previous secret are refused during rotation so a leaked pre-rotation
 * token cannot be upgraded into a new 24h current-secret session. Those
 * users must re-sign-in.
 */
export async function refreshSessionToken(token: string): Promise<string | null> {
  const result = await verifySessionTokenDetailed(token);
  if (!result?.payload?.sub || result.payload.ns === 'solana') return null;
  if (result.secret !== 'current') return null;

  // Absolute lifetime: the session started at `sat` (legacy tokens: `iat`)
  // and can't be extended past the cap, however often it is refreshed.
  const sat = Number(result.payload.sat ?? result.payload.iat);
  if (!Number.isFinite(sat) || Date.now() / 1000 - sat >= sessionMaxLifetimeSec()) return null;

  // Revoke the old token so it can't be reused
  if (result.payload.jti) {
    await revokeToken(result.payload.jti);
  }

  return issueSessionToken(result.payload.sub, { sessionStartedAt: sat });
}

// ── MCP connector consent ───────────────────────────────────────────────
// A grant proves "this signed-in user approved exactly this request". It has
// its own audience, so it can never be used as a session, or the reverse.

const CONSENT_AUDIENCE = 'loar-mcp-consent';
const CONSENT_TTL_SEC = 120;

export async function issueConsentGrant(accountId: string, consent: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sub: checksumAccountId(accountId), consent })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(CONSENT_AUDIENCE)
    .setIssuedAt(now)
    .setJti(crypto.randomUUID())
    .setExpirationTime(now + CONSENT_TTL_SEC)
    .sign(JWT_SECRET);
}

/** Returns the account ID when the grant is valid for this request. Works once. */
export async function redeemConsentGrant(grant: string, consent: string): Promise<string | null> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(grant, JWT_SECRET, {
      issuer: JWT_ISSUER,
      audience: CONSENT_AUDIENCE,
    }));
  } catch {
    return null;
  }
  if (!payload.sub || !payload.jti || payload.consent !== consent) return null;
  return (await claimOnce(payload.jti)) ? payload.sub : null;
}

/** Atomically mark a token ID as used. False when it already was. */
async function claimOnce(jti: string): Promise<boolean> {
  if (!firebaseAvailable) {
    if (memoryBlacklist.has(jti)) return false;
    memoryBlacklist.set(jti, Date.now());
    return true;
  }
  try {
    await withTimeout(
      db.collection('revokedTokens').doc(jti).create({ revokedAt: new Date() }),
      'claimOnce.create'
    );
    return true;
  } catch (err) {
    const code = (err as { code?: number | string })?.code;
    if (code === 6 || code === 'already-exists' || code === 'ALREADY_EXISTS') return false;
    throw err;
  }
}
