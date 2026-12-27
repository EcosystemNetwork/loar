/** Regression tests for the December 2026 verified report: each replays the attack. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Hex } from 'viem';
import { UniverseManager } from '@loar/abis/addresses';
import { universeManagerAbi } from '@loar/abis/generated';

const mem = vi.hoisted(() => ({
  store: new Map<string, any>(),
  logs: [] as any[],
  onChainToken: '',
}));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);
// setup.ts stubs this module; these tests need the real ownership checks.
vi.unmock('../lib/safe-admin');
vi.mock('../services/tx-verify', async (original) => ({
  ...(await original<object>()),
  getSuccessfulTx: vi.fn(async () => ({ tx: {}, receipt: { logs: mem.logs } })),
}));
vi.mock('viem', async (original) => ({
  ...(await original<object>()),
  createPublicClient: () => ({ readContract: async () => mem.onChainToken }),
}));

import { createAdminCaller, createAuthCaller, createPublicCaller } from './helpers';

const wallet = (byte: string) => {
  const address = '0x' + byte.repeat(20);
  return { uid: address, address };
};
const OWNER = wallet('11');
const ATTACKER = wallet('22');
const SPONSOR = wallet('33');
const VICTIM_UNIVERSE = '0x' + 'a1'.repeat(20);
const ATTACKER_UNIVERSE = '0x' + 'a2'.repeat(20);

beforeEach(() => {
  mem.store.clear();
  mem.logs = [];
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

describe('ads.recordImpression', () => {
  const seed = (extra = {}) => {
    mem.store.set('adSlots/slot', { creatorUid: OWNER.uid });
    mem.store.set('sponsorships/s1', {
      slotId: 'slot',
      sponsorUid: SPONSOR.uid,
      episodesRemaining: 3,
      active: true,
      ...extra,
    });
  };

  it('does not let the slot creator burn the sponsorship', async () => {
    seed();
    await expect(
      createAuthCaller(OWNER).ads.recordImpression({ sponsorshipId: 's1' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mem.store.get('sponsorships/s1').episodesRemaining).toBe(3);
  });

  it('works for the sponsor and platform admins, but not on paused creative', async () => {
    seed();
    await createAuthCaller(SPONSOR).ads.recordImpression({ sponsorshipId: 's1' });
    await createAdminCaller().ads.recordImpression({ sponsorshipId: 's1' });
    expect(mem.store.get('sponsorships/s1').episodesRemaining).toBe(1);
    seed({ active: false });
    await expect(
      createAuthCaller(SPONSOR).ads.recordImpression({ sponsorshipId: 's1' })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mem.store.get('sponsorships/s1').active).toBe(false);
  });
});

describe('nft.batchCreateEpisodeListing', () => {
  const input = (universeId: string) => ({
    universeId,
    episodes: [
      {
        nodeId: 1,
        contentHash: '0xhash',
        title: 'Ep',
        mediaUrl: 'https://example.com/a.mp4',
        mintPrice: '0',
        metadataURI: 'ipfs://x',
      },
    ],
  });
  const listings = () => [...mem.store.keys()].filter((k) => k.startsWith('episodeNFTs/'));

  it('is limited to the universe admin', async () => {
    await expect(
      createAuthCaller(ATTACKER).nft.batchCreateEpisodeListing(input(VICTIM_UNIVERSE))
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(listings()).toHaveLength(0);
    await createAuthCaller(OWNER).nft.batchCreateEpisodeListing(input(VICTIM_UNIVERSE));
    expect(listings()).toHaveLength(1);
  });

  it("refuses another universe's content", async () => {
    mem.store.set('content/c1', { contentHash: '0xhash', universeId: VICTIM_UNIVERSE });
    await expect(
      createAuthCaller(ATTACKER).nft.batchCreateEpisodeListing(input(ATTACKER_UNIVERSE))
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('splits on content with no universe', () => {
  const prepare = (who: typeof OWNER) =>
    createAuthCaller(who).splits.prepareSplits({
      contentId: 'c1',
      universeId: ATTACKER_UNIVERSE,
      generatorAddress: ATTACKER.address,
    });

  it('cannot be taken over by the admin of an unrelated universe', async () => {
    mem.store.set('content/c1', { creatorUid: OWNER.uid });
    await expect(prepare(ATTACKER)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mem.store.has('contentSplits/c1')).toBe(false);
    await prepare(OWNER);
    expect(mem.store.has('contentSplits/c1')).toBe(true);
  });

  it('cannot be confirmed through a split record planted earlier', async () => {
    mem.store.set('content/c1', { creatorUid: OWNER.uid });
    mem.store.set('contentSplits/c1', { universeId: ATTACKER_UNIVERSE });
    await expect(
      createAuthCaller(ATTACKER).splits.confirmSplits({
        contentId: 'c1',
        txHash: '0x' + 'ab'.repeat(32),
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('universes.finalizeTokenDeployment', () => {
  const TOKEN = '0x' + 'c1'.repeat(20);
  const GOVERNOR = '0x' + 'c2'.repeat(20);
  const HOOK = '0x' + 'c3'.repeat(20);
  const LOCKER = '0x' + 'c4'.repeat(20);
  const path = `cinematicUniverses/${VICTIM_UNIVERSE}`;

  const tokenCreated = (address: string = UniverseManager['11155111']) => {
    const values: Record<string, unknown> = {
      msgSender: OWNER.address,
      startingTick: 0,
      poolHook: HOOK,
      poolId: '0x' + '00'.repeat(32),
      pairedToken: HOOK,
      locker: LOCKER,
      governor: GOVERNOR,
    };
    const item = getAbiItem({ abi: universeManagerAbi, name: 'TokenCreated' }) as any;
    const plain = item.inputs.filter((i: any) => !i.indexed);
    return {
      address,
      topics: encodeEventTopics({
        abi: universeManagerAbi,
        eventName: 'TokenCreated',
        args: { tokenAddress: TOKEN as Hex, tokenAdmin: OWNER.address as Hex },
      }),
      data: encodeAbiParameters(
        plain,
        plain.map((i: any) => values[i.name] ?? '')
      ),
    };
  };
  const finalize = (over = {}) =>
    createAuthCaller(OWNER).universes.finalizeTokenDeployment({
      universeId: VICTIM_UNIVERSE,
      tokenAddress: TOKEN,
      governanceAddress: GOVERNOR,
      tokenDeployTxHash: '0x' + 'ab'.repeat(32),
      ...over,
    });

  it('stores addresses only when the chain confirms them', async () => {
    mem.logs = [tokenCreated()];
    mem.onChainToken = TOKEN;
    await finalize();
    expect(mem.store.get(path)).toMatchObject({
      tokenAddress: TOKEN,
      governanceAddress: GOVERNOR,
      hookAddress: HOOK,
      lockerAddress: LOCKER,
    });
  });

  it('refuses a missing tx, a made-up token, a fake manager, or another universe’s token', async () => {
    mem.logs = [tokenCreated()];
    mem.onChainToken = TOKEN;
    await expect(finalize({ tokenDeployTxHash: undefined })).rejects.toThrow(/hash is required/);
    await expect(finalize({ tokenAddress: ATTACKER.address })).rejects.toThrow(/did not deploy/);
    await expect(finalize({ governanceAddress: ATTACKER.address })).rejects.toThrow(
      /did not deploy/
    );
    mem.logs = [tokenCreated(ATTACKER.address)];
    await expect(finalize()).rejects.toThrow(/did not deploy/);
    mem.logs = [tokenCreated()];
    mem.onChainToken = '0x' + 'dd'.repeat(20);
    await expect(finalize()).rejects.toThrow(/not deployed for this universe/);
    expect(mem.store.get(path).tokenAddress).toBeUndefined();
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
