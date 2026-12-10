/**
 * Client ID Metadata Documents.
 *
 * When client_id is an https URL, fetch that document and require the
 * requested redirect_uri to be listed exactly. The fetch refuses private
 * and loopback addresses, credentials, and redirects.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isRegisterableRedirectUri, sameRedirectUri } from './redirect-uri.js';

export interface ClientMetadata {
  clientId: string;
  clientName: string;
  redirectUris: string[];
}

const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal']);

export async function fetchClientMetadata(
  clientIdUrl: string,
  deps: {
    fetchImpl: typeof fetch;
    lookupHost?: (hostname: string) => Promise<string[]>;
  }
): Promise<ClientMetadata | null> {
  let url: URL;
  try {
    url = new URL(clientIdUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
  if (url.port && url.port !== '443') return null;
  if (
    BLOCKED_HOSTS.has(url.hostname) ||
    url.hostname.endsWith('.local') ||
    url.hostname.endsWith('.internal')
  ) {
    return null;
  }

  const lookupHost =
    deps.lookupHost ??
    (async (hostname: string) => {
      const records = await lookup(hostname, { all: true });
      return records.map((record) => record.address);
    });
  let addresses: string[];
  try {
    addresses = await lookupHost(url.hostname);
  } catch {
    return null;
  }
  if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address))) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  let response: Response;
  try {
    response = await deps.fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (response.status >= 300 && response.status < 400) return null;
  if (!response.ok) return null;
  const text = await response.text();
  if (text.length > 65_536) return null;
  let body: {
    client_id?: string;
    client_name?: string;
    redirect_uris?: unknown;
  };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return null;
  }
  if (body.client_id && body.client_id !== clientIdUrl) return null;
  if (!Array.isArray(body.redirect_uris)) return null;
  const redirectUris = body.redirect_uris.filter(
    (item): item is string => typeof item === 'string' && isRegisterableRedirectUri(item)
  );
  if (redirectUris.length === 0) return null;
  const clientName =
    typeof body.client_name === 'string' ? body.client_name.slice(0, 80) : url.hostname;
  return { clientId: clientIdUrl, clientName, redirectUris };
}

export function metadataAllowsRedirect(metadata: ClientMetadata, redirectUri: string): boolean {
  return metadata.redirectUris.some((allowed) => sameRedirectUri(allowed, redirectUri));
}

function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) {
    const [a, b] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  const lower = address.toLowerCase();
  return (
    lower === '::1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80') ||
    lower.startsWith('::ffff:127.') ||
    lower.startsWith('::ffff:10.') ||
    lower.startsWith('::ffff:192.168.')
  );
}
