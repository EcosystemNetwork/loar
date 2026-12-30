/**
 * CSAM gate for user uploads. Every user-upload path calls
 * `assertUploadSafe` on the raw bytes BEFORE storing them, so no URL or
 * manifest is ever returned for content that has not passed the scan, and
 * blocked content never reaches a storage backend (nothing to unpin).
 *
 * Fails closed: a scanner error rejects the upload, and in production an
 * unconfigured scanner rejects image/video uploads unless
 * CSAM_SCAN_REQUIRED=false is set explicitly.
 */

import { createHash } from 'node:crypto';
import { db, firebaseAvailable } from './firebase';
import { csamScannerConfigured, scanForCsamStrict } from '../services/fingerprint/csam-providers';

export class UploadBlockedError extends Error {
  constructor(
    message: string,
    readonly code: 'CSAM_BLOCKED' | 'SCAN_UNAVAILABLE'
  ) {
    super(message);
    this.name = 'UploadBlockedError';
  }
}

/**
 * Media kind from magic bytes. The caller-supplied MIME type is only a
 * fallback, and only to widen scanning (never to skip it).
 */
const IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
  'bmp',
  'tif',
  'tiff',
  'svg',
  'psd',
  'psb',
  'exr',
  'hdr',
  'tga',
  'dds',
  'avif',
  'heic',
  'heif',
  'xcf',
]);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v']);

function extensionOf(filename?: string): string {
  if (!filename) return '';
  const base = filename.split(/[/\\]/).pop() ?? filename;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Walk EBML enough to see TrackType. 1 = video, 2 = audio. */
function ebmlMediaKind(bytes: Buffer): 'video' | null {
  const trackTypes = new Set<number>();
  const walk = (from: number, to: number, depth: number) => {
    let offset = from;
    while (offset < to && depth < 8) {
      const id = readEbmlId(bytes, offset);
      if (!id) return;
      offset += id.length;
      const size = readEbmlSize(bytes, offset);
      if (!size) return;
      offset += size.length;
      const end = size.unknown ? to : Math.min(to, offset + size.value);
      if (id.value === 0x83 && size.value >= 1 && offset < end) {
        trackTypes.add(bytes[offset]!);
      } else if (EBML_MASTERS.has(id.value)) {
        walk(offset, end, depth + 1);
      }
      if (end <= offset) return;
      offset = end;
    }
  };
  walk(0, bytes.length, 0);
  if (trackTypes.has(1) || trackTypes.size === 0) return 'video';
  return null;
}

const EBML_MASTERS = new Set([
  0x1a45dfa3, // EBML
  0x18538067, // Segment
  0x1654ae6b, // Tracks
  0xae, // TrackEntry
]);

function readEbmlId(bytes: Buffer, offset: number): { value: number; length: number } | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset]!;
  let length = 1;
  if (first & 0x80) length = 1;
  else if (first & 0x40) length = 2;
  else if (first & 0x20) length = 3;
  else if (first & 0x10) length = 4;
  else return null;
  if (offset + length > bytes.length) return null;
  let value = 0;
  for (let i = 0; i < length; i++) value = (value << 8) | bytes[offset + i]!;
  return { value, length };
}

function readEbmlSize(
  bytes: Buffer,
  offset: number
): { value: number; length: number; unknown: boolean } | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset]!;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && !(first & mask)) {
    length += 1;
    mask >>= 1;
  }
  if (length > 8 || offset + length > bytes.length) return null;
  let value = first & (mask - 1);
  for (let i = 1; i < length; i++) value = (value << 8) | bytes[offset + i]!;
  const unknown = value === 2 ** (7 * length) - 1;
  return { value, length, unknown };
}

function looksLikeSvg(bytes: Buffer): boolean {
  const head = bytes.subarray(0, Math.min(bytes.length, 512)).toString('utf8').trimStart();
  if (head.startsWith('<svg') || head.startsWith('<SVG')) return true;
  return /^<\?xml[\s\S]{0,200}<svg[\s>]/i.test(head);
}

export function detectMediaKind(
  bytes: Buffer,
  declaredMime?: string,
  filename?: string
): 'image' | 'video' | null {
  const b = bytes;
  const ascii = (from: number, to: number) => b.toString('ascii', from, to);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image';
  if (b.length >= 4 && b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image';
  if (b.length >= 4 && ascii(0, 4) === 'GIF8') return 'image';
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image';
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return 'image'; // BMP
  if (
    b.length >= 4 &&
    ((ascii(0, 2) === 'II' && b[2] === 0x2a && b[3] === 0x00) ||
      (ascii(0, 2) === 'MM' && b[2] === 0x00 && b[3] === 0x2a))
  ) {
    return 'image'; // TIFF
  }
  if (b.length >= 4 && ascii(0, 4) === '8BPS') return 'image'; // PSD
  if (b.length >= 4 && b[0] === 0x76 && b[1] === 0x2f && b[2] === 0x31 && b[3] === 0x01)
    return 'image'; // EXR
  if (looksLikeSvg(b)) return 'image';
  if (b.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (/^(avif|avis|heic|heix|heim|heis|mif1|msf1)$/.test(brand)) return 'image';
    return 'video';
  }
  // EBML (WebM / Matroska): a video track is always scanned, even if the
  // caller labelled the file as audio. Audio-only containers stay audio so
  // microphone recordings keep working. Unreadable EBML fails closed as video.
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    return ebmlMediaKind(b);
  }
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 11) === 'AVI') return 'video';

  // Declared type and filename may widen scanning, never skip it.
  if (declaredMime?.startsWith('image/')) return 'image';
  if (declaredMime?.startsWith('video/')) return 'video';
  const ext = extensionOf(filename);
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  return null;
}

function scanRequired(): boolean {
  if (process.env.CSAM_SCAN_REQUIRED === 'false') return false;
  if (process.env.CSAM_SCAN_REQUIRED === 'true') return true;
  return process.env.NODE_ENV === 'production';
}

/**
 * False when assertUploadSafe would refuse every image because no scanner is
 * set up. Lets a caller skip work whose result could not be stored.
 */
export const imageUploadsPossible = (): boolean => !scanRequired() || csamScannerConfigured();

export async function assertUploadSafe(args: {
  bytes: Buffer;
  declaredMime?: string;
  filename?: string;
  uploaderUid: string;
  source: string;
  /**
   * The site operator's own render or upload. Allowed through only while no scanner is
   * configured; once there is one, this is scanned like everything else.
   */
  operatorOwned?: boolean;
}): Promise<void> {
  const kind = detectMediaKind(args.bytes, args.declaredMime, args.filename);
  if (!kind) return; // not image/video: outside CSAM scanning

  const mimeType = args.declaredMime ?? (kind === 'image' ? 'image/*' : 'video/*');
  let outcome;
  try {
    outcome = await scanForCsamStrict({ url: '', bytes: args.bytes, mimeType, kind });
  } catch (err) {
    console.error(`[csam] scan failed for ${args.source} upload by ${args.uploaderUid}:`, err);
    throw new UploadBlockedError(
      'Upload could not be safety-scanned; try again later',
      'SCAN_UNAVAILABLE'
    );
  }

  if (!outcome || !outcome.configured) {
    if (args.operatorOwned) {
      console.warn(`[csam] no scanner configured; storing operator-owned ${args.source} unscanned`);
      return;
    }
    if (scanRequired()) {
      console.error(`[csam] no scanner configured; rejecting ${args.source} ${kind} upload`);
      throw new UploadBlockedError(
        'Image and video uploads are unavailable: safety scanning is not configured',
        'SCAN_UNAVAILABLE'
      );
    }
    console.warn(`[csam] no scanner configured; allowing ${args.source} upload (non-production)`);
    return;
  }

  if (outcome.match) {
    const contentHash = createHash('sha256').update(args.bytes).digest('hex');
    console.error(
      `[csam] BLOCKED ${args.source} upload by ${args.uploaderUid}: ${contentHash} (${outcome.vendor})`
    );
    if (firebaseAvailable && db) {
      await db
        .collection('csamHolds')
        .doc(contentHash)
        .set({
          contentHash,
          uploaderUid: args.uploaderUid.toLowerCase(),
          source: args.source,
          vendor: outcome.vendor,
          vendorReferenceId: outcome.vendorReferenceId ?? null,
          stored: false,
          createdAt: new Date().toISOString(),
        });
    }
    throw new UploadBlockedError('Upload rejected by content safety scan', 'CSAM_BLOCKED');
  }
}
