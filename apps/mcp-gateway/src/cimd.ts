/**
 * Client ID Metadata Documents.
 *
 * When client_id is an https URL, fetch that document and require the
 * requested redirect_uri to be listed exactly. The fetch refuses private
 * and loopback addresses, credentials, and redirects.
 */
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isRegisterableRedirectUri, sameRedirectUri } from './redirect-uri.js';

const MAX_DOCUMENT_BYTES = 65_536;
const FETCH_TIMEOUT_MS = 5_000;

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

  const pinnedIp = addresses[0]!;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let status = 0;
  let text = '';
  try {
    if (deps.fetchImpl) {
      const response = await deps.fetchImpl(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      status = response.status;
      if (status < 300 || status >= 400) {
        text = await readLimitedResponse(response, MAX_DOCUMENT_BYTES, controller.signal);
      }
    } else {
      const pinned = await readPinnedDocument(url, pinnedIp, controller.signal);
      status = pinned.status;
      text = pinned.body;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (status < 200 || status >= 300) return null;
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

/** Connect to the address we already checked, and verify TLS against the hostname. */
export function pinnedRequestOptions(url: URL, pinnedIp: string): https.RequestOptions {
  const family = isIP(pinnedIp) === 6 ? 6 : 4;
  return {
    host: pinnedIp,
    family,
    servername: url.hostname,
    method: 'GET',
    path: `${url.pathname}${url.search}`,
    headers: {
      Host: url.hostname,
      Accept: 'application/json',
      Connection: 'close',
    },
    timeout: FETCH_TIMEOUT_MS,
    rejectUnauthorized: true,
  };
}

export async function readLimitedResponse(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (text.length > maxBytes) throw new Error('metadata document is too large');
    return text;
  }
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    for (;;) {
      if (signal.aborted) throw new Error('metadata fetch aborted');
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('metadata document is too large');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readPinnedDocument(
  url: URL,
  pinnedIp: string,
  signal: AbortSignal
): Promise<{ status: number; location: string | null; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(pinnedRequestOptions(url, pinnedIp), (res) => {
      const chunks: Buffer[] = [];
      let received = 0;
      res.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_DOCUMENT_BYTES) {
          res.destroy();
          req.destroy();
          reject(new Error('metadata document is too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const locationHeader = res.headers.location;
        resolve({
          status: res.statusCode ?? 0,
          location: Array.isArray(locationHeader)
            ? (locationHeader[0] ?? null)
            : (locationHeader ?? null),
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('error', reject);
    });
    const abort = () => req.destroy(new Error('metadata fetch aborted'));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    req.on('timeout', () => req.destroy(new Error('metadata fetch timed out')));
    req.on('error', reject);
    req.end();
  });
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
