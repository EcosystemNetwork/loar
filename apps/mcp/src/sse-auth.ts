/**
 * Access checks for the MCP server's SSE (HTTP) listener: a bearer token is
 * required unless the server is bound to loopback (localhost) for local dev.
 */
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

/** Hostname part of a Host header or URL host: strips port and IPv6 brackets. */
function hostnameOf(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']') === -1 ? undefined : h.indexOf(']'));
  const colon = h.indexOf(':');
  return colon === -1 ? h : h.slice(0, colon);
}

/**
 * DNS-rebinding guard for a loopback listener. A page on attacker.example
 * that rebinds its name to 127.0.0.1 still sends `Host: attacker.example`
 * and `Origin: https://attacker.example`, so both must name loopback.
 * Listeners bound elsewhere require a bearer token instead and are skipped.
 */
export function loopbackRequestAllowed(
  headers: { host?: string; origin?: string | string[] },
  bindHost: string
): boolean {
  if (!isLoopbackHost(bindHost)) return true;
  if (!headers.host || !isLoopbackHost(hostnameOf(headers.host))) return false;
  const origin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin;
  if (origin === undefined) return true; // non-browser clients send no Origin
  try {
    const u = new URL(origin);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(hostnameOf(u.host))
    );
  } catch {
    return false; // includes the opaque "null" origin
  }
}
