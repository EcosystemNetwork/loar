/**
 * POST /messages must re-authenticate every request (Wave 2, High). Before,
 * anyone holding a sessionId could drive an SSE session, and the session kept
 * working after its token expired or its grant was revoked.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway';
import { createMemoryOAuthState, type OAuthState } from '../src/oauth-state';
import { createMemorySessionStore } from '../src/sessionStore';
import { issueAccessToken } from '../src/tokens';

const WALLET = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const PING = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });

describe('gateway SSE POST /messages auth', () => {
  let server: http.Server;
  let base: string;
  let oauthState: OAuthState;
  const open: http.ClientRequest[] = [];

  const fakeFetch: typeof fetch = async (input) => {
    if (String(input).endsWith('/api/internal/mint-mcp-key')) {
      return new Response(JSON.stringify({ result: { data: { rawKey: 'loar_global_k' } } }), {
        status: 200,
      });
    }
    return new Response('no', { status: 500 });
  };

  async function grantToken(wallet: string, grantId: string) {
    await oauthState.saveGrant({
      grantId,
      walletAddress: wallet,
      clientId: 'c',
      clientName: 'c',
      redirectUri: 'https://c/cb',
      scope: 'mcp',
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      revoked: false,
      refreshHash: null,
      accessJtis: [],
    });
    const { token, jti } = await issueAccessToken({
      sub: wallet,
      scope: 'mcp',
      aud: 'http://gateway.test',
      grantId,
    });
    await oauthState.rememberAccessJti(grantId, jti);
    return token;
  }

  /** Opens GET /sse and resolves with the POST endpoint from the first event. */
  function openSse(token: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = http.get(`${base}/sse`, { headers: { Authorization: `Bearer ${token}` } });
      open.push(req);
      req.on('response', (res) => {
        if (res.statusCode !== 200) return reject(new Error(`sse ${res.statusCode}`));
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk;
          const m = buf.match(/data: (\/messages\?sessionId=[^\s]+)/);
          if (m) resolve(m[1]);
        });
      });
      req.on('error', reject);
    });
  }

  const post = (path: string, token?: string) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: PING,
    });

  beforeAll(async () => {
    process.env.OAUTH_JWT_SECRET = 'a'.repeat(48);
    process.env.MCP_KEY_CACHE_SECRET = 'b'.repeat(48);
    oauthState = createMemoryOAuthState();
    server = http.createServer(
      createGateway({
        issuer: 'http://gateway.test',
        loarServerUrl: 'http://loar.test',
        loarWebUrl: 'http://web.test',
        serviceKey: 'c'.repeat(48),
        allowlist: [],
        sessionStore: createMemorySessionStore(),
        oauthState,
        fetchImpl: fakeFetch,
        clientMetadataFetch: fakeFetch,
        lookupHost: async () => ['1.1.1.1'],
      })
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const req of open) req.destroy();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('rejects a POST with no bearer, even with a valid sessionId', async () => {
    const endpoint = await openSse(await grantToken(WALLET, 'g-anon'));
    expect((await post(endpoint)).status).toBe(401);
  });

  it('rejects an expired token', async () => {
    const token = await grantToken(WALLET, 'g-exp');
    const endpoint = await openSse(token);
    const expired = await new SignJWT({ scope: 'mcp', grantId: 'g-exp' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(WALLET)
      .setAudience('http://gateway.test')
      .setJti('expired-jti')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(new TextEncoder().encode(process.env.OAUTH_JWT_SECRET!));
    expect((await post(endpoint, expired)).status).toBe(401);
  });

  it("does not let another wallet's token drive the session", async () => {
    const endpoint = await openSse(await grantToken(WALLET, 'g-own'));
    const otherToken = await grantToken(OTHER, 'g-other');
    expect((await post(endpoint, otherToken)).status).toBe(404);
  });

  it('accepts the owner, then ends the session once its grant is revoked', async () => {
    const token = await grantToken(WALLET, 'g-live');
    const endpoint = await openSse(token);
    expect((await post(endpoint, token)).status).toBe(202);

    await oauthState.revokeGrant(WALLET, 'g-live');
    expect((await post(endpoint, token)).status).toBe(401);

    // A fresh token for the same wallet can't revive the revoked session.
    const fresh = await grantToken(WALLET, 'g-fresh');
    const res = await post(endpoint, fresh);
    expect([401, 404]).toContain(res.status);
    expect((await post(endpoint, fresh)).status).toBe(404);
  });
});
