/**
 * A backup storage provider that is down must not hold up a caller who asked
 * not to wait. It once added 52 seconds to every own-GPU image.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { backup, provider } = vi.hoisted(() => ({
  backup: vi.fn(),
  provider: (name: string, upload: unknown) =>
    class {
      name = name;
      priority = name === 'firebase' ? 0 : 1;
      isAvailable = () => name !== 'pinata';
      upload = upload;
    },
}));
vi.mock('../services/storage/firebase-adapter', () => ({
  FirebaseAdapter: provider('firebase', async () => ({
    provider: 'firebase',
    contentId: 'a',
    url: 'https://cdn.test/a.png',
  })),
}));
vi.mock('../services/storage/lighthouse', () => ({
  LighthouseProvider: provider('lighthouse', backup),
}));
vi.mock('../services/storage/ipfs', () => ({ PinataProvider: provider('pinata', vi.fn()) }));
vi.mock('../services/storage/cost-ledger', () => ({
  getCostLedger: () => ({ recordUpload: async () => {} }),
}));
vi.mock('../lib/url-validator', () => ({ safeFetch: async () => ({ status: 200 }) }));

import { StorageManager } from '../services/storage/manager';

const manager = StorageManager.getInstance();
beforeEach(() => {
  vi.useFakeTimers();
  backup.mockReset().mockRejectedValue(new Error('fetch failed'));
  vi.spyOn(manager as any, 'findManifest').mockResolvedValue(null);
  vi.spyOn(manager as any, 'saveManifest').mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

it('returns at once with backupLater, and still retries the backup', async () => {
  const m = await manager.upload(Buffer.from('one'), 'a.png', 'image/png', 'u', {
    backupLater: true,
  });
  expect(m.uploads[0].url).toBe('https://cdn.test/a.png');
  await vi.advanceTimersByTimeAsync(25_000);
  expect(backup).toHaveBeenCalledTimes(3);
});

it('waits for the backup by default', async () => {
  let done = false;
  const upload = manager.upload(Buffer.from('two'), 'a.png').then(() => (done = true));
  await vi.advanceTimersByTimeAsync(4_000);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(20_000);
  await upload;
  expect(done).toBe(true);
});
