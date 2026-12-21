import type { StorageProvider, UploadResult } from './types';
import { computeSha256, fetchToBuffer } from './types';
import { firebaseStorageService } from '../firebase-storage';

/**
 * Adapter wrapping the Firebase Storage service as a StorageProvider.
 * Acts as the reliable centralized fallback (priority 4).
 */
export class FirebaseAdapter implements StorageProvider {
  readonly name = 'firebase';
  readonly priority = 4;

  isAvailable(): boolean {
    return !!process.env.FIREBASE_STORAGE_BUCKET;
  }

  async upload(buffer: Buffer, filename: string, mimeType?: string): Promise<UploadResult> {
    // firebaseStorageService sanitizes the name (path traversal, leading dots)
    // and keeps the extension. Replacing every dot here used to turn
    // `sheet.jpg` into `sheet_jpg`, so the object was stored as
    // application/octet-stream and Open Graph consumers rejected it.
    // The declared mimeType is written onto the object as contentType.
    const contentHash = computeSha256(buffer);
    const key = await firebaseStorageService.upload(buffer, filename, mimeType);

    return {
      provider: this.name,
      contentId: key,
      contentHash,
      url: firebaseStorageService.getPublicUrl(key),
      size: buffer.length,
    };
  }

  async uploadFromUrl(url: string, filename?: string): Promise<UploadResult> {
    const { buffer, contentType } = await fetchToBuffer(url);
    const resolvedFilename =
      filename || url.split('/').pop()?.split('?')[0] || `file-${Date.now()}.mp4`;
    return this.upload(buffer, resolvedFilename, contentType);
  }

  async download(key: string): Promise<Uint8Array> {
    return firebaseStorageService.download(key);
  }

  async delete(key: string): Promise<void> {
    await firebaseStorageService.delete(key);
  }

  getPublicUrl(key: string): string {
    return firebaseStorageService.getPublicUrl(key);
  }
}
