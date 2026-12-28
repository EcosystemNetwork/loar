import { expect, it, vi } from 'vitest';

vi.unmock('./platformConfig'); // the shared setup stubs it out
vi.mock('../lib/firebase', () => {
  const doc = { get: async () => ({ exists: true, data: () => ({ purchaseEnabled: true }) }) };
  return { db: { collection: () => ({ doc: () => doc }) }, firebaseAvailable: true };
});

it('keeps buying off without a payment provider, whatever the admin switch says', async () => {
  const { assertFeatureEnabled, getPlatformConfig, getPublicFeatureFlags } =
    await import('./platformConfig');
  expect((await getPlatformConfig()).purchaseEnabled).toBe(true);
  expect((await getPublicFeatureFlags()).purchaseEnabled).toBe(false);
  await expect(assertFeatureEnabled('purchase')).rejects.toThrow(/purchase/);
});
