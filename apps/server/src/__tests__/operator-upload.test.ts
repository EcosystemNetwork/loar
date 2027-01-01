/**
 * With no CSAM scanner in production, only a site admin's own direct uploads
 * go through. Everyone else, and anyone an admin's key relays for, is refused.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const ADMIN = '0x00000000000000000000000000000000000000a1';
const OTHER = '0x00000000000000000000000000000000000000b2';

const scan = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => vi.fn());
vi.hoisted(() => {
  process.env.ADMIN_ADDRESSES = '0x00000000000000000000000000000000000000a1';
  process.env.MCP_UPLOAD_GRANT_SECRET = 'test-mcp-upload-secret-at-least-32-chars-long';
  process.env.CSAM_SCAN_REQUIRED = 'true';
});
vi.mock('../services/fingerprint/csam-providers', () => ({ scanForCsamStrict: scan }));
vi.mock('../services/storage', () => ({ getStorageManager: () => ({ upload: store }) }));

import { router } from '../lib/trpc';
import { storageRouter } from '../routers/storage/storage.routes';
import { mcpUploadRoutes } from '../routes/mcp-upload';
import { pipelineRouter } from '../routers/pipeline/pipeline.routes';
import { sandboxSubmit } from '../services/universe-api/sandbox';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 1, 2, 3]);
const app = router({ storage: storageRouter });
const callerFor = (uid: string, endUserAddress?: string) =>
  app.createCaller({ user: { uid, address: uid, endUserAddress }, clientIp: '127.0.0.1' } as never);

const direct = (uid: string, endUser?: string) =>
  callerFor(uid, endUser).storage.uploadDirect({
    data: PNG.toString('base64'),
    filename: 'a.png',
    mimeType: 'image/png',
  });

async function viaGrant(uid: string, endUser?: string) {
  const { uploadUrl } = await callerFor(uid, endUser).storage.createUploadUrl({
    contentType: 'image/png',
    sizeBytes: PNG.length,
  });
  const res = await mcpUploadRoutes.request(
    `/mcp/upload${uploadUrl.slice(uploadUrl.indexOf('?'))}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) },
      body: PNG,
    }
  );
  return res.status;
}

beforeEach(() => {
  scan.mockReset().mockResolvedValue(null);
  store
    .mockReset()
    .mockResolvedValue({ contentHash: 'h', uploads: [{ url: 'https://cdn.example/x' }] });
});
afterAll(() => {
  delete process.env.ADMIN_ADDRESSES;
  delete process.env.MCP_UPLOAD_GRANT_SECRET;
  delete process.env.CSAM_SCAN_REQUIRED;
});

describe('uploads with no scanner configured', () => {
  it("stores an admin's own file", async () => {
    await expect(direct(ADMIN)).resolves.toMatchObject({ contentHash: 'h' });
    expect(await viaGrant(ADMIN)).toBe(200);
    expect(await viaGrant(ADMIN, ADMIN)).toBe(200);
    expect(store).toHaveBeenCalledTimes(3);
  });

  it('refuses everyone else', async () => {
    await expect(direct(OTHER)).rejects.toThrow(/safety scanning is not configured/);
    expect(await viaGrant(OTHER)).toBe(503);
    expect(store).not.toHaveBeenCalled();
  });

  it("refuses a file an admin's key relays for another user", async () => {
    await expect(direct(ADMIN, OTHER)).rejects.toThrow(/safety scanning is not configured/);
    expect(await viaGrant(ADMIN, OTHER)).toBe(503);
    expect(store).not.toHaveBeenCalled();
  });
});

describe('pipeline and sandbox uploads with no scanner configured', () => {
  const pipeline = (uid: string, endUserAddress?: string) =>
    router({ pipeline: pipelineRouter })
      .createCaller({ user: { uid, address: uid, endUserAddress }, clientIp: '127.0.0.1' } as never)
      .pipeline.uploadAsset({
        dataBase64: PNG.toString('base64'),
        filename: 'a.png',
        mimeType: 'image/png',
      });

  it("stores an admin's own pipeline file and refuses anyone else's", async () => {
    await expect(pipeline(ADMIN)).resolves.toMatchObject({ contentHash: 'h' });
    expect(store).toHaveBeenCalledTimes(1);
    await expect(pipeline(OTHER)).rejects.toThrow(/safety scanning is not configured/);
    await expect(pipeline(ADMIN, OTHER)).rejects.toThrow(/safety scanning is not configured/);
    expect(store).toHaveBeenCalledTimes(1);
  });

  it('tells a sandbox developer why their file was refused', async () => {
    const submit = () =>
      sandboxSubmit({ uid: OTHER, address: OTHER }, 'grant', {
        kind: 'image',
        title: 'A picture',
        entityId: 'ent_sbx_ember',
        dataBase64: PNG.toString('base64'),
        filename: 'a.png',
        mimeType: 'image/png',
      } as never);
    await expect(submit()).rejects.toMatchObject({
      name: 'UniverseApiError',
      code: 'SERVICE_UNAVAILABLE',
      message: expect.stringMatching(/safety scanning is not configured/),
    });
    scan.mockResolvedValue({ configured: true, match: true, vendor: 'test' });
    await expect(submit()).rejects.toMatchObject({ code: 'UNPROCESSABLE_CONTENT' });
  });
});

it('a configured scanner still blocks an admin upload', async () => {
  scan.mockResolvedValue({ configured: true, match: true, vendor: 'test' });
  await expect(direct(ADMIN)).rejects.toThrow(/content safety scan/);
  expect(await viaGrant(ADMIN)).toBe(422);
  expect(store).not.toHaveBeenCalled();
});
