/**
 * User-supplied image and video bytes are scanned (or rejected) on every store
 * path. Caller MIME type and filename cannot skip the gate, and storage does
 * not serve a file as image/video unless the gate classified it as one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const scan = vi.hoisted(() => vi.fn());
const managerUpload = vi.hoisted(() => vi.fn());

vi.mock('../services/fingerprint/csam-providers', () => ({
  scanForCsamStrict: scan,
  csamScannerConfigured: () => true,
}));
vi.mock('../services/storage', () => ({
  getStorageManager: () => ({ upload: managerUpload, uploadFromUrl: vi.fn() }),
}));
vi.unmock('../services/firebase-storage');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 1, 2, 3]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(16)]);
/** Minimal EBML with one audio TrackType and no video track. */
const AUDIO_WEBM = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x81, 0x00, 0x18, 0x53, 0x80, 0x67, 0x81, 0x08, 0x16, 0x54, 0xae, 0x6b,
  0x81, 0x04, 0xae, 0x81, 0x02, 0x83, 0x81, 0x02,
]);
const TIFF = Buffer.concat([Buffer.from('II*\0'), Buffer.alloc(16)]);
const PSD = Buffer.concat([Buffer.from('8BPS'), Buffer.alloc(16)]);
const EXR = Buffer.concat([Buffer.from([0x76, 0x2f, 0x31, 0x01]), Buffer.alloc(16)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const GLB = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(16)]);
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(16)]);
const MANIFEST = { contentHash: 'h', uploads: [{ url: 'https://cdn.example/x' }] };

const match = { configured: true, match: true, vendor: 'test', vendorReferenceId: 'r' };
const clean = { ...match, match: false };

beforeEach(() => {
  scan.mockReset().mockResolvedValue(clean);
  managerUpload.mockReset().mockResolvedValue(MANIFEST);
});

describe('detectMediaKind', () => {
  it('treats WebM/Matroska as video even when the caller labels it audio', async () => {
    const { detectMediaKind } = await import('../lib/upload-gate');
    expect(detectMediaKind(WEBM, 'audio/webm')).toBe('video');
    expect(detectMediaKind(WEBM, 'video/webm')).toBe('video');
  });

  it('leaves audio-only WebM outside image/video scanning', async () => {
    const { detectMediaKind } = await import('../lib/upload-gate');
    expect(detectMediaKind(AUDIO_WEBM, 'audio/webm')).toBeNull();
  });

  it('classifies TIFF, PSD, EXR and SVG as images from the bytes', async () => {
    const { detectMediaKind } = await import('../lib/upload-gate');
    expect(detectMediaKind(TIFF, 'application/octet-stream')).toBe('image');
    expect(detectMediaKind(PSD, 'text/plain')).toBe('image');
    expect(detectMediaKind(EXR, 'application/octet-stream')).toBe('image');
    expect(detectMediaKind(SVG, 'application/octet-stream')).toBe('image');
  });

  it('does not classify GLB or MP3 as image or video', async () => {
    const { detectMediaKind } = await import('../lib/upload-gate');
    expect(detectMediaKind(GLB, 'model/gltf-binary')).toBeNull();
    expect(detectMediaKind(MP3, 'audio/mpeg')).toBeNull();
  });
});

describe('assertUploadSafe scans unrecognized image labels', () => {
  it('scans a TIFF declared as octet-stream', async () => {
    const { assertUploadSafe } = await import('../lib/upload-gate');
    scan.mockResolvedValue(match);
    await expect(
      assertUploadSafe({
        bytes: TIFF,
        declaredMime: 'application/octet-stream',
        filename: 'scan.tiff',
        uploaderUid: 'u',
        source: 't',
      })
    ).rejects.toMatchObject({ code: 'CSAM_BLOCKED' });
    expect(scan).toHaveBeenCalledTimes(1);
  });
});

describe('pipeline uploadAsset scans before storing', () => {
  it('refuses a PNG when the scanner matches and stores nothing', async () => {
    scan.mockResolvedValue(match);
    const { uploadPipelineBytes } = await import('../services/pipeline/studio');
    await expect(
      uploadPipelineBytes('user-1', {
        dataBase64: PNG.toString('base64'),
        filename: 'still.png',
        mimeType: 'image/png',
      })
    ).rejects.toThrow(/safety scan|rejected/i);
    expect(scan).toHaveBeenCalled();
    expect(managerUpload).not.toHaveBeenCalled();
  });
});

describe('storage.uploadDirect scans WebM labelled as audio', () => {
  it('scans and refuses a blocked WebM sent as audio/webm', async () => {
    scan.mockResolvedValue(match);
    const { router } = await import('../lib/trpc');
    const { storageRouter } = await import('../routers/storage/storage.routes');
    const caller = router({ storage: storageRouter }).createCaller({
      user: { uid: '0xabc', address: '0xabc', email: 'x@example.com' },
      clientIp: '127.0.0.1',
    } as never);
    await expect(
      caller.storage.uploadDirect({
        data: WEBM.toString('base64'),
        filename: 'clip.webm',
        mimeType: 'audio/webm',
      })
    ).rejects.toThrow(/content safety scan/);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(managerUpload).not.toHaveBeenCalled();
  });
});

describe('stored content type follows gate classification', () => {
  it('does not serve a non-media file as an image or video', async () => {
    const { resolveStoredContentType } = await import('../services/firebase-storage');
    expect(
      resolveStoredContentType('notes.txt', 'text/plain', Buffer.from('hello, this is plain text'))
    ).toBe('text/plain');
    expect(resolveStoredContentType('icon.svg', 'application/octet-stream', SVG)).toBe(
      'image/svg+xml'
    );
    expect(resolveStoredContentType('clip.webm', 'audio/webm', WEBM)).toBe('audio/webm');
  });
});
