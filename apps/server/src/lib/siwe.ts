/**
 * SIWE (Sign-In With Ethereum) authentication.
 * Generates nonces, verifies wallet signatures, and issues/verifies JWT sessions.
 * Falls back to in-memory nonce storage when Firestore is unavailable.
 */
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { recoverMessageAddress, getAddress } from 'viem';
import { db, firebaseAvailable } from './firebase';

// Firestore's client has no default deadline — if the configured Firestore
// (or, in local dev, the emulator) is unreachable or wedged, an `await` on a
// `.get()`/`.set()`/`runTransaction()` call hangs forever instead of
// rejecting. On the auth hot path (nonce issuance, SIWE verify, session
// checks) that turns a backend blip into a permanently-hung request — no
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

// AUTH-03: In production, Firestore is REQUIRED for nonce storage to ensure
// multi-instance safety. In-memory fallback is only allowed in local dev.
const getNoncesCol = () => {
  if (firebaseAvailable) return db.collection('siweNonces');
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Firestore is unavailable but required for nonce storage in production. ' +
        'In-memory nonce storage is unsafe for multi-instance deployments.'
    );
  }
  return null;
};

// In-memory nonce store fallback (local dev only — see AUTH-03 above)
const memoryNonces = new Map<string, { createdAt: Date; expiresAt: Date; used: boolean }>();
setInterval(
  () => {
    const now = Date.now();
    for (const [key, val] of memoryNonces) {
      if (now > val.expiresAt.getTime()) memoryNonces.delete(key);
    }
  },
  5 * 60 * 1000
);

// Firestore nonce cleanup — delete expired/used nonces every 15 minutes
// Prevents unbounded document accumulation.
setInterval(
  async () => {
    const col = getNoncesCol();
    if (!col) return;

    try {
      const cutoff = new Date(Date.now() - 10 * 60 * 1000); // 10 min ago
      const expired = await withTimeout(
        col.where('expiresAt', '<', cutoff).limit(500).get(),
        'nonceCleanup.query'
      );
      if (expired.empty) return;

      const batch = db.batch();
      expired.docs.forEach((doc) => batch.delete(doc.ref));
      await withTimeout(batch.commit(), 'nonceCleanup.commit');
    } catch (err) {
      console.error('[SIWE] Nonce cleanup failed:', err);
    }
  },
  15 * 60 * 1000
);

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
const JWT_EXPIRY = '24h';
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

/** Allowed SIWE domains. In production, SIWE_ALLOWED_DOMAINS must be set explicitly.
 *
 *  Hardening: empty-string entries (from a trailing comma in the env var) and
 *  syntactically invalid domains are filtered. Without this, `"loar.fun,"`
 *  produces a Set containing `""` and any message whose line-1 lazy-match
 *  captures an empty string matches.
 */
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
/**
 * Domain the hosted MCP OAuth consent page signs SIWE messages for. Always
 * allowed: an explicit SIWE_ALLOWED_DOMAINS in production (e.g.
 * "loar.fun") used to drop it, which broke every hosted MCP connector
 * sign-in. Override with MCP_SIWE_DOMAIN for a different gateway host.
 */
export const HOSTED_MCP_SIWE_DOMAIN = (process.env.MCP_SIWE_DOMAIN || 'mcp.loar.fun')
  .trim()
  .toLowerCase();

const ALLOWED_DOMAINS = new Set(
  (() => {
    const raw = process.env.SIWE_ALLOWED_DOMAINS || 'localhost,loar.fun';
    const domains = raw
      .split(',')
      .map((d) => d.trim())
      .filter((d) => d.length > 0 && DOMAIN_RE.test(d));
    if (DOMAIN_RE.test(HOSTED_MCP_SIWE_DOMAIN) && !domains.includes(HOSTED_MCP_SIWE_DOMAIN)) {
      domains.push(HOSTED_MCP_SIWE_DOMAIN);
    }
    // Reject localhost in production to prevent domain spoofing
    if (process.env.NODE_ENV === 'production') {
      const filtered = domains.filter((d) => d !== 'localhost');
      if (filtered.every((d) => d === HOSTED_MCP_SIWE_DOMAIN)) {
        throw new Error(
          'SIWE_ALLOWED_DOMAINS must contain at least one non-localhost domain in production'
        );
      }
      return filtered;
    }
    return domains;
  })()
);

/** Allowed Chain IDs — Ethereum mainnet (1) + Sepolia (11155111) + anvil in
 *  dev. Override with SIWE_ALLOWED_CHAIN_IDS (comma-separated). */
const ALLOWED_CHAIN_IDS = new Set(
  (() => {
    const raw = process.env.SIWE_ALLOWED_CHAIN_IDS;
    if (raw)
      return raw
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);
    return process.env.NODE_ENV === 'production' ? ['1', '11155111'] : ['1', '11155111', '31337'];
  })()
);

/** Max allowed lifetime of a SIWE message from issue → expiration. Caps the
 *  replay window on intercepted-but-not-yet-used messages. EIP-4361 leaves
 *  this to the verifier; 10 min matches the nonce TTL + clock-skew budget. */
const MAX_SIWE_LIFETIME_MS = 10 * 60 * 1000;

export interface SiweSessionPayload extends JWTPayload {
  sub: string; // checksummed EVM address, or Solana base58 address when ns='solana'
  iat: number;
  /** Chain namespace of the primary identity (`sub`). Absent ⇒ 'eip155' (legacy tokens). */
  ns?: 'eip155' | 'solana';
  /** Linked EVM address, when the primary identity is Solana or a wallet pair is linked. */
  evm?: string;
  /** Linked Solana base58 address, when the session also represents a Solana wallet. */
  sol?: string;
  /** Original sign-in time (seconds); preserved across refresh. Absent ⇒ legacy, use `iat`. */
  sat?: number;
}

/** Options for {@link issueSessionToken}. All optional ⇒ EVM-only behaviour, backward compatible. */
export interface IssueSessionOpts {
  /** Chain namespace of the primary identity (`sub`). Defaults to 'eip155'. */
  namespace?: 'eip155' | 'solana';
  /** Linked EVM address to embed as the `evm` claim (checksummed). */
  evmAddress?: string;
  /** Linked Solana base58 address to embed as the `sol` claim. */
  solanaAddress?: string;
  /** Original sign-in time (seconds) — set by refresh; defaults to now. */
  sessionStartedAt?: number;
}

/** Generate a cryptographically random nonce and store it with a 2-minute TTL. */
export async function generateNonce(): Promise<string> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

  const now = new Date();
  const expiresAt = new Date(Date.now() + 2 * 60 * 1000);

  const col1 = getNoncesCol();
  if (col1) {
    await withTimeout(
      col1.doc(nonce).set({ createdAt: now, expiresAt, used: false }),
      'generateNonce.set'
    );
  } else {
    memoryNonces.set(nonce, { createdAt: now, expiresAt, used: false });
  }

  return nonce;
}

/**
 * Consume a server-issued nonce (one-time use: deletion IS the enforcement).
 *
 * SRV-7: the nonce document is never flipped to `used:true` anywhere — the
 * delete-on-consume path below is the only state transition. An earlier
 * `nonceData.used` check was retained post-refactor and is dead; removing it
 * so a future contributor doesn't assume the flag is load-bearing and miss
 * the real invariant.
 */
export async function consumeNonce(nonce: string): Promise<void> {
  const col = getNoncesCol();
  if (col) {
    // Firestore: run the read + delete inside a transaction so two concurrent
    // consumes on different replicas can't both succeed.
    await withTimeout(
      db.runTransaction(async (tx) => {
        const ref = col.doc(nonce);
        const doc = await tx.get(ref);
        if (!doc.exists) throw new Error('Invalid or expired nonce');
        const data = doc.data()!;
        if (new Date() > data.expiresAt.toDate()) throw new Error('Invalid or expired nonce');
        tx.delete(ref);
      }),
      'consumeNonce.transaction'
    );
  } else {
    // In-memory (dev only): delete IMMEDIATELY. Map.delete returns a boolean
    // but the value we actually need is whether the entry existed before we
    // asked for it — Map.get then delete is fine because Node is single-
    // threaded within a process.
    const nonceData = memoryNonces.get(nonce);
    if (!nonceData) throw new Error('Invalid or expired nonce');
    memoryNonces.delete(nonce);
    if (new Date() > nonceData.expiresAt) throw new Error('Invalid or expired nonce');
  }
}

/** Verify a SIWE message signature and consume the nonce. Returns the checksummed address. */
export async function verifySiweSignature(
  message: string,
  signature: `0x${string}`,
  requestOrigin?: string
): Promise<string> {
  // Extract and validate domain from the SIWE message (line 1). Fail-closed:
  // a message whose preamble doesn't match the expected pattern must be
  // rejected, otherwise an attacker can craft a misformatted line 1 showing
  // `evil.com` to the wallet UI while bypassing the domain + origin check.
  const lines = message.split('\n');
  const domainLine = lines[0]?.trim();
  // Strict EIP-4361 preamble: `<domain> wants you to sign in with your
  // Ethereum account:` — anchored at both ends, domain must be a single
  // whitespace-free token. The previous lazy-greedy regex let an attacker
  // smuggle `evil.com wants you to sign in to victim.com wants you to sign
  // in with your Ethereum account:` past the capture group.
  const domainMatch = domainLine?.match(/^(\S+) wants you to sign in with your Ethereum account:$/);
  if (!domainMatch) {
    throw new Error('SIWE message is missing or malformed domain line');
  }
  const messageDomain = domainMatch[1];
  // Strip port from domain for comparison — window.location.host includes the port
  // (e.g. "localhost:3001") but ALLOWED_DOMAINS lists hostnames only.
  const messageDomainHostname = messageDomain.replace(/:\d+$/, '');
  if (!ALLOWED_DOMAINS.has(messageDomain) && !ALLOWED_DOMAINS.has(messageDomainHostname)) {
    throw new Error(`SIWE domain "${messageDomain}" is not allowed`);
  }

  // Cross-check SIWE domain against the request Origin header to prevent
  // an attacker signing a message with domain "loar.fun" from "evil.com"
  if (requestOrigin) {
    try {
      const originHost = new URL(requestOrigin).hostname;
      if (messageDomain !== originHost && originHost !== 'localhost') {
        throw new Error(
          `SIWE domain "${messageDomain}" does not match request origin "${originHost}"`
        );
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes('does not match')) throw e;
      // Malformed origin — reject instead of silently passing
      throw new Error('Malformed request origin');
    }
  }

  // Extract address from the SIWE message (line 2)
  const rawAddress = lines[1]?.trim();

  if (!rawAddress || !rawAddress.startsWith('0x')) {
    throw new Error('Could not extract address from SIWE message');
  }

  const address = getAddress(rawAddress); // checksums it

  // Recover signer from signature and verify it matches the claimed address
  const recoveredAddress = await recoverMessageAddress({ message, signature });

  if (getAddress(recoveredAddress) !== address) {
    throw new Error('Signature does not match claimed address');
  }

  // Validate message expiration time (REQUIRED per EIP-4361)
  const expirationMatch = message.match(/Expiration Time: (.+)/);
  if (!expirationMatch) {
    throw new Error('SIWE message must include an Expiration Time');
  }
  const expiresAt = new Date(expirationMatch[1]);
  if (isNaN(expiresAt.getTime())) {
    throw new Error('Invalid Expiration Time in SIWE message');
  }
  const now = new Date();
  if (now > expiresAt) {
    throw new Error('SIWE message has expired. Please sign in again.');
  }
  // Cap the max lifetime — protects against messages with year-9999
  // expirations being relayed later.
  if (expiresAt.getTime() - now.getTime() > MAX_SIWE_LIFETIME_MS) {
    throw new Error('SIWE message expiration is too far in the future.');
  }

  // Validate Chain ID (REQUIRED per EIP-4361)
  const chainIdMatch = message.match(/Chain ID: (\d+)/);
  if (!chainIdMatch) {
    throw new Error('SIWE message must include a Chain ID');
  }
  if (!ALLOWED_CHAIN_IDS.has(chainIdMatch[1])) {
    throw new Error(`SIWE Chain ID "${chainIdMatch[1]}" is not allowed`);
  }

  // Validate URI field (REQUIRED per EIP-4361)
  const uriMatch = message.match(/URI: (.+)/);
  if (!uriMatch) {
    throw new Error('SIWE message must include a URI');
  }
  try {
    const uri = new URL(uriMatch[1].trim());
    const uriHostname = uri.hostname;
    if (!ALLOWED_DOMAINS.has(uriHostname) && uriHostname !== 'localhost') {
      throw new Error(`SIWE URI hostname "${uriHostname}" is not in the allowed domains`);
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('SIWE URI hostname')) throw e;
    throw new Error('SIWE message contains an invalid URI');
  }

  // Extract and validate nonce. Anchored to full-line, fixed 64-char length
  // (matches generateNonce output) so an unanchored match can't capture a
  // prefix of a nonce from an adjacent field.
  const nonceMatch = message.match(/^Nonce: ([a-f0-9]{64})$/m);
  if (!nonceMatch) {
    throw new Error('Could not extract nonce from SIWE message');
  }

  const nonce = nonceMatch[1];

  const col2 = getNoncesCol();
  if (col2) {
    // Atomic nonce consumption via Firestore transaction to prevent race conditions
    await withTimeout(
      db.runTransaction(async (transaction) => {
        const nonceRef = col2.doc(nonce);
        const nonceDoc = await transaction.get(nonceRef);
        if (!nonceDoc.exists) throw new Error('Invalid or expired nonce');

        const nonceData = nonceDoc.data()!;
        if (nonceData.used) throw new Error('Invalid or expired nonce');
        if (new Date() > nonceData.expiresAt.toDate()) throw new Error('Invalid or expired nonce');

        // AUTH-03: Delete nonce from Firestore (one-time use) instead of marking used
        transaction.delete(nonceRef);
      }),
      'verifySiweSignature.consumeNonce'
    );
  } else {
    // Atomic nonce consumption: delete IMMEDIATELY before any async work
    // to prevent TOCTOU race. The nonce is consumed even if validation
    // fails below — this is intentional (a malformed nonce should not be reusable).
    const nonceData = memoryNonces.get(nonce);
    if (!nonceData) throw new Error('Invalid or expired nonce');
    memoryNonces.delete(nonce);
    if (nonceData.used) throw new Error('Invalid or expired nonce');
    if (new Date() > nonceData.expiresAt) throw new Error('Invalid or expired nonce');
  }

  return address;
}

/**
 * Issue a signed JWT for the given EVM wallet address.
 *
 * `address` is checksummed via getAddress() and stored as `sub`.
 */
export async function issueSessionToken(
  address: string,
  opts: IssueSessionOpts = {}
): Promise<string> {
  const jti = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');

  // For EVM (default) the address is checksummed via getAddress() and stored as
  // `sub`. For Solana (`opts.namespace='solana'`) the base58 pubkey is stored
  // verbatim — getAddress() would reject it.
  const ns = opts.namespace ?? 'eip155';
  const sub = ns === 'eip155' ? getAddress(address) : address;

  const now = Math.floor(Date.now() / 1000);
  const sat = opts.sessionStartedAt ?? now;
  const claims: Record<string, unknown> = { sub, sat };
  if (ns !== 'eip155') claims.ns = ns;
  if (opts.evmAddress) claims.evm = getAddress(opts.evmAddress);
  if (opts.solanaAddress) claims.sol = opts.solanaAddress;

  // Never issue a token that outlives the session's absolute cap.
  const exp = Math.min(now + JWT_EXPIRY_SEC, sat + sessionMaxLifetimeSec());

  return new SignJWT(claims)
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

/** Verify a SIWE session JWT. Returns the payload or null if invalid/expired/revoked.
 *  Supports secret rotation: tries the current secret first, then falls back to
 *  SIWE_JWT_SECRET_PREVIOUS if set (see INFRA-02 rotation procedure above). */
export async function verifySessionToken(token: string): Promise<SiweSessionPayload | null> {
  const result = await verifySessionTokenDetailed(token);
  return result?.payload ?? null;
}

/** Verify a SIWE session JWT and return which secret validated it. Callers
 *  that mint a new token from an old one (refreshSessionToken) use this to
 *  refuse extending sessions that only verified against the previous secret,
 *  so a leaked pre-rotation token does not become durable post-rotation. */
async function verifySessionTokenDetailed(
  token: string
): Promise<{ payload: SiweSessionPayload; secret: 'current' | 'previous' } | null> {
  const verifyOpts = { issuer: JWT_ISSUER, audience: JWT_AUDIENCE };

  try {
    const { payload } = await jwtVerify(token, JWT_SECRET, verifyOpts);
    if (payload.jti && (await isTokenRevoked(payload.jti))) return null;
    return { payload: payload as SiweSessionPayload, secret: 'current' };
  } catch {
    if (!JWT_SECRET_PREVIOUS) return null;
    try {
      const { payload } = await jwtVerify(token, JWT_SECRET_PREVIOUS, verifyOpts);
      if (payload.jti && (await isTokenRevoked(payload.jti))) return null;
      console.warn(
        '[SIWE] Token verified with previous secret — rotation still in progress. ' +
          'Remove SIWE_JWT_SECRET_PREVIOUS after 24h.'
      );
      return { payload: payload as SiweSessionPayload, secret: 'previous' };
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
  if (!result?.payload?.sub) return null;
  if (result.secret !== 'current') return null;

  // Absolute lifetime: the session started at `sat` (legacy tokens: `iat`)
  // and can't be extended past the cap, however often it is refreshed.
  const sat = Number(result.payload.sat ?? result.payload.iat);
  if (!Number.isFinite(sat) || Date.now() / 1000 - sat >= sessionMaxLifetimeSec()) return null;

  // Revoke the old token so it can't be reused
  if (result.payload.jti) {
    await revokeToken(result.payload.jti);
  }

  // Preserve the chain namespace + linked-wallet claims across refresh.
  return issueSessionToken(result.payload.sub, {
    namespace: result.payload.ns,
    evmAddress: result.payload.evm,
    solanaAddress: result.payload.sol,
    sessionStartedAt: sat,
  });
}

/** Construct a SIWE-compliant message string. */
export function buildSiweMessage(params: {
  domain: string;
  address: string;
  uri: string;
  nonce: string;
  chainId: number;
  statement?: string;
}): string {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 2 * 60 * 1000);
  return [
    `${params.domain} wants you to sign in with your Ethereum account:`,
    params.address,
    '',
    params.statement || 'Sign in to LOAR',
    '',
    `URI: ${params.uri}`,
    `Version: 1`,
    `Chain ID: ${params.chainId}`,
    `Nonce: ${params.nonce}`,
    `Issued At: ${now.toISOString()}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
  ].join('\n');
}
