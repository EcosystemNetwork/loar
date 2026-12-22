/**
 * Universe API uploads must run the CSAM gate before quota reservation or
 * storage. Image/video bytes under a model/audio extension still scan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const scan = vi.hoisted(() => vi.fn());
const managerUpload = vi.hoisted(() => vi.fn());
const quotaWrites = vi.hoisted(() => ({ count: 0 }));

vi.mock('../services/fingerprint/csam-providers', () => ({ scanForCsamStrict: scan }));
vi.mock('../services/storage/manager', () => ({
  getStorageManager: () => ({ upload: managerUpload }),
}));
vi.mock('../lib/firebase', () => ({
  firebaseAvailable: true,
  db: {
    collection: () => ({
      doc: () => ({
        get: async () => ({ exists: false, data: () => undefined }),
        set: async () => undefined,
      }),
    }),
    runTransaction: async (fn: (tx: unknown) => Promise<void>) => {
      quotaWrites.count += 1;
      await fn({
        get: async () => ({ data: () => ({ bytes: 0 }) }),
        set: () => undefined,
      });
    },
  },
}));

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 1, 2, 3]);
const MATCH = {
  configured: true,
  match: true,
  vendor: 'photodna',
  vendorReferenceId: 'r',
  confidence: null,
};
const CLEAN = { ...MATCH, match: false };
const MANIFEST = {
  contentHash: 'h',
  uploads: [{ url: 'https://cdn.example/x.png' }],
};

beforeEach(() => {
  scan.mockReset();
  managerUpload.mockReset().mockResolvedValue(MANIFEST);
  quotaWrites.count = 0;
});

describe('universe API storeUpload CSAM gate', () => {
  it('does not reserve quota or store when the scan blocks', async () => {
    scan.mockResolvedValue(MATCH);
    const { storeUpload } = await import('../services/universe-api/uploads');
    await expect(
      storeUpload(
        { uid: '0xabc', address: '0xabc' },
        { buffer: PNG, filename: 'hero.glb', mimeType: 'model/gltf-binary' }
      )
    ).rejects.toMatchObject({ code: 'CSAM_BLOCKED' });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(quotaWrites.count).toBe(0);
    expect(managerUpload).not.toHaveBeenCalled();
  });

  it('scans clean image bytes before quota and storage', async () => {
    scan.mockResolvedValue(CLEAN);
    const { storeUpload } = await import('../services/universe-api/uploads');
    const stored = await storeUpload(
      { uid: '0xabc', address: '0xabc' },
      { buffer: PNG, filename: 'ari.png', mimeType: 'image/png' }
    );
    expect(stored.url).toBe('https://cdn.example/x.png');
    expect(scan.mock.invocationCallOrder[0]).toBeLessThan(
      managerUpload.mock.invocationCallOrder[0]
    );
    expect(quotaWrites.count).toBeGreaterThan(0);
  });

  it('fails closed when the scanner is unavailable', async () => {
    scan.mockRejectedValue(new Error('vendor down'));
    const { storeUpload } = await import('../services/universe-api/uploads');
    await expect(
      storeUpload(
        { uid: '0xabc', address: '0xabc' },
        { buffer: PNG, filename: 'ari.png', mimeType: 'image/png' }
      )
    ).rejects.toMatchObject({ code: 'SCAN_UNAVAILABLE' });
    expect(managerUpload).not.toHaveBeenCalled();
  });
});
