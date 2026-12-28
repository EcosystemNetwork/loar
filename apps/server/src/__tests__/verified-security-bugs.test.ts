/** Regression tests for the December 2026 verified report: each replays the attack. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({
  store: new Map<string, any>(),
}));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);
// setup.ts stubs this module; these tests need the real ownership checks.
vi.unmock('../lib/universe-admin');

import { createAuthCaller, createPublicCaller } from './helpers';

const wallet = (byte: string) => {
  const address = '0x' + byte.repeat(20);
  return { uid: address, address };
};
const OWNER = wallet('11');
const ATTACKER = wallet('22');
const VICTIM_UNIVERSE = '0x' + 'a1'.repeat(20);
const ATTACKER_UNIVERSE = '0x' + 'a2'.repeat(20);

beforeEach(() => {
  mem.store.clear();
  mem.store.set(`cinematicUniverses/${VICTIM_UNIVERSE}`, { creator: OWNER.address });
  mem.store.set(`cinematicUniverses/${ATTACKER_UNIVERSE}`, { creator: ATTACKER.address });
});

describe('content.get', () => {
  const seed = (visibility?: string) =>
    mem.store.set('content/c1', { creatorUid: OWNER.uid, mediaUrl: 'https://x/y', visibility });

  it.each(['private', 'unlisted'])('hides %s content from everyone but its creator', async (v) => {
    seed(v);
    expect(await createPublicCaller().content.get({ id: 'c1' })).toBeNull();
    expect(await createAuthCaller(ATTACKER).content.get({ id: 'c1' })).toBeNull();
    expect((await createAuthCaller(OWNER).content.get({ id: 'c1' }))?.id).toBe('c1');
  });

  it('still serves public content, and items from before the field existed', async () => {
    seed('public');
    expect((await createPublicCaller().content.get({ id: 'c1' }))?.id).toBe('c1');
    seed(undefined);
    expect((await createPublicCaller().content.get({ id: 'c1' }))?.id).toBe('c1');
  });
});

describe('analytics viewer rows', () => {
  it('refuses another universe, an unknown one, and the platform-wide feed', async () => {
    const { analytics } = createAuthCaller(ATTACKER);
    for (const universeId of [VICTIM_UNIVERSE, '0x' + 'ff'.repeat(20), undefined]) {
      await expect(analytics.getRecentActivity({ universeId })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    await expect(
      analytics.exportUniverseData({ universeId: 'no-such-universe' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('edit canvas source image', () => {
  it('never fetches a stored URL that points at a private address', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { fetchAsInlineImage } = await import('../routers/editJobs/dispatchers');
    for (const host of ['169.254.169.254', '127.0.0.1:3000', 'localhost']) {
      await expect(fetchAsInlineImage(`http://${host}/x.png`)).rejects.toThrow();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
