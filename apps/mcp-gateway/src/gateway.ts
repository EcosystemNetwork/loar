/**
 * Request handler for the hosted MCP connector.
 * OAuth 2.1 (PKCE, refresh, dynamic registration, CIMD) plus /mcp and /sse.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { URL } from 'node:url';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import {
  LoarClient,
  createServer as createMcpServer,
  createStreamableEndpoint,
  setupHandlers,
  toolsForSession,
} from '@loar/mcp-server';
import type { OAuthClientRegistration } from './oauth-allowlist.js';
import { isRegisteredClient } from './oauth-allowlist.js';
import { readBody } from './read-body.js';
import { authorizationServerMetadata, protectedResourceMetadata } from './metadata.js';
import {
  ACCESS_TOKEN_TTL_SEC,
  issueAccessToken,
  newRefreshToken,
  verifyAccessToken,
} from './tokens.js';
import { normalizeRequestedScope } from './scopes.js';
import { createRateLimiter, clientIp } from './rate-limit.js';
import { isRegisterableRedirectUri, sameRedirectUri } from './redirect-uri.js';
import { fetchClientMetadata, metadataAllowsRedirect } from './cimd.js';
import {
  REFRESH_TTL_MS,
  createMemoryOAuthState,
  hashOpaque,
  type ConnectedGrant,
  type OAuthState,
} from './oauth-state.js';
import { sessionStore as defaultSessionStore, type PendingAuthorization } from './sessionStore.js';
import {
  buildMcpConsentStatement,
  hashAuthz,
  sanitizeConsentField,
  siweStatementMatches,
} from './siwe-consent.js';

type SessionStore = typeof defaultSessionStore;

export interface GatewayOptions {
  issuer: string;
  loarServerUrl: string;
  loarWebUrl: string;
  serviceKey: string;
  allowlist: readonly OAuthClientRegistration[];
  trustProxy?: boolean;
  sessionStore?: SessionStore;
  oauthState?: OAuthState;
  fetchImpl?: typeof fetch;
  lookupHost?: (hostname: string) => Promise<string[]>;
  /**
   * Tests only: replaces the pinned HTTPS read of client metadata documents.
   * Leave unset in production so the fetch connects to the checked address.
   */
  clientMetadataFetch?: typeof fetch;
}

export interface GatewayListener extends http.RequestListener {
  close(): Promise<void>;
}

export function createGateway(options: GatewayOptions): GatewayListener {
  const sessions = options.sessionStore ?? defaultSessionStore;
  const oauthState = options.oauthState ?? createMemoryOAuthState();
  const fetchImpl = options.fetchImpl ?? fetch;
  const allowlist = options.allowlist;
  const authorizeLimit = createRateLimiter({ windowMs: 60_000, max: 30 });
  const tokenLimit = createRateLimiter({ windowMs: 60_000, max: 60 });
  const registerLimit = createRateLimiter({ windowMs: 60 * 60_000, max: 10 });
  const callbackLimit = createRateLimiter({ windowMs: 60_000, max: 30 });

  const sseTransports = new Map<string, SseEntry>();

  const streamable = createStreamableEndpoint({
    wwwAuthenticate: wwwAuthenticate(options.issuer, '/mcp'),
    authenticate: (req) => authenticateBearer(req, options, sessions, oauthState, fetchImpl),
    bindServer: async (principal, transport) => {
      const mcp = createMcpServer();
      setupHandlers(mcp, principal.client, { tools: principal.tools });
      await mcp.connect(transport);
      return { close: () => mcp.close() };
    },
  });

  const listener = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', options.issuer);
    } catch {
      res.writeHead(400).end('Bad Request');
      return;
    }
    const ip = clientIp(req.headers, req.socket.remoteAddress, options.trustProxy === true);
    try {
      if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
        return json(res, 200, authorizationServerMetadata(options.issuer), {
          'Cache-Control': 'public, max-age=3600',
        });
      }
      if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource') {
        return json(res, 200, protectedResourceMetadata(options.issuer, '/mcp'));
      }
      if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource/mcp') {
        return json(res, 200, protectedResourceMetadata(options.issuer, '/mcp'));
      }
      if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource/sse') {
        return json(res, 200, protectedResourceMetadata(options.issuer, '/sse'));
      }
      if (req.method === 'GET' && url.pathname === '/authorize') {
        if (!authorizeLimit.allow(ip)) return rateLimited(res);
        return handleAuthorize(req, res, url, options, sessions, oauthState, allowlist);
      }
      if (
        (req.method === 'GET' || req.method === 'OPTIONS') &&
        url.pathname === '/pending-authorization'
      ) {
        if (req.method === 'GET' && !authorizeLimit.allow(ip)) return rateLimited(res);
        return handlePendingAuthorization(req, res, url, options, sessions);
      }
      if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/callback') {
        if (!callbackLimit.allow(ip)) return rateLimited(res);
        return handleCallback(req, res, url, options, sessions, fetchImpl);
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        if (!tokenLimit.allow(ip)) return rateLimited(res);
        return handleToken(req, res, options, sessions, oauthState);
      }
      if (req.method === 'POST' && url.pathname === '/register') {
        if (!registerLimit.allow(ip)) return rateLimited(res);
        return handleRegister(req, res, oauthState);
      }
      if (req.method === 'POST' && url.pathname === '/revoke') {
        if (!tokenLimit.allow(ip)) return rateLimited(res);
        return handleRevoke(req, res, options, oauthState);
      }
      if (url.pathname === '/grants' || url.pathname.startsWith('/grants/')) {
        return handleGrants(req, res, url, options, oauthState);
      }
      if (url.pathname === '/mcp') {
        await streamable.handle(req, res);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/sse') {
        return handleSse(req, res, options, sessions, oauthState, fetchImpl, sseTransports);
      }
      if (req.method === 'POST' && url.pathname === '/messages') {
        return handleMessages(req, res, url, sseTransports, options, oauthState);
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        return json(res, 200, {
          ok: true,
          sessions: sseTransports.size + streamable.size,
          issuer: options.issuer,
          version: '0.3.0',
        });
      }
      return json(res, 404, { error: 'not_found', path: url.pathname });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) return json(res, 500, { error: 'server_error', message });
    }
  };
  const gateway = listener as unknown as GatewayListener;
  gateway.close = async () => {
    await streamable.closeAll();
    await Promise.allSettled([...sseTransports.values()].map((entry) => entry.close()));
    sseTransports.clear();
  };
  return gateway;
}

function wwwAuthenticate(issuer: string, resourcePath: string): string {
  return `Bearer realm="${issuer}", resource_metadata="${issuer}/.well-known/oauth-protected-resource${resourcePath}"`;
}

type SseEntry = {
  transport: SSEServerTransport;
  /** `${wallet}:${scope}` of the bearer that opened the stream. */
  walletAddress: string;
  grantId: string;
  jti: string;
  close: () => Promise<void>;
};

/**
 * Live bearer check without minting a LOAR key: signature + expiry
 * (jwtVerify), then grant and jti revocation. Used on every POST /messages so
 * an SSE session can't outlive its token.
 */
async function verifyLiveBearer(req: http.IncomingMessage, oauthState: OAuthState) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const payload = await verifyAccessToken(token);
  if (!payload?.sub) return null;
  if (payload.grantId && (await oauthState.isGrantRevoked(payload.grantId))) return null;
  if (payload.jti && (await oauthState.isJtiRevoked(payload.jti))) return null;
  return {
    ownerKey: `${payload.sub.toLowerCase()}:${payload.scope || 'mcp'}`,
    grantId: payload.grantId,
    jti: payload.jti,
  };
}

async function authenticateBearer(
  req: http.IncomingMessage,
  options: GatewayOptions,
  sessions: SessionStore,
  oauthState: OAuthState,
  fetchImpl: typeof fetch
) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const payload = await verifyAccessToken(token);
  if (!payload?.sub) return null;
  if (payload.grantId && (await oauthState.isGrantRevoked(payload.grantId))) return null;
  if (payload.jti && (await oauthState.isJtiRevoked(payload.jti))) return null;
  const wallet = payload.sub.toLowerCase();
  const apiKey = await mintKey(
    wallet,
    payload.scope || 'mcp',
    sessions,
    fetchImpl,
    options.loarServerUrl,
    options.serviceKey
  );
  const tools = toolsForSession({
    profile: 'hosted',
    scopes: payload.scope.split(/\s+/),
  });
  return {
    ownerKey: `${wallet}:${payload.scope}`,
    client: new LoarClient({ serverUrl: options.loarServerUrl, apiKey }),
    tools,
  };
}

async function mintKey(
  wallet: string,
  scope: string,
  sessions: SessionStore,
  fetchImpl: typeof fetch,
  serverUrl: string,
  serviceKey: string
): Promise<string> {
  const cached = await sessions.getCachedApiKey(wallet, scope);
  if (cached) return cached;
  const res = await fetchImpl(`${serverUrl}/api/internal/mint-mcp-key`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Gateway-Service-Key': serviceKey,
    },
    body: JSON.stringify({ walletAddress: wallet, scope }),
  });
  if (!res.ok) throw new Error(`key-mint failed (${res.status})`);
  const json = (await res.json()) as { result?: { data?: { rawKey: string } } };
  const rawKey = json.result?.data?.rawKey;
  if (!rawKey) throw new Error('key-mint returned no rawKey');
  await sessions.cacheApiKey(wallet, rawKey, 30 * 24 * 60 * 60 * 1000, scope);
  return rawKey;
}

async function resolveClient(
  clientId: string,
  redirectUri: string,
  allowlist: readonly OAuthClientRegistration[],
  oauthState: OAuthState,
  clientMetadataFetch?: typeof fetch,
  lookupHost?: (hostname: string) => Promise<string[]>
): Promise<{ clientName: string } | null> {
  const claimed = allowlist.some((entry) => entry.clientId === clientId);
  if (claimed) {
    if (!isRegisteredClient(allowlist, clientId, redirectUri)) return null;
    return { clientName: clientId };
  }
  if (clientId.startsWith('https://')) {
    const metadata = await fetchClientMetadata(clientId, {
      fetchImpl: clientMetadataFetch,
      lookupHost,
    });
    if (!metadata || !metadataAllowsRedirect(metadata, redirectUri)) return null;
    return { clientName: metadata.clientName };
  }
  const registered = await oauthState.getClient(clientId);
  if (registered) {
    if (!registered.redirectUris.some((allowed) => sameRedirectUri(allowed, redirectUri)))
      return null;
    return { clientName: registered.clientName };
  }
  if (allowlist.length === 0 && isRegisteredClient(allowlist, clientId, redirectUri)) {
    return { clientName: clientId };
  }
  return null;
}

async function handleAuthorize(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  options: GatewayOptions,
  sessions: SessionStore,
  oauthState: OAuthState,
  allowlist: readonly OAuthClientRegistration[]
) {
  const clientId = url.searchParams.get('client_id');
  const redirectUri = url.searchParams.get('redirect_uri');
  const responseType = url.searchParams.get('response_type');
  const codeChallenge = url.searchParams.get('code_challenge');
  const codeChallengeMethod = url.searchParams.get('code_challenge_method');
  const state = url.searchParams.get('state') ?? '';
  if (!clientId || !redirectUri || responseType !== 'code') {
    return oauthError(res, 'invalid_request', 'missing client_id, redirect_uri, or response_type');
  }
  if (!codeChallenge || codeChallengeMethod !== 'S256') {
    return oauthError(res, 'invalid_request', 'PKCE S256 code_challenge required');
  }
  const scope = normalizeRequestedScope(url.searchParams.get('scope'));
  if (!scope.ok) return oauthError(res, 'invalid_scope', scope.error);
  const client = await resolveClient(
    clientId,
    redirectUri,
    allowlist,
    oauthState,
    options.clientMetadataFetch,
    options.lookupHost
  );
  if (!client) {
    return oauthError(res, 'invalid_client', 'client_id and redirect_uri must be registered');
  }
  const authzCode = `authz_${crypto.randomBytes(24).toString('hex')}`;
  const pending: PendingAuthorization = {
    clientId,
    clientName: client.clientName,
    redirectUri,
    codeChallenge,
    scope: scope.scope,
    state,
    createdAt: Date.now(),
  };
  await sessions.savePendingAuthorization(authzCode, pending);
  const siweUrl = new URL(`${options.loarWebUrl}/oauth/siwe`);
  siweUrl.searchParams.set('authz', authzCode);
  siweUrl.searchParams.set('return_to', `${options.issuer}/callback`);
  res.writeHead(302, { Location: siweUrl.toString() }).end();
  void req;
}

function corsHeaders(req: http.IncomingMessage, webUrl: string): Record<string, string> {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const allowed = new Set<string>([webUrl.replace(/\/$/, '')]);
  try {
    allowed.add(new URL(webUrl).origin);
  } catch {
    /* ignore malformed web URL */
  }
  allowed.add('https://loar.fun');
  if (process.env.NODE_ENV !== 'production') {
    allowed.add('http://localhost:3001');
    allowed.add('http://localhost:5173');
    allowed.add('http://127.0.0.1:3001');
  }
  if (!origin || !allowed.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

async function handlePendingAuthorization(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  options: GatewayOptions,
  sessions: SessionStore
) {
  const cors = corsHeaders(req, options.loarWebUrl);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors).end();
    return;
  }
  const authz = url.searchParams.get('authz') ?? '';
  if (!authz) {
    return json(res, 400, { error: 'invalid_request', error_description: 'missing authz' }, cors);
  }
  const pending = await sessions.peekPendingAuthorization(authz);
  if (!pending) {
    return json(
      res,
      404,
      { error: 'invalid_grant', error_description: 'authz code expired or unknown' },
      cors
    );
  }
  return json(
    res,
    200,
    {
      clientName: pending.clientName || pending.clientId,
      redirectUri: pending.redirectUri,
      scope: pending.scope,
      authzSha256: hashAuthz(authz),
    },
    { ...cors, 'Cache-Control': 'no-store' }
  );
}

async function handleCallback(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  options: GatewayOptions,
  sessions: SessionStore,
  fetchImpl: typeof fetch
) {
  let params: URLSearchParams;
  if (req.method === 'POST') {
    const body = await readBody(req);
    const ct = (req.headers['content-type'] || '').split(';')[0]?.trim();
    if (ct === 'application/json') {
      try {
        params = new URLSearchParams(JSON.parse(body || '{}') as Record<string, string>);
      } catch {
        return oauthError(res, 'invalid_request', 'invalid JSON body');
      }
    } else {
      params = new URLSearchParams(body);
    }
  } else {
    params = url.searchParams;
  }
  const authzCode = params.get('authz');
  const address = params.get('address');
  const signature = params.get('signature');
  const message = params.get('message');
  if (!authzCode || !address || !signature || !message) {
    return oauthError(res, 'invalid_request', 'missing authz/address/signature/message');
  }
  const pending = await sessions.peekPendingAuthorization(authzCode);
  if (!pending) return oauthError(res, 'invalid_grant', 'authz code expired or unknown');

  const expectedStatement = buildMcpConsentStatement({
    authz: authzCode,
    clientName: pending.clientName || pending.clientId,
    scope: pending.scope,
    redirectUri: pending.redirectUri,
  });
  if (!siweStatementMatches(message, expectedStatement)) {
    return oauthError(
      res,
      'access_denied',
      'SIWE statement does not match the pending authorization'
    );
  }

  let verifiedAddress = address.toLowerCase();
  const verifyHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.serviceKey) verifyHeaders['X-Gateway-Service-Key'] = options.serviceKey;
  const verifyRes = await fetchImpl(`${options.loarServerUrl}/auth/verify`, {
    method: 'POST',
    headers: verifyHeaders,
    body: JSON.stringify({ message, signature }),
  });
  if (!verifyRes.ok) return oauthError(res, 'access_denied', 'SIWE verification failed');
  const data = (await verifyRes.json()) as { address?: string };
  if (data.address) verifiedAddress = data.address.toLowerCase();

  const consumed = await sessions.consumePendingAuthorization(authzCode);
  if (!consumed) return oauthError(res, 'invalid_grant', 'authz code expired or unknown');

  await sessions.bindAuthorizationToWallet(authzCode, verifiedAddress, {
    clientId: pending.clientId,
    clientName: pending.clientName,
    redirectUri: pending.redirectUri,
    codeChallenge: pending.codeChallenge,
    scope: pending.scope,
  });
  const target = new URL(pending.redirectUri);
  target.searchParams.set('code', authzCode);
  if (pending.state) target.searchParams.set('state', pending.state);
  res.writeHead(302, { Location: target.toString() }).end();
}

async function handleToken(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: GatewayOptions,
  sessions: SessionStore,
  oauthState: OAuthState
) {
  const params = new URLSearchParams(await readBody(req));
  const grantType = params.get('grant_type');
  const clientId = params.get('client_id');
  if (!clientId) return oauthError(res, 'invalid_request', 'missing client_id');

  if (grantType === 'refresh_token') {
    const refresh = params.get('refresh_token');
    if (!refresh) return oauthError(res, 'invalid_request', 'missing refresh_token');
    const consumed = await oauthState.consumeRefresh(hashOpaque(refresh));
    if (consumed === 'replay') {
      return oauthError(res, 'invalid_grant', 'refresh token reuse');
    }
    if (!consumed) return oauthError(res, 'invalid_grant', 'refresh token unknown');
    const grant = await oauthState.getGrant(consumed);
    if (!grant || grant.revoked || grant.clientId !== clientId) {
      if (grant) await oauthState.revokeGrant(grant.walletAddress, grant.grantId);
      return oauthError(res, 'invalid_grant', 'refresh token rejected');
    }
    return issuePair(res, options.issuer, oauthState, grant);
  }

  if (grantType !== 'authorization_code') {
    return oauthError(res, 'unsupported_grant_type', 'unsupported grant_type');
  }
  const code = params.get('code');
  const codeVerifier = params.get('code_verifier');
  const redirectUri = params.get('redirect_uri');
  if (!code || !codeVerifier || !redirectUri) {
    return oauthError(res, 'invalid_request', 'missing code, code_verifier, or redirect_uri');
  }
  const bound = await sessions.consumeBoundAuthorization(code);
  if (!bound) return oauthError(res, 'invalid_grant', 'authz code unknown or already redeemed');
  if (bound.clientId !== clientId || !sameRedirectUri(bound.redirectUri, redirectUri)) {
    return oauthError(res, 'invalid_grant', 'client_id/redirect_uri mismatch');
  }
  const computed = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  if (computed !== bound.codeChallenge)
    return oauthError(res, 'invalid_grant', 'PKCE verifier mismatch');

  const grant: ConnectedGrant = {
    grantId: `gr_${crypto.randomBytes(16).toString('hex')}`,
    walletAddress: bound.walletAddress.toLowerCase(),
    clientId: bound.clientId,
    clientName: bound.clientName || bound.clientId,
    redirectUri: bound.redirectUri,
    scope: bound.scope || 'mcp',
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    revoked: false,
    refreshHash: null,
    accessJtis: [],
  };
  await oauthState.saveGrant(grant);
  return issuePair(res, options.issuer, oauthState, grant);
}

async function issuePair(
  res: http.ServerResponse,
  issuer: string,
  oauthState: OAuthState,
  grant: ConnectedGrant
) {
  const { token, jti } = await issueAccessToken({
    sub: grant.walletAddress,
    scope: grant.scope,
    aud: issuer,
    grantId: grant.grantId,
  });
  await oauthState.rememberAccessJti(grant.grantId, jti);
  const refresh = newRefreshToken();
  await oauthState.saveRefresh(hashOpaque(refresh), grant.grantId, REFRESH_TTL_MS);
  return json(
    res,
    200,
    {
      access_token: token,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SEC,
      refresh_token: refresh,
      scope: grant.scope,
    },
    { 'Cache-Control': 'no-store' }
  );
}

async function handleRegister(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  oauthState: OAuthState
) {
  let body: {
    client_name?: string;
    redirect_uris?: unknown;
    token_endpoint_auth_method?: string;
    grant_types?: unknown;
  };
  try {
    body = JSON.parse(await readBody(req)) as typeof body;
  } catch {
    return oauthError(res, 'invalid_client_metadata', 'invalid JSON');
  }
  const name =
    typeof body.client_name === 'string' ? sanitizeConsentField(body.client_name).slice(0, 80) : '';
  if (!name) return oauthError(res, 'invalid_client_metadata', 'client_name is required');
  if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') {
    return oauthError(res, 'invalid_client_metadata', 'only public clients are accepted');
  }
  if (
    !Array.isArray(body.redirect_uris) ||
    body.redirect_uris.length < 1 ||
    body.redirect_uris.length > 8
  ) {
    return oauthError(res, 'invalid_client_metadata', 'redirect_uris must contain 1 to 8 URLs');
  }
  const redirectUris: string[] = [];
  for (const uri of body.redirect_uris) {
    if (typeof uri !== 'string' || !isRegisterableRedirectUri(uri)) {
      return oauthError(
        res,
        'invalid_redirect_uri',
        'redirect_uri must be https, or http on loopback'
      );
    }
    redirectUris.push(uri);
  }
  const clientId = `dyn_${crypto.randomBytes(16).toString('hex')}`;
  await oauthState.saveClient({ clientId, clientName: name, redirectUris, createdAt: Date.now() });
  return json(res, 201, {
    client_id: clientId,
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
}

async function handleRevoke(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: GatewayOptions,
  oauthState: OAuthState
) {
  const params = new URLSearchParams(await readBody(req));
  const token = params.get('token') ?? '';
  const hint = params.get('token_type_hint');
  if (token.startsWith('rt_') || hint === 'refresh_token') {
    const consumed = await oauthState.consumeRefresh(hashOpaque(token));
    if (typeof consumed === 'string') {
      const grant = await oauthState.getGrant(consumed);
      if (grant) await oauthState.revokeGrant(grant.walletAddress, grant.grantId);
    }
  } else {
    const payload = await verifyAccessToken(token);
    if (payload?.grantId) {
      const grant = await oauthState.getGrant(payload.grantId);
      if (grant) await oauthState.revokeGrant(grant.walletAddress, grant.grantId);
    }
  }
  void options;
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end('{}');
}

async function handleGrants(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  options: GatewayOptions,
  oauthState: OAuthState
) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const payload = token ? await verifyAccessToken(token) : null;
  if (!payload?.sub) {
    res.writeHead(401, { 'WWW-Authenticate': wwwAuthenticate(options.issuer, '/mcp') }).end();
    return;
  }
  if (payload.grantId && (await oauthState.isGrantRevoked(payload.grantId))) {
    res.writeHead(401, { 'WWW-Authenticate': wwwAuthenticate(options.issuer, '/mcp') }).end();
    return;
  }
  if (payload.jti && (await oauthState.isJtiRevoked(payload.jti))) {
    res.writeHead(401, { 'WWW-Authenticate': wwwAuthenticate(options.issuer, '/mcp') }).end();
    return;
  }
  const wallet = payload.sub.toLowerCase();
  if (req.method === 'GET' && url.pathname === '/grants') {
    const grants = await oauthState.listGrants(wallet);
    return json(res, 200, {
      grants: grants.map((grant) => ({
        grant_id: grant.grantId,
        client_id: grant.clientId,
        client_name: grant.clientName,
        redirect_uri: grant.redirectUri,
        scope: grant.scope,
        created_at: new Date(grant.createdAt).toISOString(),
        last_used_at: new Date(grant.lastUsedAt).toISOString(),
      })),
    });
  }
  if (req.method === 'DELETE' && url.pathname.startsWith('/grants/')) {
    const grantId = decodeURIComponent(url.pathname.slice('/grants/'.length));
    const ok = await oauthState.revokeGrant(wallet, grantId);
    return json(res, ok ? 200 : 404, ok ? { revoked: true } : { error: 'not_found' });
  }
  return json(res, 405, { error: 'method_not_allowed' });
}

async function handleSse(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: GatewayOptions,
  sessions: SessionStore,
  oauthState: OAuthState,
  fetchImpl: typeof fetch,
  transports: Map<string, SseEntry>
) {
  const live = await verifyLiveBearer(req, oauthState);
  const principal = live
    ? await authenticateBearer(req, options, sessions, oauthState, fetchImpl)
    : null;
  if (!principal || !live) {
    res
      .writeHead(401, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': wwwAuthenticate(options.issuer, '/sse'),
      })
      .end(JSON.stringify({ error: 'invalid_token' }));
    return;
  }
  const mcp = createMcpServer();
  setupHandlers(mcp, principal.client, { tools: principal.tools });
  const transport = new SSEServerTransport('/messages', res);
  await mcp.connect(transport);
  const close = async () => {
    transports.delete(transport.sessionId);
    await transport.close().catch(() => undefined);
    await mcp.close().catch(() => undefined);
  };
  transports.set(transport.sessionId, {
    transport,
    walletAddress: principal.ownerKey,
    grantId: live.grantId,
    jti: live.jti,
    close,
  });
  req.on('close', () => void close());
}

async function handleMessages(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  transports: Map<string, SseEntry>,
  options: GatewayOptions,
  oauthState: OAuthState
) {
  const unauthorized = () =>
    res
      .writeHead(401, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': wwwAuthenticate(options.issuer, '/sse'),
      })
      .end(JSON.stringify({ error: 'invalid_token' }));

  // Authenticate before touching the session so an unauthenticated caller
  // learns nothing about which session ids exist.
  const live = await verifyLiveBearer(req, oauthState);
  if (!live) return unauthorized();
  const sessionId = url.searchParams.get('sessionId');
  const entry = sessionId ? transports.get(sessionId) : undefined;
  if (!entry || entry.walletAddress !== live.ownerKey) {
    return json(res, 404, { error: 'unknown sessionId' });
  }
  // The token that opened the stream was revoked: end the session itself.
  if (
    (entry.grantId && (await oauthState.isGrantRevoked(entry.grantId))) ||
    (entry.jti && (await oauthState.isJtiRevoked(entry.jti)))
  ) {
    await entry.close();
    return unauthorized();
  }
  const body = await readBody(req);
  const { PassThrough } = await import('node:stream');
  const replay = new PassThrough();
  replay.end(body);
  Object.assign(replay, { headers: req.headers, method: req.method, url: req.url });
  await entry.transport.handlePostMessage(replay as unknown as http.IncomingMessage, res);
}

function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extra: Record<string, string> = {}
) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...extra }).end(JSON.stringify(body));
}

function rateLimited(res: http.ServerResponse) {
  res
    .writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' })
    .end(JSON.stringify({ error: 'slow_down', error_description: 'too many requests' }));
}

function oauthError(res: http.ServerResponse, code: string, description: string) {
  json(res, 400, { error: code, error_description: description });
}
