/**
 * Connected apps, dynamic clients, and refresh tokens.
 * Refresh tokens are stored hashed. Reuse of a rotated token revokes the grant.
 */
import { createHash } from 'node:crypto';

export interface RegisteredClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAt: number;
}

export interface ConnectedGrant {
  grantId: string;
  walletAddress: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  scope: string;
  createdAt: number;
  lastUsedAt: number;
  revoked: boolean;
  refreshHash: string | null;
  accessJtis: string[];
}

interface RefreshRecord {
  grantId: string;
  expiresAt: number;
}

export interface OAuthState {
  saveClient(client: RegisteredClient): Promise<void>;
  getClient(clientId: string): Promise<RegisteredClient | null>;
  saveGrant(grant: ConnectedGrant): Promise<void>;
  listGrants(walletAddress: string): Promise<ConnectedGrant[]>;
  getGrant(grantId: string): Promise<ConnectedGrant | null>;
  revokeGrant(walletAddress: string, grantId: string): Promise<boolean>;
  isGrantRevoked(grantId: string): Promise<boolean>;
  isJtiRevoked(jti: string): Promise<boolean>;
  rememberAccessJti(grantId: string, jti: string): Promise<void>;
  saveRefresh(tokenHash: string, grantId: string, ttlMs: number): Promise<void>;
  /** Returns the grant id, 'replay' if a used token is presented again, or null. */
  consumeRefresh(tokenHash: string): Promise<string | 'replay' | null>;
}

export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function hashOpaque(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createMemoryOAuthState(): OAuthState {
  const clients = new Map<string, RegisteredClient>();
  const grants = new Map<string, ConnectedGrant>();
  const refresh = new Map<string, RefreshRecord>();
  const usedRefresh = new Map<string, string>();
  const revokedJtis = new Set<string>();

  return {
    async saveClient(client) {
      clients.set(client.clientId, client);
    },
    async getClient(clientId) {
      return clients.get(clientId) ?? null;
    },
    async saveGrant(grant) {
      grants.set(grant.grantId, grant);
    },
    async listGrants(walletAddress) {
      const wallet = walletAddress.toLowerCase();
      return [...grants.values()].filter(
        (grant) => grant.walletAddress === wallet && !grant.revoked
      );
    },
    async getGrant(grantId) {
      return grants.get(grantId) ?? null;
    },
    async revokeGrant(walletAddress, grantId) {
      const grant = grants.get(grantId);
      if (!grant || grant.walletAddress !== walletAddress.toLowerCase()) return false;
      grant.revoked = true;
      if (grant.refreshHash) {
        refresh.delete(grant.refreshHash);
        usedRefresh.set(grant.refreshHash, grant.grantId);
      }
      for (const jti of grant.accessJtis) revokedJtis.add(jti);
      return true;
    },
    async isGrantRevoked(grantId) {
      return grants.get(grantId)?.revoked === true;
    },
    async isJtiRevoked(jti) {
      return revokedJtis.has(jti);
    },
    async rememberAccessJti(grantId, jti) {
      const grant = grants.get(grantId);
      if (!grant) return;
      grant.accessJtis = [...grant.accessJtis, jti].slice(-20);
      grant.lastUsedAt = Date.now();
    },
    async saveRefresh(tokenHash, grantId, ttlMs) {
      refresh.set(tokenHash, { grantId, expiresAt: Date.now() + ttlMs });
      const grant = grants.get(grantId);
      if (grant) grant.refreshHash = tokenHash;
    },
    async consumeRefresh(tokenHash) {
      if (usedRefresh.has(tokenHash)) {
        const grantId = usedRefresh.get(tokenHash);
        const grant = grantId ? grants.get(grantId) : undefined;
        if (grant) {
          grant.revoked = true;
          for (const jti of grant.accessJtis) revokedJtis.add(jti);
        }
        return 'replay';
      }
      const record = refresh.get(tokenHash);
      if (!record) return null;
      refresh.delete(tokenHash);
      usedRefresh.set(tokenHash, record.grantId);
      if (Date.now() > record.expiresAt) return null;
      const grant = grants.get(record.grantId);
      if (!grant || grant.revoked) return null;
      return record.grantId;
    },
  };
}

// ── Redis backend ──────────────────────────────────────────────────────
//
// Registered clients, connected-app grants, and refresh tokens must outlive
// a restart and be shared by every gateway instance: a refresh token minted
// by one instance is redeemed by whichever instance the client reaches next.

/** The subset of ioredis this module uses, so tests can pass a real client. */
export interface OAuthRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'PX', ttlMs: number): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;
  pexpire(key: string, ttlMs: number): Promise<number>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/** Dynamically registered clients that are never used again age out. */
export const CLIENT_TTL_MS = 180 * 24 * 60 * 60 * 1000;
/** A grant lives as long as its refresh token can; each refresh extends it. */
const GRANT_TTL_MS = REFRESH_TTL_MS + 24 * 60 * 60 * 1000;
/** Access tokens last one hour (tokens.ts); a revoked jti only needs to outlive that. */
const JTI_REVOKED_TTL_MS = 2 * 60 * 60 * 1000;

const K = {
  client: (id: string) => `mcp:oauth:client:${id}`,
  grant: (id: string) => `mcp:oauth:grant:${id}`,
  grantRevoked: (id: string) => `mcp:oauth:grant-revoked:${id}`,
  walletGrants: (wallet: string) => `mcp:oauth:wallet-grants:${wallet.toLowerCase()}`,
  jtiRevoked: (jti: string) => `mcp:oauth:jti-revoked:${jti}`,
  refresh: (hash: string) => `mcp:oauth:refresh:${hash}`,
  refreshUsed: (hash: string) => `mcp:oauth:refresh-used:${hash}`,
};

/**
 * Rotate a refresh token in one step. A token already rotated is reported as
 * replay; a live one is deleted and remembered as used. Doing this in Lua
 * means two instances redeeming the same token cannot both succeed.
 */
const CONSUME_REFRESH_LUA = `
local used = redis.call('GET', KEYS[2])
if used then return {'replay', used} end
local grantId = redis.call('GET', KEYS[1])
if not grantId then return false end
redis.call('DEL', KEYS[1])
redis.call('SET', KEYS[2], grantId, 'PX', ARGV[1])
return {'ok', grantId}
`;

export function createRedisOAuthState(redis: OAuthRedis): OAuthState {
  async function readGrant(grantId: string): Promise<ConnectedGrant | null> {
    const raw = await redis.get(K.grant(grantId));
    if (!raw) return null;
    try {
      const grant = JSON.parse(raw) as ConnectedGrant;
      // Revocation is a separate key so a concurrent grant rewrite
      // (rememberAccessJti, saveRefresh) cannot undo it.
      if (await redis.get(K.grantRevoked(grantId))) grant.revoked = true;
      return grant;
    } catch {
      return null;
    }
  }

  async function writeGrant(grant: ConnectedGrant): Promise<void> {
    await redis.set(K.grant(grant.grantId), JSON.stringify(grant), 'PX', GRANT_TTL_MS);
  }

  async function revokeLoaded(grant: ConnectedGrant): Promise<void> {
    await redis.set(K.grantRevoked(grant.grantId), '1', 'PX', GRANT_TTL_MS);
    grant.revoked = true;
    await writeGrant(grant);
    if (grant.refreshHash) {
      await redis.del(K.refresh(grant.refreshHash));
      await redis.set(K.refreshUsed(grant.refreshHash), grant.grantId, 'PX', REFRESH_TTL_MS);
    }
    for (const jti of grant.accessJtis) {
      await redis.set(K.jtiRevoked(jti), '1', 'PX', JTI_REVOKED_TTL_MS);
    }
  }

  return {
    async saveClient(client) {
      await redis.set(K.client(client.clientId), JSON.stringify(client), 'PX', CLIENT_TTL_MS);
    },
    async getClient(clientId) {
      const raw = await redis.get(K.client(clientId));
      if (!raw) return null;
      try {
        return JSON.parse(raw) as RegisteredClient;
      } catch {
        return null;
      }
    },
    async saveGrant(grant) {
      const stored = { ...grant, walletAddress: grant.walletAddress.toLowerCase() };
      await writeGrant(stored);
      const index = K.walletGrants(stored.walletAddress);
      await redis.sadd(index, stored.grantId);
      await redis.pexpire(index, GRANT_TTL_MS);
    },
    async listGrants(walletAddress) {
      const ids = await redis.smembers(K.walletGrants(walletAddress));
      const grants: ConnectedGrant[] = [];
      for (const id of ids) {
        const grant = await readGrant(id);
        if (grant && !grant.revoked && grant.walletAddress === walletAddress.toLowerCase()) {
          grants.push(grant);
        }
      }
      return grants;
    },
    getGrant: readGrant,
    async revokeGrant(walletAddress, grantId) {
      const grant = await readGrant(grantId);
      if (!grant || grant.walletAddress !== walletAddress.toLowerCase()) return false;
      await revokeLoaded(grant);
      return true;
    },
    async isGrantRevoked(grantId) {
      return (await redis.get(K.grantRevoked(grantId))) !== null;
    },
    async isJtiRevoked(jti) {
      return (await redis.get(K.jtiRevoked(jti))) !== null;
    },
    async rememberAccessJti(grantId, jti) {
      const grant = await readGrant(grantId);
      if (!grant) return;
      grant.accessJtis = [...grant.accessJtis, jti].slice(-20);
      grant.lastUsedAt = Date.now();
      await writeGrant(grant);
    },
    async saveRefresh(tokenHash, grantId, ttlMs) {
      await redis.set(K.refresh(tokenHash), grantId, 'PX', ttlMs);
      const grant = await readGrant(grantId);
      if (grant) {
        grant.refreshHash = tokenHash;
        await writeGrant(grant);
      }
    },
    async consumeRefresh(tokenHash) {
      const result = (await redis.eval(
        CONSUME_REFRESH_LUA,
        2,
        K.refresh(tokenHash),
        K.refreshUsed(tokenHash),
        REFRESH_TTL_MS
      )) as [string, string] | null;
      if (!result) return null;
      const [status, grantId] = result;
      const grant = await readGrant(grantId);
      if (status === 'replay') {
        if (grant && !grant.revoked) await revokeLoaded(grant);
        return 'replay';
      }
      if (!grant || grant.revoked) return null;
      return grantId;
    },
  };
}

/**
 * Redis when REDIS_URL is set, memory otherwise. Memory state is lost on
 * restart and is not shared between instances, so production must set
 * REDIS_URL; NODE_ENV=production without it refuses to start.
 */
export async function createOAuthStateFromEnv(): Promise<OAuthState> {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'REDIS_URL is required in production: OAuth grants and refresh tokens must survive restarts and be shared across instances.'
      );
    }
    console.error('[oauthState] REDIS_URL unset — OAuth grants are in memory (lost on restart)');
    return createMemoryOAuthState();
  }
  const { default: Redis } = await import('ioredis');
  const client = new Redis(redisUrl, { maxRetriesPerRequest: 3, enableReadyCheck: true });
  client.on('error', (err: Error) => {
    console.error(`[oauthState] redis error: ${err.message}`);
  });
  return createRedisOAuthState(client as unknown as OAuthRedis);
}
