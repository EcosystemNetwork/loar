/**
 * Every user-upload path must run the CSAM scan on the bytes before storing
 * them, refuse blocked content without returning a URL, and fail closed when
 * the scanner errors or (in production) is not configured.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const scan = vi.hoisted(() => vi.fn());
const managerUpload = vi.hoisted(() => vi.fn());
const managerUploadFromUrl = vi.hoisted(() => vi.fn());

vi.mock('../services/fingerprint/csam-providers', () => ({ scanForCsamStrict: scan }));
vi.mock('../services/storage', () => ({
  getStorageManager: () => ({ upload: managerUpload, uploadFromUrl: managerUploadFromUrl }),
}));

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 1, 2, 3]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(8)]);
const TEXT = Buffer.from('hello, this is plain text');
const MANIFEST = { contentHash: 'h', uploads: [{ url: 'https://cdn.example/x' }] };

const env = { ...process.env };
beforeEach(() => {
  scan.mockReset();
  managerUpload.mockReset().mockResolvedValue(MANIFEST);
  managerUploadFromUrl.mockReset();
});
afterEach(() => {
  process.env = { ...env };
});

const match = {
  configured: true,
  match: true,
  vendor: 'photodna',
  vendorReferenceId: 'r',
  confidence: null,
};
const clean = { ...match, match: false };

describe('assertUploadSafe', () => {
  it('blocks a match, scanning the bytes (not a hosted URL)', async () => {
    const { assertUploadSafe } = await import('../lib/upload-gate');
    scan.mockResolvedValue(match);
    await expect(
      assertUploadSafe({ bytes: PNG, declaredMime: 'image/png', uploaderUid: 'u', source: 't' })
    ).rejects.toMatchObject({ code: 'CSAM_BLOCKED' });
    expect(scan.mock.calls[0][0]).toMatchObject({ bytes: PNG, kind: 'image' });
  });

  it("lets the operator's own render through only while no scanner is configured", async () => {
    const { assertUploadSafe } = await import('../lib/upload-gate');
    const args = { bytes: MP4, uploaderUid: 'admin', source: 't', operatorOwned: true };
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      scan.mockResolvedValue(null);
      await expect(assertUploadSafe(args)).resolves.toBe(undefined);
      await expect(assertUploadSafe({ ...args, operatorOwned: false })).rejects.toMatchObject({
        code: 'SCAN_UNAVAILABLE',
      });
      scan.mockResolvedValue({ configured: true, match: true, vendor: 'test' });
      await expect(assertUploadSafe(args)).rejects.toMatchObject({ code: 'CSAM_BLOCKED' });
      scan.mockRejectedValue(new Error('vendor 500'));
      await expect(assertUploadSafe(args)).rejects.toMatchObject({ code: 'SCAN_UNAVAILABLE' });
    } finally {
      process.env.NODE_ENV = before;
    }
  });

  it('fails closed when the scanner errors', async () => {
    const { assertUploadSafe } = await import('../lib/upload-gate');
    scan.mockRejectedValue(new Error('vendor 500'));
    await expect(
      assertUploadSafe({ bytes: MP4, uploaderUid: 'u', source: 't' })
    ).rejects.toMatchObject({ code: 'SCAN_UNAVAILABLE' });
  });

  it('fails closed in production when no scanner is configured', async () => {
    const { assertUploadSafe } = await import('../lib/upload-gate');
    scan.mockResolvedValue(null);
    process.env.NODE_ENV = 'production';
    delete process.env.CSAM_SCAN_REQUIRED;
    await expect(
      assertUploadSafe({ bytes: PNG, uploaderUid: 'u', source: 't' })
    ).rejects.toMatchObject({ code: 'SCAN_UNAVAILABLE' });
    process.env.NODE_ENV = 'test';
    await expect(assertUploadSafe({ bytes: PNG, uploaderUid: 'u', source: 't' })).resolves.toBe(
      undefined
    );
  });

  it('ignores a spoofed caller MIME type and skips only non-media bytes', async () => {
    const { assertUploadSafe } = await import('../lib/upload-gate');
    scan.mockResolvedValue(clean);
    await assertUploadSafe({
      bytes: PNG,
      declaredMime: 'text/plain',
      uploaderUid: 'u',
      source: 't',
    });
    expect(scan).toHaveBeenCalledTimes(1);
    await assertUploadSafe({
      bytes: TEXT,
      declaredMime: 'text/plain',
      uploaderUid: 'u',
      source: 't',
    });
    expect(scan).toHaveBeenCalledTimes(1);
  });
});

async function storageCaller() {
  const { router } = await import('../lib/trpc');
  const { storageRouter } = await import('../routers/storage/storage.routes');
  return router({ storage: storageRouter }).createCaller({
    user: { uid: '0xabc', address: '0xabc', email: 'x@example.com' },
    clientIp: '127.0.0.1',
  } as never);
}

describe('storage routes scan before storing', () => {
  it('uploadDirect: blocked content is never stored and no manifest is returned', async () => {
    scan.mockResolvedValue(match);
    const caller = await storageCaller();
    await expect(
      caller.storage.uploadDirect({
        data: PNG.toString('base64'),
        filename: 'a.txt',
        mimeType: 'text/plain',
      })
    ).rejects.toThrow(/content safety scan/);
    expect(managerUpload).not.toHaveBeenCalled();
  });

  it('uploadDirect: clean content is scanned first, then stored', async () => {
    scan.mockResolvedValue(clean);
    const caller = await storageCaller();
    await expect(
      caller.storage.uploadDirect({
        data: PNG.toString('base64'),
        filename: 'a.png',
        mimeType: 'image/png',
      })
    ).resolves.toEqual(MANIFEST);
    expect(scan.mock.invocationCallOrder[0]).toBeLessThan(
      managerUpload.mock.invocationCallOrder[0]
    );
  });

  it('upload (from URL): the gate runs on the fetched bytes before storage', async () => {
    scan.mockResolvedValue(match);
    let stored = false;
    managerUploadFromUrl.mockImplementation(async (_url, _f, _u, opts) => {
      await opts.beforeStore(MP4, 'video/mp4');
      stored = true;
      return MANIFEST;
    });
    const caller = await storageCaller();
    await expect(caller.storage.upload({ url: 'https://example.com/v.mp4' })).rejects.toThrow(
      /content safety scan/
    );
    expect(stored).toBe(false);
  });
});

describe('MCP upload grant scans before storing', () => {
  it('rejects a blocked file with 422 and stores nothing', async () => {
    process.env.MCP_UPLOAD_GRANT_SECRET = 'test-mcp-upload-secret-at-least-32-chars-long';
    const { signUploadGrant } = await import('../lib/mcp-upload-grant');
    const { mcpUploadRoutes } = await import('../routes/mcp-upload');
    scan.mockResolvedValue(match);
    const token = signUploadGrant({
      v: 1,
      jti: (await import('node:crypto')).randomBytes(16).toString('hex'),
      uid: '0xabc',
      filename: 'a.png',
      contentType: 'image/png',
      maxBytes: 1024,
      exp: Date.now() + 60_000,
    });
    const res = await mcpUploadRoutes.request(`/mcp/upload?grant=${encodeURIComponent(token)}`, {
      method: 'PUT',
      headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) },
      body: PNG,
    });
    expect(res.status).toBe(422);
    expect(managerUpload).not.toHaveBeenCalled();
  });
});
