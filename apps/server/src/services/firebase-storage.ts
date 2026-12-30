/**
 * Firebase Cloud Storage service — singleton wrapper around Google Cloud Storage bucket.
 * Handles file upload, download, and public URL generation for media assets.
 */
import { createHash, createHmac } from 'crypto';
import { getStorage } from 'firebase-admin/storage';
import { detectMediaKind } from '../lib/upload-gate';
// @ts-expect-error firebase-admin/storage re-exports this type
import type { Bucket } from '@google-cloud/storage';

const BUCKET_NAME = process.env.FIREBASE_STORAGE_BUCKET || '';

/** type/subtype, no parameters. `image/svg+xml` is allowed; header injection is not. */
const CONTENT_TYPE_TOKEN = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

/**
 * Declared types we will persist on the object. `text/html` and other active
 * types are refused so a caller cannot make Firebase Storage serve a page.
 * `application/octet-stream` is treated as "not declared" so a real filename
 * extension can still win.
 */
const PERSISTABLE_CONTENT_TYPE =
  /^(image|video|audio|model|font)\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$|^(application\/(pdf|json|postscript|xml|zip|gzip|ogg|wasm))$|^text\/plain$/;

const EXTENSION_CONTENT_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  m4v: 'video/mp4',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  tiff: 'image/tiff',
  tif: 'image/tiff',
  bmp: 'image/bmp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  exr: 'image/x-exr',
  hdr: 'image/vnd.radiance',
  tga: 'image/x-tga',
  dds: 'image/vnd.ms-dds',
  psd: 'image/vnd.adobe.photoshop',
  psb: 'image/vnd.adobe.photoshop',
  xcf: 'image/x-xcf',
  ai: 'application/postscript',
  eps: 'application/postscript',
  gltf: 'model/gltf+json',
  glb: 'model/gltf-binary',
  obj: 'model/obj',
  stl: 'model/stl',
  dae: 'model/vnd.collada+xml',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  aiff: 'audio/aiff',
  pdf: 'application/pdf',
  json: 'application/json',
  txt: 'text/plain',
};

/** Content type implied by a filename extension. Unknown names are octet-stream. */
export function contentTypeForFilename(filename: string): string {
  const dot = filename.lastIndexOf('.');
  const ext = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : '';
  return EXTENSION_CONTENT_TYPES[ext] || 'application/octet-stream';
}

/**
 * Type stored on the object. An explicit `image/jpeg` (what pipeline.uploadAsset
 * sends) wins over a filename whose extension was stripped. A generic
 * octet-stream declaration does not hide a known extension.
 */
export function resolveStoredContentType(
  filename: string,
  declared?: string | null,
  bytes?: Buffer
): string {
  const inferred = contentTypeForFilename(filename);
  let resolved = inferred;
  if (declared) {
    const type = declared.split(';')[0]?.trim().toLowerCase() ?? '';
    if (
      CONTENT_TYPE_TOKEN.test(type) &&
      type !== 'application/octet-stream' &&
      PERSISTABLE_CONTENT_TYPE.test(type)
    ) {
      resolved = type;
    }
  }
  if (!bytes) return resolved;
  // Never serve as image/video unless the bytes (or a widening label the gate
  // already scanned) classify as that kind. Filename alone cannot upgrade.
  const kind = detectMediaKind(bytes, declared ?? undefined, filename);
  if (resolved.startsWith('image/') && kind !== 'image') return 'application/octet-stream';
  if (resolved.startsWith('video/') && kind !== 'video') return 'application/octet-stream';
  return resolved;
}

/**
 * Sanitize a client-supplied filename so it cannot escape the `videos/` prefix
 * in the GCS key. Strips directory separators, leading dots (prevents `..`
 * segments after any CDN path normalization), and non-safe characters while
 * preserving the extension for MIME detection.
 */
function sanitizeGcsFilename(filename: string): string {
  const basename = filename.split(/[\\/]/).pop() || '';
  const cleaned = basename
    .replace(/\0/g, '')
    .replace(/^\.+/, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 255);
  return cleaned || `file-${Date.now()}`;
}

class StorageService {
  private static instance: StorageService | null = null;
  private _bucket: Bucket | null = null;

  private get bucket(): Bucket {
    if (!this._bucket) {
      if (!BUCKET_NAME) {
        throw new Error('FIREBASE_STORAGE_BUCKET not set — file storage unavailable');
      }
      this._bucket = getStorage().bucket(BUCKET_NAME);
    }
    return this._bucket;
  }

  static getInstance(): StorageService {
    if (!this.instance) {
      this.instance = new StorageService();
    }
    return this.instance;
  }

  async upload(buffer: Buffer, filename: string, contentType?: string): Promise<string> {
    const safeFilename = sanitizeGcsFilename(filename);
    const contentHash = createHash('sha256').update(buffer).digest('hex');
    const extension = safeFilename.includes('.') ? `.${safeFilename.split('.').pop()}` : '';
    const key = `objects/${contentHash.slice(0, 2)}/${contentHash}${extension}`;
    const file = this.bucket.file(key);
    // Set on both the save option and object metadata. The GCS client copies
    // `metadata` onto the object as-is, so a contentType that lives only on
    // the option can be dropped when custom metadata is also supplied.
    const storedType = resolveStoredContentType(safeFilename, contentType, buffer);

    try {
      await file.save(buffer, {
        contentType: storedType,
        resumable: false,
        preconditionOpts: { ifGenerationMatch: 0 },
        metadata: {
          contentType: storedType,
          cacheControl: 'private, max-age=0, no-store',
          metadata: { firebaseStorageDownloadTokens: this.downloadToken(key) },
        },
      });
    } catch (error) {
      const code = (error as { code?: number }).code;
      if (code !== 412) throw error;
    }

    return key;
  }

  /**
   * @param uploaderUid the authenticated caller — recorded on any CSAM hold so
   *   a blocked upload is attributed to the real account, not a placeholder.
   */
  async uploadFromUrl(
    url: string,
    filename: string | undefined,
    uploaderUid: string
  ): Promise<string> {
    const { safeFetch } = await import('../lib/url-validator');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    // safeFetch pins the resolved IP so DNS rebinding between validation
    // and connection cannot redirect us to link-local / metadata endpoints.
    const response = await safeFetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LOARUploader/1.0)' },
      signal: controller.signal,
      redirect: 'error',
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const { readResponseCapped } = await import('../lib/url-validator');
    const buffer = await readResponseCapped(response, 100 * 1024 * 1024);
    const urlFilename =
      filename || url.split('/').pop()?.split('?')[0] || `video-${Date.now()}.mp4`;
    const declaredMime = response.headers.get('content-type') ?? undefined;
    const { assertUploadSafe } = await import('../lib/upload-gate');
    await assertUploadSafe({
      bytes: buffer,
      declaredMime,
      uploaderUid,
      source: 'firebase.uploadFromUrl',
    });

    return await this.upload(buffer, urlFilename, declaredMime);
  }

  async download(key: string): Promise<Uint8Array> {
    if (!key || key.length < 1) {
      throw new Error(`Invalid key: ${key}`);
    }

    const file = this.bucket.file(key);
    const [data] = await file.download();

    if (data.length === 0) {
      throw new Error(`Empty file for key: ${key}`);
    }

    if (data.length > 200 * 1024 * 1024) {
      throw new Error(`File too large: ${Math.round(data.length / 1024 / 1024)}MB`);
    }

    return new Uint8Array(data);
  }

  getPublicUrl(key: string): string {
    const encodedKey = encodeURIComponent(key);
    return `https://firebasestorage.googleapis.com/v0/b/${BUCKET_NAME}/o/${encodedKey}?alt=media&token=${this.downloadToken(key)}`;
  }

  async delete(key: string): Promise<void> {
    await this.bucket.file(key).delete({ ignoreNotFound: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      const [exists] = await this.bucket.file(key).exists();
      return exists;
    } catch {
      return false;
    }
  }

  private downloadToken(key: string): string {
    const secret = process.env.FIREBASE_STORAGE_TOKEN_SECRET || process.env.SIWE_JWT_SECRET;
    if (!secret || secret.length < 32) {
      throw new Error('FIREBASE_STORAGE_TOKEN_SECRET must contain at least 32 characters');
    }
    return createHmac('sha256', secret).update(`${BUCKET_NAME}:${key}`).digest('hex');
  }
}

export const firebaseStorageService = StorageService.getInstance();
