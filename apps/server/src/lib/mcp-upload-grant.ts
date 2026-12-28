/**
 * Short-lived grants for the MCP upload URL.
 *
 * The agent receives a PUT URL. The server accepts the bytes directly, so
 * nothing is fetched from a caller-supplied URL (no SSRF hop). Content type
 * and size are bound into the signed grant and checked again on upload.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MCP_UPLOAD_TTL_SEC = 10 * 60;

/** Per-type byte caps. Anything not listed is rejected. */
export const MCP_UPLOAD_LIMITS: Record<string, number> = {
  'image/jpeg': 20 * 1024 * 1024,
  'image/png': 20 * 1024 * 1024,
  'image/webp': 20 * 1024 * 1024,
  'image/gif': 15 * 1024 * 1024,
  'video/mp4': 100 * 1024 * 1024,
  'video/webm': 100 * 1024 * 1024,
  'audio/mpeg': 25 * 1024 * 1024,
  'audio/wav': 25 * 1024 * 1024,
  'audio/webm': 25 * 1024 * 1024,
};

export interface UploadGrant {
  v: 1;
  /** Single-use id. A second PUT with the same grant is rejected. */
  jti: string;
  uid: string;
  filename: string;
  contentType: string;
  maxBytes: number;
  exp: number;
  /** Set by the server when a site admin asked for the grant for their own file. */
  operatorOwned?: boolean;
}

export function assertUploadRequest(input: {
  contentType: string;
  sizeBytes: number;
  filename?: string;
}): { contentType: string; maxBytes: number; filename: string } {
  const contentType = input.contentType.toLowerCase().split(';')[0]?.trim() ?? '';
  const cap = MCP_UPLOAD_LIMITS[contentType];
  if (!cap) {
    throw new Error(`content type ${contentType || '(empty)'} is not allowed`);
  }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > cap) {
    throw new Error(`size must be between 1 and ${cap} bytes for ${contentType}`);
  }
  const filename = sanitizeFilename(input.filename, contentType);
  return { contentType, maxBytes: input.sizeBytes, filename };
}

function sanitizeFilename(filename: string | undefined, contentType: string): string {
  const ext = contentType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'bin';
  const base = (filename ?? `upload.${ext}`).split(/[/\\]/).pop() ?? `upload.${ext}`;
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 120);
  return cleaned || `upload.${ext}`;
}

function secret(): string {
  const value = process.env.MCP_UPLOAD_GRANT_SECRET ?? '';
  if (value.length < 32) {
    throw new Error('MCP_UPLOAD_GRANT_SECRET must be at least 32 characters');
  }
  return value;
}

export function signUploadGrant(grant: UploadGrant, now = Date.now()): string {
  if (grant.exp <= now) throw new Error('grant expiry must be in the future');
  const body = Buffer.from(JSON.stringify(grant), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyUploadGrant(token: string, now = Date.now()): UploadGrant | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let expected: string;
  try {
    expected = createHmac('sha256', secret()).update(body).digest('base64url');
  } catch {
    return null;
  }
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as UploadGrant;
    if (parsed.v !== 1) return null;
    if (typeof parsed.jti !== 'string' || !/^[a-f0-9]{32}$/.test(parsed.jti)) return null;
    if (typeof parsed.uid !== 'string' || !parsed.uid) return null;
    if (typeof parsed.exp !== 'number' || parsed.exp <= now) return null;
    if (!MCP_UPLOAD_LIMITS[parsed.contentType]) return null;
    if (parsed.maxBytes < 1 || parsed.maxBytes > MCP_UPLOAD_LIMITS[parsed.contentType]) return null;
    return parsed;
  } catch {
    return null;
  }
}

const spentGrants = new Map<string, number>();

function pruneSpentGrants(now: number) {
  for (const [jti, exp] of spentGrants) {
    if (exp <= now) spentGrants.delete(jti);
  }
}

/**
 * Verify the grant and mark it used. A second claim returns null.
 * Call {@link releaseUploadGrant} if validation fails before the file is stored.
 */
export function claimUploadGrant(token: string, now = Date.now()): UploadGrant | null {
  const grant = verifyUploadGrant(token, now);
  if (!grant) return null;
  pruneSpentGrants(now);
  if (spentGrants.has(grant.jti)) return null;
  spentGrants.set(grant.jti, grant.exp);
  return grant;
}

export function releaseUploadGrant(jti: string) {
  spentGrants.delete(jti);
}

/** Magic-byte check so a declared image type cannot carry HTML or another payload. */
export function magicMatchesContentType(buf: Buffer, contentType: string): boolean {
  if (buf.length < 12) return false;
  const b = buf;
  switch (contentType) {
    case 'image/jpeg':
      return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/png':
      return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    case 'image/gif':
      return b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38;
    case 'image/webp':
      return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
    case 'video/webm':
    case 'audio/webm':
      return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    case 'video/mp4':
      return b.toString('ascii', 4, 8) === 'ftyp';
    case 'audio/mpeg':
      return (
        (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) ||
        (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)
      );
    case 'audio/wav':
      return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE';
    default:
      return false;
  }
}
