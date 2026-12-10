/**
 * Exact redirect_uri checks for dynamically registered clients and CIMD.
 *
 * The static allowlist in oauth-allowlist.ts is unchanged and still uses
 * prefix matching for pre-registered client ids. This module is the stricter
 * path: https only (http solely for loopback), no fragments, no userinfo,
 * no wildcards, and an exact URL match.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isRegisterableRedirectUri(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash) return false;
  if (uri.includes('*') || uri.includes('\\')) return false;
  if (url.protocol === 'https:') {
    if (!url.hostname || LOOPBACK_HOSTS.has(url.hostname)) return false;
    if (isIpLiteral(url.hostname) && isBlockedIpLiteral(url.hostname)) return false;
    return true;
  }
  if (url.protocol === 'http:') {
    return LOOPBACK_HOSTS.has(url.hostname);
  }
  return false;
}

export function sameRedirectUri(left: string, right: string): boolean {
  try {
    const a = new URL(left);
    const b = new URL(right);
    if (a.protocol !== b.protocol || a.hostname !== b.hostname) return false;
    if (a.port !== b.port) return false;
    if (a.pathname !== b.pathname || a.search !== b.search) return false;
    return !a.hash && !b.hash;
  } catch {
    return false;
  }
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

function isBlockedIpLiteral(host: string): boolean {
  if (
    host === '0.0.0.0' ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.')
  ) {
    return true;
  }
  if (host.startsWith('169.254.') || host.startsWith('172.')) {
    const second = Number(host.split('.')[1]);
    if (host.startsWith('169.254.') || (second >= 16 && second <= 31)) return true;
  }
  return (
    host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')
  );
}
