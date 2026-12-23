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
import { sanitizeConsentField } from './siwe-consent.js';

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
    /**
     * Tests only. With no fetchImpl the document is read over a socket pinned
     * to the address checked above, so a DNS answer that changes between the
     * check and the connect (rebinding) cannot reach a private host.
     */
    fetchImpl?: typeof fetch;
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
  const rawName = typeof body.client_name === 'string' ? body.client_name : url.hostname;
  const clientName = sanitizeConsentField(rawName).slice(0, 80) || url.hostname;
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

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number) as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && c === 0) return true; // 192.0.0/24
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18/15
    if (a >= 224) return true; // multicast and reserved
    return false;
  }
  const lower = address.toLowerCase();
  // IPv4-mapped (::ffff:a.b.c.d) and its hex form (::ffff:7f00:1).
  const mapped = lower.match(/^(?:0*:)*:?ffff:(.+)$/);
  if (mapped) {
    const tail = mapped[1]!;
    if (isIP(tail) === 4) return isBlockedAddress(tail);
    const hex = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
      const hi = parseInt(hex[1]!, 16);
      const lo = parseInt(hex[2]!, 16);
      return isBlockedAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return true;
  }
  return (
    lower === '::' ||
    lower === '::1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    /^fe[89ab]/.test(lower) || // link-local fe80::/10
    lower.startsWith('ff') || // multicast
    lower.startsWith('64:ff9b:') // NAT64 can reach IPv4 private space
  );
}
