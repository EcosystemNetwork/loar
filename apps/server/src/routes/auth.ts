/**
 * Session routes. Sign-in itself is in login.ts.
 *
 * POST /auth/refresh             refresh the session cookie
 * POST /auth/revoke              sign out
 * GET  /auth/me                  current session (account ID, expiry)
 * POST /auth/mcp-consent         approve an MCP connector request
 * POST /auth/mcp-consent/redeem  gateway only: turn an approval into an account ID
 *
 * Session tokens live in httpOnly cookies and are never exposed to page scripts.
 */
import { timingSafeEqual } from 'crypto';
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  issueConsentGrant,
  redeemConsentGrant,
  refreshSessionToken,
  revokeToken,
  verifySessionToken,
} from '../lib/session';
import { recordAuthEvent } from '../lib/metrics';

export const authRoutes = new Hono();

/** Shared secret the MCP gateway sends when it redeems a consent grant. Browsers never have it. */
export const MIN_GATEWAY_SERVICE_KEY_LENGTH = 32;

export function gatewayServiceKeyMatches(provided: string | undefined): boolean {
  const expected = process.env.MCP_GATEWAY_SERVICE_KEY;
  if (!expected || expected.length < MIN_GATEWAY_SERVICE_KEY_LENGTH || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// Default IS_PRODUCTION to true unless NODE_ENV is explicitly development/test.
// Staging/preview deploys frequently ship with NODE_ENV unset, which previously
// fell through to the non-prod branch — leaking `Secure: false` cookies over
// plaintext http and widening SameSite to Lax. Fail-safe default closes that.
const IS_DEV_OR_TEST = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
const IS_PRODUCTION = !IS_DEV_OR_TEST;
const COOKIE_NAME = 'siwe-session';
const COOKIE_MAX_AGE = 24 * 60 * 60; // 24h in seconds (matches JWT TTL)

/** Set the session cookie with security attributes. */
function setSessionCookie(c: any, token: string) {
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    // Always prefer Secure. The only case where we drop it is local
    // development where the dev server is http://localhost.
    secure: IS_PRODUCTION,
    // Strict in all non-dev envs — top-level cross-site navigations don't
    // carry the cookie, closing cookie-swap / session-fixation windows.
    sameSite: IS_DEV_OR_TEST ? 'Lax' : 'Strict',
    path: '/',
    maxAge: COOKIE_MAX_AGE,
  });
}

/** Clear the session cookie. */
function clearSessionCookie(c: any) {
  deleteCookie(c, COOKIE_NAME, {
    httpOnly: true,
    secure: IS_PRODUCTION,
    sameSite: IS_DEV_OR_TEST ? 'Lax' : 'Strict',
    path: '/',
  });
}

/** Extract the session token from cookie or Authorization header (backward compat). */
function getSessionToken(c: any): string | undefined {
  // Prefer cookie (new flow)
  const cookieToken = getCookie(c, COOKIE_NAME);
  if (cookieToken) return cookieToken;
  // Fall back to Authorization header (API key users, legacy clients)
  return c.req.header('Authorization')?.replace('Bearer ', '') || undefined;
}

const CONSENT_RE = /^[a-f0-9]{64}$/;

/**
 * MCP connector consent, step 1. The signed-in user approves a request on
 * loar.fun/oauth/connect and gets a two-minute, single-use grant tied to that
 * exact request (`consent` is the SHA-256 of the consent statement).
 */
authRoutes.post('/mcp-consent', async (c) => {
  // Cookie only: an API key or bearer token must not be able to approve a connector.
  const token = getCookie(c, COOKIE_NAME);
  const payload = token ? await verifySessionToken(token) : null;
  if (!payload?.sub) return c.json({ error: 'Sign in to approve this request' }, 401);

  const body = (await c.req.json().catch(() => null)) as { consent?: unknown } | null;
  if (typeof body?.consent !== 'string' || !CONSENT_RE.test(body.consent)) {
    return c.json({ error: 'Invalid consent' }, 400);
  }
  recordAuthEvent('mcp_consent', 'success');
  return c.json({ grant: await issueConsentGrant(payload.sub, body.consent) });
});

/** MCP connector consent, step 2. Only the MCP gateway can redeem a grant. */
authRoutes.post('/mcp-consent/redeem', async (c) => {
  if (!gatewayServiceKeyMatches(c.req.header('X-Gateway-Service-Key'))) {
    return c.json({ error: 'invalid_service_key' }, 401);
  }
  const body = (await c.req.json().catch(() => null)) as {
    grant?: unknown;
    consent?: unknown;
  } | null;
  if (typeof body?.grant !== 'string' || typeof body.consent !== 'string') {
    return c.json({ error: 'grant and consent are required' }, 400);
  }
  const address = await redeemConsentGrant(body.grant, body.consent);
  if (!address) {
    recordAuthEvent('mcp_consent', 'failure');
    return c.json({ error: 'Invalid or expired grant' }, 401);
  }
  return c.json({ address });
});

/** Refresh an existing session — reads cookie, sets new cookie. */
authRoutes.post('/refresh', async (c) => {
  const token = getSessionToken(c);
  if (!token) {
    return c.json({ error: 'No session' }, 401);
  }

  try {
    const newToken = await refreshSessionToken(token);
    if (!newToken) {
      recordAuthEvent('refresh', 'failure');
      clearSessionCookie(c);
      return c.json({ error: 'Session expired or invalid. Please sign in again.' }, 401);
    }

    setSessionCookie(c, newToken);

    const payload = JSON.parse(Buffer.from(newToken.split('.')[1], 'base64').toString());
    recordAuthEvent('refresh', 'success');
    return c.json({ ok: true, expiresAt: payload.exp * 1000 });
  } catch {
    recordAuthEvent('refresh', 'failure');
    clearSessionCookie(c);
    return c.json({ error: 'Refresh failed' }, 401);
  }
});

/** Revoke the current session token (logout) and clear cookie. */
authRoutes.post('/revoke', async (c) => {
  const token = getSessionToken(c);

  if (token) {
    try {
      const payload = await verifySessionToken(token);
      if (payload?.jti) {
        await revokeToken(payload.jti);
      }
    } catch {
      // Best-effort revocation
    }
  }

  clearSessionCookie(c);
  return c.json({ ok: true });
});

/** Check current session — returns address + expiry if authenticated. */
authRoutes.get('/me', async (c) => {
  const token = getSessionToken(c);
  if (!token) {
    return c.json({ authenticated: false }, 200);
  }

  const payload = await verifySessionToken(token);
  if (!payload?.sub) {
    clearSessionCookie(c);
    return c.json({ authenticated: false }, 200);
  }

  return c.json({
    authenticated: true,
    address: payload.sub,
    expiresAt: payload.exp ? payload.exp * 1000 : null,
  });
});
