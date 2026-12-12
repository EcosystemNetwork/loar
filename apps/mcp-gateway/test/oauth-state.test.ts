import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createMemoryOAuthState,
  createRedisOAuthState,
  hashOpaque,
  REFRESH_TTL_MS,
  type ConnectedGrant,
  type OAuthRedis,
  type OAuthState,
} from '../src/oauth-state';

const WALLET = '0xAbCdEf0000000000000000000000000000000001';

function grant(overrides: Partial<ConnectedGrant> = {}): ConnectedGrant {
  return {
    grantId: `gr_${randomBytes(8).toString('hex')}`,
    walletAddress: WALLET.toLowerCase(),
    clientId: 'client-a',
    clientName: 'Client A',
    redirectUri: 'https://client.example/cb',
    scope: 'mcp',
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    revoked: false,
    refreshHash: null,
    accessJtis: [],
    ...overrides,
  };
}

function behavesLikeOAuthState(name: string, make: () => OAuthState) {
  describe(name, () => {
    it('stores clients', async () => {
      const state = make();
      const clientId = `dcr_${randomBytes(6).toString('hex')}`;
      await state.saveClient({
        clientId,
        clientName: 'X',
        redirectUris: ['https://x.example/cb'],
        createdAt: 1,
      });
      expect((await state.getClient(clientId))?.redirectUris).toEqual(['https://x.example/cb']);
      expect(await state.getClient('missing')).toBeNull();
    });

    it('rotates a refresh token once and treats reuse as replay', async () => {
      const state = make();
      const g = grant();
      await state.saveGrant(g);
      await state.rememberAccessJti(g.grantId, 'jti-1');
      const hash = hashOpaque(`rt_${randomBytes(8).toString('hex')}`);
      await state.saveRefresh(hash, g.grantId, REFRESH_TTL_MS);

      expect(await state.consumeRefresh(hash)).toBe(g.grantId);
      expect(await state.consumeRefresh(hash)).toBe('replay');
      expect(await state.isGrantRevoked(g.grantId)).toBe(true);
      expect(await state.isJtiRevoked('jti-1')).toBe(true);
      expect(await state.listGrants(WALLET)).toEqual([]);
    });

    it('returns null for an unknown refresh token', async () => {
      expect(await make().consumeRefresh(hashOpaque('nope'))).toBeNull();
    });

    it('lists and revokes grants by wallet only', async () => {
      const state = make();
      const g = grant();
      await state.saveGrant(g);
      const hash = hashOpaque(`rt_${randomBytes(8).toString('hex')}`);
      await state.saveRefresh(hash, g.grantId, REFRESH_TTL_MS);

      const listed = await state.listGrants(WALLET);
      expect(listed.map((x) => x.grantId)).toContain(g.grantId);

      expect(await state.revokeGrant('0x0000000000000000000000000000000000000002', g.grantId)).toBe(
        false
      );
      expect(await state.revokeGrant(WALLET, g.grantId)).toBe(true);
      expect(await state.isGrantRevoked(g.grantId)).toBe(true);
      // The live refresh token died with the grant.
      expect(await state.consumeRefresh(hash)).not.toBe(g.grantId);
    });

    it('keeps a revocation even if the grant is rewritten afterwards', async () => {
      const state = make();
      const g = grant();
      await state.saveGrant(g);
      await state.revokeGrant(WALLET, g.grantId);
      await state.rememberAccessJti(g.grantId, 'late-jti');
      expect(await state.isGrantRevoked(g.grantId)).toBe(true);
      expect((await state.getGrant(g.grantId))?.revoked).toBe(true);
    });
  });
}

behavesLikeOAuthState('memory OAuth state', createMemoryOAuthState);

const redisUrl = process.env.TEST_REDIS_URL;
describe.skipIf(!redisUrl)('redis OAuth state', () => {
  let client: (OAuthRedis & { quit(): Promise<unknown> }) | undefined;
  const states: OAuthState[] = [];

  beforeAll(async () => {
    const { default: Redis } = await import('ioredis');
    client = new Redis(redisUrl!) as unknown as OAuthRedis & { quit(): Promise<unknown> };
  });
  afterAll(async () => {
    await client?.quit();
  });

  behavesLikeOAuthState('redis backend', () => {
    const state = createRedisOAuthState(client!);
    states.push(state);
    return state;
  });

  it('shares a grant between two gateway instances', async () => {
    const a = createRedisOAuthState(client!);
    const b = createRedisOAuthState(client!);
    const g = grant();
    await a.saveGrant(g);
    const hash = hashOpaque(`rt_${randomBytes(8).toString('hex')}`);
    await a.saveRefresh(hash, g.grantId, REFRESH_TTL_MS);
    expect(await b.consumeRefresh(hash)).toBe(g.grantId);
    expect(await a.consumeRefresh(hash)).toBe('replay');
    expect(await b.isGrantRevoked(g.grantId)).toBe(true);
  });
});
