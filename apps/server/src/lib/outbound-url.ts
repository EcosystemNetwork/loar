/**
 * Shared outbound fetch guard for server-side downloads of media.
 *
 * https only, host allowlist (exact or dot-suffix, never a substring),
 * DNS resolution with private / loopback / link-local addresses blocked,
 * and redirects refused so a hop cannot land on a blocked target.
 */
import { isAllowedMediaHost } from './media-hosts';
import { isEphemeralHost } from './rehost-ephemeral';
import { safeFetch } from './url-validator';

export function isAllowedOutboundUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  return isAllowedMediaHost(parsed.toString()) || isEphemeralHost(parsed.hostname);
}

export async function fetchAllowedMedia(
  rawUrl: string,
  init: Omit<RequestInit, 'dispatcher' | 'redirect'> = {}
): Promise<Response> {
  if (!isAllowedOutboundUrl(rawUrl)) {
    throw new Error('Media URL host is not allowed');
  }
  return safeFetch(rawUrl, { ...init, redirect: 'error' });
}
