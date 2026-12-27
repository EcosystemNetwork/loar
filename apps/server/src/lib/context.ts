/**
 * tRPC context factory -- extracts the authenticated user (if any) from the
 * incoming request headers/cookies and makes it available to all tRPC procedures.
 *
 * Supports session tokens (httpOnly cookie or Bearer header) and API key auth.
 */
import type { Context as HonoContext } from 'hono';
import { getCookie } from 'hono/cookie';
import { checksumAccountId } from './account-id';
import { verifyAuth, type AuthUser } from './auth';
import { getClientKey } from '../middleware/rate-limit';

export type CreateContextOptions = {
  context: HonoContext;
};

export async function createContext({ context }: CreateContextOptions) {
  // Extract session from httpOnly cookie (preferred) or headers (fallback)
  const cookieToken = getCookie(context, 'siwe-session');
  const user = await verifyAuth(context.req.raw.headers, cookieToken);

  // Normalize addresses to checksummed format for consistent comparisons
  if (user?.address) {
    try {
      user.address = checksumAccountId(user.address);
      user.uid = user.address.toLowerCase();
    } catch {
      // Invalid address — leave as-is
    }
  }

  // Reuse the same extractor the HTTP rate limiter uses so both paths agree
  // on what counts as "the client IP". Previously this trusted XFF/CF
  // unconditionally, which let any caller set `X-Forwarded-For: <random>`
  // and punch through per-IP rate limits on tRPC procedures (notably
  // analytics.recordView). getClientKey gates XFF trust on TRUST_PROXY
  // and validates IP format.
  const clientIp = getClientKey(context);

  return { user, clientIp };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
