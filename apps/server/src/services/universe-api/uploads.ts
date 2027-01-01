/**
 * Raw-bytes upload for Universe API submissions. Base64 in a JSON body tops
 * out at 12MB; game models and audio are often bigger. Callers POST the file
 * itself (`/v1/universes/:id/uploads`), get back an https URL, and pass that
 * URL as `url` in a submission.
 *
 * Only callers who may submit to the universe can upload, each file is capped
 * at MAX_UPLOAD_BYTES, and each wallet gets DAILY_UPLOAD_BYTES a day across
 * all universes, so this is not free general-purpose hosting.
 */
import { db } from '../../lib/firebase';
import { assertUploadSafe } from '../../lib/upload-gate';
import { getStorageManager } from '../storage/manager';
import { callerId, type Caller } from './access';
import { UniverseApiError } from './errors';

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const DAILY_UPLOAD_BYTES = 1024 * 1024 * 1024;

/** Extensions a submission can carry, and the content type stored for each. */
export const UPLOAD_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  fbx: 'application/octet-stream',
  obj: 'model/obj',
  usdz: 'model/vnd.usdz+zip',
  vrm: 'model/gltf-binary',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
};

/** Check the filename and pick the stored content type. Exported for tests. */
export function resolveUploadType(filename: string | undefined): {
  filename: string;
  mimeType: string;
} {
  const name = (filename ?? '').trim();
  if (!name) {
    throw new UniverseApiError('BAD_REQUEST', 'Pass the file name as ?filename=ari.glb');
  }
  const hasControlChar = [...name].some((ch) => ch.charCodeAt(0) < 0x20);
  if (name.length > 200 || /[\\/]/.test(name) || hasControlChar) {
    throw new UniverseApiError('BAD_REQUEST', 'filename must be a plain file name');
  }
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const mimeType = UPLOAD_TYPES[ext];
  if (!mimeType || !name.includes('.')) {
    throw new UniverseApiError(
      'UNSUPPORTED_MEDIA_TYPE',
      `Unsupported file type. Allowed: ${Object.keys(UPLOAD_TYPES).join(', ')}`,
      'UNSUPPORTED_FORMAT'
    );
  }
  return { filename: name, mimeType };
}

/**
 * Read a request body into memory, refusing as soon as it passes `max`.
 * Exported for tests.
 */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  declaredLength: number | null,
  max = MAX_UPLOAD_BYTES
): Promise<Buffer> {
  const tooBig = () =>
    new UniverseApiError(
      'PAYLOAD_TOO_LARGE',
      `File exceeds ${Math.round(max / 1024 / 1024)}MB. Host it yourself and submit its https url.`,
      'FILE_TOO_LARGE'
    );
  if (declaredLength !== null && declaredLength > max) throw tooBig();
  if (!body) throw new UniverseApiError('BAD_REQUEST', 'Upload is empty');
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    chunks.push(Buffer.from(value));
  }
  if (total === 0) throw new UniverseApiError('BAD_REQUEST', 'Upload is empty');
  return Buffer.concat(chunks, total);
}

function dayKey(now: Date) {
  return now.toISOString().slice(0, 10);
}

/** Reserve bytes against today's quota. Throws when the quota would be exceeded. */
async function reserveQuota(wallet: string, bytes: number): Promise<() => Promise<void>> {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  const firestore = db;
  const ref = firestore
    .collection('universeApiUploadQuota')
    .doc(`${wallet}__${dayKey(new Date())}`);
  await firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const used = Number(snap.data()?.bytes ?? 0);
    if (used + bytes > DAILY_UPLOAD_BYTES) {
      throw new UniverseApiError(
        'TOO_MANY_REQUESTS',
        `Daily upload allowance used (${Math.round(used / 1024 / 1024)}MB of ${DAILY_UPLOAD_BYTES / 1024 / 1024}MB). Try again tomorrow (UTC) or submit a url.`
      );
    }
    tx.set(
      ref,
      { wallet, day: dayKey(new Date()), bytes: used + bytes, updatedAt: new Date() },
      { merge: true }
    );
  });
  // Give the bytes back if storage fails.
  return async () => {
    await firestore
      .runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const used = Number(snap.data()?.bytes ?? 0);
        tx.set(ref, { bytes: Math.max(0, used - bytes) }, { merge: true });
      })
      .catch(() => undefined);
  };
}

/** Store the bytes. The caller must already be checked as allowed to submit. */
export async function storeUpload(
  user: Caller,
  input: { buffer: Buffer; filename: string; mimeType: string; operatorOwned?: boolean }
): Promise<{ url: string; bytes: number; contentHash: string; mimeType: string }> {
  const wallet = callerId(user);
  // Scan before reserving quota or pinning bytes. Magic-byte detection means
  // image/video payloads cannot skip the gate by using a model/audio extension.
  await assertUploadSafe({
    bytes: input.buffer,
    declaredMime: input.mimeType,
    filename: input.filename,
    uploaderUid: wallet,
    source: 'universe-api-upload',
    operatorOwned: input.operatorOwned,
  });
  const release = await reserveQuota(wallet, input.buffer.length);
  try {
    const manifest = await getStorageManager().upload(
      input.buffer,
      input.filename,
      input.mimeType,
      wallet
    );
    const url = manifest.uploads?.find(
      (item) => typeof item?.url === 'string' && item.url.startsWith('https://')
    )?.url;
    if (!url) {
      throw new UniverseApiError(
        'INTERNAL_SERVER_ERROR',
        'Storage did not return a public https URL'
      );
    }
    return {
      url,
      bytes: input.buffer.length,
      contentHash: manifest.contentHash,
      mimeType: input.mimeType,
    };
  } catch (err) {
    await release();
    if (err instanceof UniverseApiError) throw err;
    console.error('[universe-api] upload failed', err);
    throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Upload failed. Try again.');
  }
}
