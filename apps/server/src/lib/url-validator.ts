import { URL } from 'url';
import dns from 'dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Private, loopback, link-local, and unique-local ranges.
 * `fc00::/7` covers both `fc00::/8` and `fd00::/8` (IPv6 ULA). A prefix
 * regex of `^fc00` missed `fd00::/8`, which is the range Railway uses for
 * private networking.
 */
const BLOCKED_IPS = new BlockList();
BLOCKED_IPS.addSubnet('0.0.0.0', 8, 'ipv4');
BLOCKED_IPS.addSubnet('10.0.0.0', 8, 'ipv4');
BLOCKED_IPS.addSubnet('127.0.0.0', 8, 'ipv4');
BLOCKED_IPS.addSubnet('169.254.0.0', 16, 'ipv4');
BLOCKED_IPS.addSubnet('172.16.0.0', 12, 'ipv4');
BLOCKED_IPS.addSubnet('192.168.0.0', 16, 'ipv4');
// RFC 6598 shared address space (CGNAT, Tailscale).
BLOCKED_IPS.addSubnet('100.64.0.0', 10, 'ipv4');
BLOCKED_IPS.addAddress('::1', 'ipv6');
// Deprecated IPv6 site-local.
BLOCKED_IPS.addSubnet('fec0::', 10, 'ipv6');
BLOCKED_IPS.addSubnet('fc00::', 7, 'ipv6');
BLOCKED_IPS.addSubnet('fe80::', 10, 'ipv6');
// 6to4 and NAT64 embed IPv4 addresses, so a public-looking IPv6 prefix can
// still reach an internal IPv4 target.
BLOCKED_IPS.addSubnet('2002::', 16, 'ipv6');
BLOCKED_IPS.addSubnet('64:ff9b::', 96, 'ipv6');
// IPv4-mapped forms of the private ranges. A single ::ffff:0:0/96 rule
// also matches every IPv4 address, because Node checks IPv4 inputs against
// IPv6 rules.
BLOCKED_IPS.addSubnet('::ffff:0.0.0.0', 104, 'ipv6');
BLOCKED_IPS.addSubnet('::ffff:10.0.0.0', 104, 'ipv6');
BLOCKED_IPS.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
BLOCKED_IPS.addSubnet('::ffff:169.254.0.0', 112, 'ipv6');
BLOCKED_IPS.addSubnet('::ffff:172.16.0.0', 108, 'ipv6');
BLOCKED_IPS.addSubnet('::ffff:192.168.0.0', 112, 'ipv6');
BLOCKED_IPS.addSubnet('::ffff:100.64.0.0', 106, 'ipv6');

export function isBlockedIp(addr: string): boolean {
  const ip = addr.split('%')[0];
  const family = isIP(ip);
  if (family === 0) return true;
  return BLOCKED_IPS.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

const BLOCKED_HOSTNAMES = ['localhost', 'metadata.google.internal'];

export interface ValidatedUrl {
  /** Parsed URL (hostname, port, path preserved). */
  parsed: URL;
  /** The first IP that passed the private-range check — callers should pin
   *  outgoing connections to this exact address to prevent DNS rebinding
   *  between validation and fetch. */
  pinnedIp: string;
  /** IP family for the pinned address (4 or 6), for undici.Agent.connect.lookup. */
  family: 4 | 6;
}

/**
 * Validates a URL for safe server-side fetching (SSRF prevention).
 * Rejects private IPs, localhost, and metadata endpoints.
 *
 * Returns only the parsed URL so callers that forward the URL to an external
 * API (fal, Gemini, etc.) can stay unchanged. Callers that *themselves* fetch
 * the URL should prefer {@link validateAndPinUrl} + {@link safeFetch} to
 * close the DNS-rebinding TOCTOU window.
 */
export async function validateUploadUrl(url: string): Promise<URL> {
  const { parsed } = await validateAndPinUrl(url);
  return parsed;
}

/**
 * Same checks as {@link validateUploadUrl}, plus returns the resolved IP so
 * the caller can pin the outgoing connection. Prevents DNS-rebinding:
 *   1. validate resolves the hostname → IP_A (public, passes).
 *   2. attacker flips the DNS record → IP_B (169.254.169.254).
 *   3. unpinned `fetch(url)` re-resolves and hits IP_B.
 * By reusing `pinnedIp` from step 1, the connection cannot be redirected.
 */
async function validateAndPinUrl(url: string): Promise<ValidatedUrl> {
  const parsed = new URL(url);

  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw new Error('Only HTTP(S) URLs are allowed');
  }

  if (BLOCKED_HOSTNAMES.includes(parsed.hostname)) {
    throw new Error('URL hostname is not allowed');
  }

  // Resolve DNS (both IPv4 and IPv6) and check for private IPs
  let ipv4Addrs: string[] = [];
  let ipv6Addrs: string[] = [];
  try {
    [ipv4Addrs, ipv6Addrs] = await Promise.all([
      dns.resolve4(parsed.hostname).catch(() => [] as string[]),
      dns.resolve6(parsed.hostname).catch(() => [] as string[]),
    ]);
  } catch (err) {
    throw err instanceof Error ? err : new Error('Could not validate URL for safe fetching');
  }

  const allAddresses = [...ipv4Addrs, ...ipv6Addrs];
  if (allAddresses.length === 0) {
    throw new Error('Could not resolve hostname');
  }

  // Every resolved address must pass — we cannot let the connection pick a
  // bad one at random. Also track the first clean address for pinning.
  for (const addr of allAddresses) {
    if (isBlockedIp(addr)) {
      throw new Error('URL resolves to a private address');
    }
  }

  // Prefer IPv4 for pinning (wider compatibility). If only IPv6 resolved, use that.
  const pinnedIp = ipv4Addrs[0] ?? ipv6Addrs[0]!;
  const family: 4 | 6 = ipv4Addrs.includes(pinnedIp) ? 4 : 6;
  return { parsed, pinnedIp, family };
}

/**
 * Validates + fetches a URL without re-resolving DNS between the check and
 * the connection. Closes the rebinding TOCTOU — see {@link validateAndPinUrl}.
 *
 * Usage mirrors `fetch` but returns the already-buffered response body so
 * the dispatcher can be disposed immediately.
 */
export async function safeFetch(
  url: string,
  init: Omit<RequestInit, 'dispatcher'> = {}
): Promise<Response> {
  const { parsed, pinnedIp, family } = await validateAndPinUrl(url);
  const timeoutMs = 20_000;
  const signal =
    init.signal ??
    (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined);
  // Dynamic import — undici is vendored by Node 20+ but importing unconditionally
  // pulls it into bundles where only validateUploadUrl is used.
  const { Agent } = await import('undici');
  const dispatcher = new Agent({
    connect: {
      // Force the outgoing TCP connection to use the IP we just validated.
      // Node 20+/undici call lookup with `all: true` (autoSelectFamily) and
      // expect an address array; the legacy form expects (address, family).
      // Answering the wrong shape yields "Invalid IP address: undefined".
      lookup: (_hostname, options, cb) => {
        const cbAny = cb as unknown as (...args: unknown[]) => void;
        if (options && (options as { all?: boolean }).all) {
          cbAny(null, [{ address: pinnedIp, family }]);
        } else {
          cbAny(null, pinnedIp, family);
        }
      },
    },
  });
  // `dispatcher` is an undici-specific fetch option recognised by Node 20+.
  // Cast because the DOM RequestInit lib types don't expose it.
  return fetch(parsed.toString(), {
    ...init,
    signal,
    redirect: init.redirect ?? 'error',
    dispatcher,
  } as RequestInit);
}

/** Default cap for buffering a caller-supplied URL. */
export const DEFAULT_FETCH_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Read a response body up to `maxBytes`. Stops as soon as the cap is crossed
 * instead of buffering an unbounded body and checking afterwards.
 */
export async function readResponseCapped(
  response: Response,
  maxBytes = DEFAULT_FETCH_MAX_BYTES
): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`response exceeds ${maxBytes} bytes`);
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`response exceeds ${maxBytes} bytes`);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`response exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
