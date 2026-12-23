/**
 * SSRF / scheme guard for on-chain node `link` values before they are copied
 * into public canon episode clip URLs.
 *
 * DNS is intentionally skipped: the listener records the URL, it does not
 * fetch it. Blocking private literals, localhost, and non-http(s)/ipfs
 * schemes is enough to keep javascript:/file:/metadata URLs off the rail.
 */
import { isIP } from 'node:net';

const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal']);

function ipv4Octets(host: string): number[] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  if (octets.some((n) => n > 255)) return null;
  return octets;
}

function isPrivateIPv4(host: string): boolean {
  const o = ipv4Octets(host);
  if (!o) return false;
  const a = o[0] ?? -1;
  const b = o[1] ?? -1;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIPv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === '::1') return true;
  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  if (h.startsWith('::ffff:')) return isPrivateIPv4(h.slice('::ffff:'.length));
  return false;
}

export function isAllowedCanonMediaUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (value.startsWith('ipfs://')) {
    const cid = value.slice('ipfs://'.length).split(/[/?#]/)[0] ?? '';
    return cid.length >= 10 && !cid.includes('..');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || BLOCKED_HOSTS.has(host) || host.endsWith('.localhost')) return false;
  if (isPrivateIPv4(host) || (isIP(host) === 6 && isPrivateIPv6(host))) return false;
  return true;
}
