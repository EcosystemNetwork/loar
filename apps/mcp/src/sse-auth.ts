import { timingSafeEqual } from 'crypto';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host);
}

/**
 * A public SSE listener must present a shared bearer token. Loopback without
 * a token is allowed for local stdio-adjacent dev. Binding 0.0.0.0 with no
 * token is refused so the documented public listener is not anonymous.
 */
export function sseListenerAllowed(host: string, token: string | undefined): boolean {
  if (token && token.length >= 16) return true;
  return isLoopbackHost(host);
}

export function sseRequestAuthorized(
  authorizationHeader: string | undefined,
  token: string | undefined,
  host: string
): boolean {
  if (!token) return isLoopbackHost(host);
  const provided = authorizationHeader?.startsWith('Bearer ')
    ? authorizationHeader.slice('Bearer '.length)
    : '';
  const a = Buffer.from(token);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
