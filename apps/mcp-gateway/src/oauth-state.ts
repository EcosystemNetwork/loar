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
