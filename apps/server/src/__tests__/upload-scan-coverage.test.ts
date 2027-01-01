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
const el = (id: string, ...data: Buffer[]) => {
  const body = Buffer.concat(data);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(0x10000000 + body.length);
  return Buffer.concat([Buffer.from(id, 'hex'), size, body]);
};
/** Left open, as a browser writes them while recording. */
const openEl = (id: string, ...data: Buffer[]) =>
  Buffer.concat([Buffer.from(id, 'hex'), Buffer.from('01ffffffffffffff', 'hex'), ...data]);
const track = (type: number, codec: string, ...extra: Buffer[]) =>
  el('ae', el('83', Buffer.from([type])), el('86', Buffer.from(codec)), ...extra);
const EBML = el('1a45dfa3', el('4282', Buffer.from('webm')));
const AUDIO_TRACK = track(2, 'A_OPUS');
const CLUSTER = openEl('1f43b675', el('e7', Buffer.from([0])), el('a3', Buffer.alloc(8, 1)));
const recording = (...segment: Buffer[]) => Buffer.concat([EBML, openEl('18538067', ...segment)]);
const MIC = recording(el('1654ae6b', AUDIO_TRACK), CLUSTER, CLUSTER);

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

  it('does not treat a microphone recording as video', async () => {
    const { detectMediaKind } = await import('../lib/upload-gate');
    expect(detectMediaKind(MIC, 'audio/webm;codecs=opus', 'mic.webm')).toBeNull();
    expect(detectMediaKind(MIC)).toBeNull();
    // A label can still widen scanning.
    expect(detectMediaKind(MIC, 'video/webm')).toBe('video');
    expect(detectMediaKind(MIC, 'image/png')).toBe('image');
  });

  it.each([
    ['a video track', recording(el('1654ae6b', track(1, 'V_VP8')), CLUSTER)],
    ['a video track beside audio', recording(el('1654ae6b', AUDIO_TRACK, track(1, 'V_VP8')))],
    [
      'video in a second track list',
      recording(el('1654ae6b', AUDIO_TRACK), el('1654ae6b', track(1, 'V_VP8'))),
    ],
    [
      'video after the clusters',
      recording(el('1654ae6b', AUDIO_TRACK), CLUSTER, el('1654ae6b', track(1, 'V_VP8'))),
    ],
    ['a video codec marked as audio', recording(el('1654ae6b', track(2, 'V_VP8')))],
    [
      'video settings on an audio track',
      recording(el('1654ae6b', track(2, 'A_OPUS', el('e0', Buffer.alloc(2))))),
    ],
    [
      'two types on one track',
      recording(el('1654ae6b', track(2, 'A_OPUS', el('83', Buffer.from([1]))))),
    ],
    ['an attached picture', recording(el('1654ae6b', AUDIO_TRACK), el('1941a469', PNG))],
    ['a second file joined on', Buffer.concat([MIC, MIC])],
    [
      'data after a sized segment',
      Buffer.concat([EBML, el('18538067', el('1654ae6b', AUDIO_TRACK)), PNG]),
    ],
    ['no track list', recording(CLUSTER)],
    ['a cut-off end', MIC.subarray(0, MIC.length - 3)],
  ])('still scans a WebM labelled audio with %s', async (_name, bytes) => {
    const { detectMediaKind } = await import('../lib/upload-gate');
    expect(detectMediaKind(bytes, 'audio/webm')).toBe('video');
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
