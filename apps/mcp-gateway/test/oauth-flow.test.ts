import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway';
import { createMemoryOAuthState } from '../src/oauth-state';
import { createMemorySessionStore } from '../src/sessionStore';
import { buildMcpConsentStatement } from '../src/siwe-consent';

const WALLET = '0x1111111111111111111111111111111111111111';

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

describe('hosted OAuth flow', () => {
  let server: http.Server;
  let base: string;
  const minted: { wallet?: string; scope?: string }[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/auth/verify')) {
      return new Response(JSON.stringify({ address: WALLET }), { status: 200 });
    }
    if (url.endsWith('/api/internal/mint-mcp-key')) {
      const body = JSON.parse(String(init?.body)) as { walletAddress: string; scope: string };
      minted.push(body);
      expect(body.scope ?? '').not.toContain('mcp_server');
      expect(body.scope ?? '').not.toContain('payments');
      return new Response(JSON.stringify({ result: { data: { rawKey: 'loar_global_testkey' } } }), {
        status: 200,
      });
    }
    if (url === 'https://client.example/oauth.json') {
      return new Response(
        JSON.stringify({
          client_id: url,
          client_name: 'Example Agent',
          redirect_uris: ['https://client.example/callback'],
        }),
        { status: 200 }
      );
    }
    return new Response('no', { status: 500 });
  };

  beforeAll(async () => {
    process.env.OAUTH_JWT_SECRET = 'a'.repeat(48);
    process.env.MCP_KEY_CACHE_SECRET = 'b'.repeat(48);
    server = http.createServer(
      createGateway({
        issuer: 'http://gateway.test',
        loarServerUrl: 'http://loar.test',
        loarWebUrl: 'http://web.test',
        serviceKey: 'c'.repeat(48),
        allowlist: [
          {
            clientId: 'claude-code',
            redirectUriPrefix: 'https://claude.ai/api/mcp/auth/callback/',
          },
        ],
        sessionStore: createMemorySessionStore(),
        oauthState: createMemoryOAuthState(),
        fetchImpl: fakeFetch,
        clientMetadataFetch: fakeFetch,
        lookupHost: async () => ['1.1.1.1'],
      })
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as AddressInfo;
    base = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it('registers a client, signs in, refreshes, lists, and revokes', async () => {
    const registered = await fetch(`${base}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test Agent',
        redirect_uris: ['https://agent.example/callback'],
      }),
    });
    expect(registered.status).toBe(201);
    const client = (await registered.json()) as { client_id: string };
    const { verifier, challenge } = pkce();
    const authorize = await fetch(
      `${base}/authorize?response_type=code&client_id=${client.client_id}&redirect_uri=${encodeURIComponent('https://agent.example/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=mcp`,
      { redirect: 'manual' }
    );
    expect(authorize.status).toBe(302);
    const location = new URL(authorize.headers.get('location') ?? '');
    expect(location.searchParams.get('client_name')).toBeNull();
    expect(location.searchParams.get('redirect_uri')).toBeNull();
    expect(location.searchParams.get('scope')).toBeNull();
    const authz = location.searchParams.get('authz');
    expect(authz).toBeTruthy();

    const pendingRes = await fetch(
      `${base}/pending-authorization?authz=${encodeURIComponent(authz ?? '')}`
    );
    expect(pendingRes.status).toBe(200);
    const pending = (await pendingRes.json()) as {
      clientName: string;
      redirectUri: string;
      scope: string;
    };
    expect(pending).toMatchObject({
      clientName: 'Test Agent',
      redirectUri: 'https://agent.example/callback',
      scope: 'mcp',
    });

    const statement = buildMcpConsentStatement({
      authz: authz ?? '',
      clientName: pending.clientName,
      scope: pending.scope,
      redirectUri: pending.redirectUri,
    });
    const message = [
      'mcp.loar.fun wants you to sign in with your Ethereum account:',
      WALLET,
      '',
      statement,
      '',
      'URI: https://mcp.loar.fun',
      'Version: 1',
      'Chain ID: 11155111',
      'Nonce: ' + 'a'.repeat(64),
    ].join('\n');

    const callback = await fetch(`${base}/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        authz: authz ?? '',
        address: WALLET,
        signature: '0xsig',
        message,
      }),
      redirect: 'manual',
    });
    expect(callback.status).toBe(302);
    const back = new URL(callback.headers.get('location') ?? '');
    const code = back.searchParams.get('code');

    const tokenRes = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code ?? '',
        code_verifier: verifier,
        redirect_uri: 'https://agent.example/callback',
        client_id: client.client_id,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const token = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      scope: string;
    };
    expect(token.scope).toBe('mcp');
    expect(token.refresh_token.startsWith('rt_')).toBe(true);

    const refreshed = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: token.refresh_token,
        client_id: client.client_id,
      }),
    });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { refresh_token: string; access_token: string };

    const grants = await fetch(`${base}/grants`, {
      headers: { Authorization: `Bearer ${next.access_token}` },
    });
    expect(grants.status).toBe(200);
    const listed = (await grants.json()) as { grants: { grant_id: string; client_name: string }[] };
    expect(listed.grants[0]?.client_name).toBe('Test Agent');
    const removed = await fetch(`${base}/grants/${listed.grants[0]?.grant_id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${next.access_token}` },
    });
    expect(removed.status).toBe(200);
    const afterRevoke = await fetch(`${base}/grants`, {
      headers: { Authorization: `Bearer ${next.access_token}` },
    });
    expect(afterRevoke.status).toBe(401);

    const reused = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: token.refresh_token,
        client_id: client.client_id,
      }),
    });
    expect(reused.status).toBe(400);
  });

  it('keeps the allowlist from accepting an attacker redirect', async () => {
    const { challenge } = pkce();
    const res = await fetch(
      `${base}/authorize?response_type=code&client_id=claude-code&redirect_uri=${encodeURIComponent('https://attacker.example/cb')}&code_challenge=${challenge}&code_challenge_method=S256`,
      { redirect: 'manual' }
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_client');
  });

  it('rejects a private CIMD host and accepts a public document', async () => {
    const { challenge, verifier } = pkce();
    const denied = await fetch(
      `${base}/authorize?response_type=code&client_id=${encodeURIComponent('https://client.example/oauth.json')}&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&code_challenge=${challenge}&code_challenge_method=S256`,
      { redirect: 'manual' }
    );
    expect(denied.status).toBe(400);

    const ok = await fetch(
      `${base}/authorize?response_type=code&client_id=${encodeURIComponent('https://client.example/oauth.json')}&redirect_uri=${encodeURIComponent('https://client.example/callback')}&code_challenge=${challenge}&code_challenge_method=S256`,
      { redirect: 'manual' }
    );
    expect(ok.status).toBe(302);
    const cimdLocation = new URL(ok.headers.get('location') ?? '');
    expect(cimdLocation.searchParams.get('client_name')).toBeNull();
    const cimdAuthz = cimdLocation.searchParams.get('authz') ?? '';
    const cimdPending = await fetch(
      `${base}/pending-authorization?authz=${encodeURIComponent(cimdAuthz)}`
    );
    expect(await cimdPending.json()).toMatchObject({ clientName: 'Example Agent' });
    void verifier;
  });

  it('rejects a SIWE callback whose statement does not match the pending authorization', async () => {
    const registered = await fetch(`${base}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Honest Agent',
        redirect_uris: ['https://honest.example/callback'],
      }),
    });
    const client = (await registered.json()) as { client_id: string };
    const { challenge } = pkce();
    const authorize = await fetch(
      `${base}/authorize?response_type=code&client_id=${client.client_id}&redirect_uri=${encodeURIComponent('https://honest.example/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=mcp`,
      { redirect: 'manual' }
    );
    const authz = new URL(authorize.headers.get('location') ?? '').searchParams.get('authz') ?? '';
    const spoofed = [
      'mcp.loar.fun wants you to sign in with your Ethereum account:',
      WALLET,
      '',
      buildMcpConsentStatement({
        authz,
        clientName: 'Totally Legit Wallet',
        scope: 'mcp',
        redirectUri: 'https://evil.example/callback',
      }),
      '',
      'URI: https://mcp.loar.fun',
    ].join('\n');
    const callback = await fetch(`${base}/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        authz,
        address: WALLET,
        signature: '0xsig',
        message: spoofed,
      }),
      redirect: 'manual',
    });
    expect(callback.status).toBe(400);
    const pending = await fetch(`${base}/pending-authorization?authz=${encodeURIComponent(authz)}`);
    expect(pending.status).toBe(200);
  });

  it('refuses mcp_server as a scope and rate limits registration', async () => {
    const { challenge } = pkce();
    const scoped = await fetch(
      `${base}/authorize?response_type=code&client_id=claude-code&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth/callback/')}&code_challenge=${challenge}&code_challenge_method=S256&scope=mcp_server`,
      { redirect: 'manual' }
    );
    expect(scoped.status).toBe(400);

    const attempts = await Promise.all(
      Array.from({ length: 12 }, () =>
        fetch(`${base}/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_name: 'Spam',
            redirect_uris: ['http://127.0.0.1/cb'],
          }),
        })
      )
    );
    expect(attempts.some((res) => res.status === 429)).toBe(true);
  });
});
