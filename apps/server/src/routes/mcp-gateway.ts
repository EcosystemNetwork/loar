/**
 * MCP Gateway service routes.
 *
 * Service-to-service endpoints called by @loar/mcp-gateway (hosted SSE at
 * mcp.loar.fun). Authenticated via `X-Gateway-Service-Key` against the
 * shared `MCP_GATEWAY_SERVICE_KEY` env var. Never exposed to end-users —
 * every endpoint requires the service key.
 *
 * Endpoints:
 *   POST /api/internal/mint-mcp-key   — mint-or-reuse a narrow hosted MCP key
 *
 * See docs/prd-mcp-integration.md §Week 4 and docs/mcp-hosted-sse-deploy.md.
 */
import { Hono } from 'hono';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { generateApiKey, hostedApiKeyPermissions, revokeLegacyHostedMcpKeys } from '../lib/apiKeys';
import { db, firebaseAvailable } from '../lib/firebase';
import { seal, unseal } from '../services/provider-keys/crypto';

const ETH_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * Constant-time service-key comparison.
 *
 * Why hash both sides before comparing: the previous implementation returned
 * early on a length mismatch, so an attacker could recover the expected key
 * length by measuring response-time differentials (different length → fast
 * reject; equal length → slower `timingSafeEqual`). Hashing both values to
 * the same fixed size ensures constant work regardless of presented length,
 * and `timingSafeEqual` then operates on two equal-length hashes.
 */
export function verifyServiceKey(presented: string | undefined | null): boolean {
  const expected = process.env.MCP_GATEWAY_SERVICE_KEY;
  if (
    !expected ||
    expected.length < 32 ||
    typeof presented !== 'string' ||
    presented.length === 0
  ) {
    return false;
  }
  const expectedHash = createHash('sha256').update(expected).digest();
  const presentedHash = createHash('sha256').update(presented).digest();
  return timingSafeEqual(expectedHash, presentedHash);
}

// ── Key cache ─────────────────────────────────────────────────────────
//
// One MCP-scoped key per wallet, stored in Firestore so it survives
// server restarts and is shared across server replicas. TTL: 30 days;
// on expiry we mint a new key and return that. The old key stays active
// in the `apiKeys` collection until its own expiresAt — no forced revoke.
//
// R2-1: the key is stored SEALED (AES-256-GCM + KMS envelope, same as BYOK
// provider keys), never as plaintext. `apiKeys` itself only keeps a SHA-256
// hash; this cache must not be the one place a raw `loar_…` key sits readable.

const OAUTH_KEY_TTL_DAYS = 30;

interface OAuthKeyCacheDoc {
  walletAddress: string;
  /** `seal()`-ed raw key. Legacy docs may instead carry a plaintext `rawKey`
   *  field — those are ignored on read and overwritten on the next mint. */
  encryptedKey: string;
  keyId: string;
  issuedAt: Date;
  expiresAt: Date;
}

const cacheCol = () => {
  if (!firebaseAvailable || !db) return null;
  return db.collection('oauthGatewayKeys');
};

async function getCachedKey(walletAddress: string): Promise<string | null> {
  const col = cacheCol();
  if (!col) return null;
  try {
    const doc = await col.doc(walletAddress).get();
    if (!doc.exists) return null;
    const d = doc.data() as any;
    const expiresAt =
      d.expiresAt instanceof Date
        ? d.expiresAt
        : new Date((d.expiresAt as any)?.toDate?.() ?? d.expiresAt);
    if (!expiresAt || expiresAt.getTime() <= Date.now()) return null;
    // Only sealed records are honoured. A legacy plaintext `rawKey` doc is
    // treated as a cache miss so the next mint replaces it with a sealed one.
    if (typeof d.encryptedKey !== 'string' || !d.encryptedKey) return null;
    return await unseal(d.encryptedKey);
  } catch {
    return null;
  }
}

async function saveCachedKey(input: {
  walletAddress: string;
  rawKey: string;
  keyId: string;
  issuedAt: Date;
  expiresAt: Date;
}): Promise<void> {
  const col = cacheCol();
  if (!col) return;
  // Seal before persisting. If envelope crypto isn't configured in this
  // deployment (no PROVIDER_KEY_KMS_KEY_ID / PROVIDER_KEY_MASTER_KEY), skip
  // the cache rather than fall back to plaintext — the caller still gets its
  // key, it just won't be reused across restarts.
  let encryptedKey: string;
  try {
    encryptedKey = await seal(input.rawKey);
  } catch (err) {
    console.warn(
      '[mcp-gateway] provider-key crypto unavailable — minted key NOT cached ' +
        '(set PROVIDER_KEY_KMS_KEY_ID or PROVIDER_KEY_MASTER_KEY to enable reuse): ' +
        (err instanceof Error ? err.message : 'unknown')
    );
    return;
  }
  const doc: OAuthKeyCacheDoc = {
    walletAddress: input.walletAddress,
    encryptedKey,
    keyId: input.keyId,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
  };
  await col.doc(input.walletAddress).set(doc);
}

// ── Hono routes ────────────────────────────────────────────────────────

export const mcpGatewayRoutes = new Hono();

const mintInputSchema = z.object({
  walletAddress: z.string().regex(ETH_ADDRESS_RE, 'Invalid Ethereum address'),
  /** OAuth scope string. `mcp` is the default creative set. `mcp_privileged` adds payments and listings. */
  scope: z.string().max(200).optional(),
});

function hostedCacheDocId(walletAddress: string, permissions: readonly string[]): string {
  const fingerprint = createHash('sha256')
    .update([...permissions].sort().join('\n'))
    .digest('hex')
    .slice(0, 16);
  return `${walletAddress}:${fingerprint}`;
}

/**
 * Mint-or-reuse a per-wallet MCP-scoped API key for an OAuth gateway session.
 *
 * Contract:
 *   Request:  { walletAddress: "0x..." }
 *   Response: { result: { data: { rawKey: "loar_...", expiresAt: "..." } } }
 *
 * Uses the tRPC response envelope so the gateway can use the same JSON
 * unwrap pattern it uses for other LOAR calls. (Result shape mirrors what
 * a tRPC mutation would return, without actually going through tRPC —
 * service-key auth is incompatible with the SIWE-JWT-or-API-key context
 * builder.)
 */
mcpGatewayRoutes.post('/internal/mint-mcp-key', async (c) => {
  if (!verifyServiceKey(c.req.header('x-gateway-service-key'))) {
    return c.json({ error: 'invalid_service_key' }, 401);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = mintInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'invalid_input', details: parsed.error.flatten() }, 400);
  }
  const walletAddress = parsed.data.walletAddress.toLowerCase();

  let permissions: string[];
  try {
    permissions = hostedApiKeyPermissions(parsed.data.scope);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'invalid scope';
    return c.json({ error: 'invalid_scope', message: msg }, 400);
  }
  const cacheId = hostedCacheDocId(walletAddress, permissions);

  const cached = await getCachedKey(cacheId);
  if (cached) {
    return c.json({ result: { data: { rawKey: cached, cached: true } } });
  }

  // Drop any previously minted wide mcp_server key for this wallet. The
  // legacy cache doc (keyed by the bare address) is left unread.
  await revokeLegacyHostedMcpKeys(walletAddress).catch(() => 0);

  // Mint a new one.
  try {
    const { rawKey, keyDoc } = await generateApiKey({
      name: `oauth-gateway:${walletAddress.slice(0, 10)}`,
      ownerUid: walletAddress,
      permissions,
      expiresInDays: OAUTH_KEY_TTL_DAYS,
    });

    await saveCachedKey({
      walletAddress: cacheId,
      rawKey,
      keyId: keyDoc.id,
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + OAUTH_KEY_TTL_DAYS * 24 * 60 * 60 * 1000),
    });

    return c.json({
      result: {
        data: {
          rawKey,
          cached: false,
          keyId: keyDoc.id,
          expiresAt: keyDoc.expiresAt,
        },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    console.error(`[mcp-gateway] mint failed for ${walletAddress}: ${msg}`);
    return c.json({ error: 'mint_failed', message: msg }, 500);
  }
});

/** Liveness probe for the gateway — service key required. */
mcpGatewayRoutes.get('/internal/ping', async (c) => {
  if (!verifyServiceKey(c.req.header('x-gateway-service-key'))) {
    return c.json({ error: 'invalid_service_key' }, 401);
  }
  return c.json({ ok: true, ts: Date.now() });
});
