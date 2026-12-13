import type { WebhookEvent } from './types.gen';

/** A delivery's JSON body. `data` depends on `type`; see the API guide. */
export interface WebhookDelivery<T = unknown> {
  /** `universe.<type>`, e.g. universe.submission.reviewed */
  event: string;
  id: string;
  type: WebhookEvent | 'ping';
  universeId: string;
  test: boolean;
  deliveredAt: string;
  data: T;
}

type HeaderSource = Headers | Record<string, string | string[] | undefined>;

function header(headers: HeaderSource, name: string): string | undefined {
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined;
  }
  const record = headers as Record<string, string | string[] | undefined>;
  const value =
    record[name] ??
    record[name.toLowerCase()] ??
    Object.entries(record).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  return Array.isArray(value) ? value[0] : value;
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Check a webhook delivery's signature and age. Pass the raw request body
 * exactly as received (not re-serialized JSON), the request headers, and the
 * `whsec_…` secret from webhook creation. Works in Node 18+, Deno, Bun, and
 * edge runtimes (Web Crypto).
 */
export async function verifyWebhook(
  rawBody: string,
  headers: HeaderSource,
  secret: string,
  opts: { toleranceSec?: number; now?: number } = {}
): Promise<boolean> {
  const ts = header(headers, 'X-Loar-Timestamp');
  const sig = header(headers, 'X-Loar-Signature');
  if (!ts || !sig || !/^\d+$/.test(ts)) return false;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(ts)) > (opts.toleranceSec ?? 300)) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${rawBody}`));
  return equal(sig, `sha256=${toHex(mac)}`);
}

/** Verify, then parse. Throws if the signature or timestamp is bad. */
export async function parseWebhook<T = unknown>(
  rawBody: string,
  headers: HeaderSource,
  secret: string,
  opts?: { toleranceSec?: number; now?: number }
): Promise<WebhookDelivery<T>> {
  if (!(await verifyWebhook(rawBody, headers, secret, opts))) {
    throw new Error('Invalid LOAR webhook signature');
  }
  return JSON.parse(rawBody) as WebhookDelivery<T>;
}
