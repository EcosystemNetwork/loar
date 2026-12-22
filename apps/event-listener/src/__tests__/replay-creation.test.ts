/**
 * Replay regression: live ingest re-reads the finality boundary on every poll.
 * Creation handlers must not reset aggregates that Pass-2 child events already
 * applied, because those child events are skipped by claim docs on replay.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Batcher, buildEnvelope } from '../batcher';
import { db } from '../firestore';
import { universeManagerHandlers } from '../handlers/universe-manager';
import { universeHandlers } from '../handlers/universe';
import { bondingCurveHandlers } from '../handlers/bonding-curve';
import { canonMarketplaceHandlers } from '../handlers/canon-marketplace';
import { licensingHandlers } from '../handlers/licensing';
import { storyBountiesHandlers } from '../handlers/story-bounties';
import { governorHandlers } from '../handlers/governor';
import { runClaimedAggregateMutation } from '../idempotency';
import { chainId } from '../rpc';
import { COLLECTIONS, scopedId } from '../schema';

const mockDb = db as any;

type DocMap = Map<string, any>;

function installMemoryFirestore() {
  const collections = new Map<string, DocMap>();

  const docsFor = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };

  const makeRef = (collection: string, id: string) => ({
    id,
    collection,
    get: async () => {
      const data = docsFor(collection).get(id);
      return { exists: data !== undefined, data: () => data ?? null, ref: makeRef(collection, id) };
    },
    set: async (data: any, opts?: { merge?: boolean }) => {
      const current = docsFor(collection).get(id) ?? {};
      docsFor(collection).set(id, opts?.merge ? { ...current, ...data } : data);
    },
    update: async (patch: any) => {
      const current = docsFor(collection).get(id) ?? {};
      docsFor(collection).set(id, { ...current, ...patch });
    },
  });

  mockDb.collection.mockImplementation((name: string) => ({
    doc: (id: string) => makeRef(name, id),
    get: vi.fn().mockResolvedValue({ empty: true, docs: [] }),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    offset: vi.fn().mockReturnThis(),
    startAfter: vi.fn().mockReturnThis(),
  }));

  mockDb.runTransaction.mockImplementation(async (fn: any) => {
    const tx = {
      get: async (ref: any) => ref.get(),
      set: (ref: any, data: any) => {
        docsFor(ref.collection).set(ref.id, data);
      },
      update: (ref: any, patch: any) => {
        const current = docsFor(ref.collection).get(ref.id) ?? {};
        docsFor(ref.collection).set(ref.id, { ...current, ...patch });
      },
      create: (ref: any, data: any) => {
        if (docsFor(ref.collection).has(ref.id)) {
          throw new Error(`already exists: ${ref.collection}/${ref.id}`);
        }
        docsFor(ref.collection).set(ref.id, data);
      },
      delete: (ref: any) => {
        docsFor(ref.collection).delete(ref.id);
      },
    };
    return fn(tx);
  });

  return {
    get(collection: string, id: string) {
      return docsFor(collection).get(id);
    },
    set(collection: string, id: string, data: any) {
      docsFor(collection).set(id, data);
    },
  };
}

function findHandler(
  handlers: { event: string; run: (ctx: any) => Promise<void> }[],
  event: string
) {
  const h = handlers.find((x) => x.event === event);
  if (!h) throw new Error(`Missing handler for ${event}`);
  return h;
}

function envelope(logIndex = 4) {
  return buildEnvelope({
    blockNumber: 123,
    blockHash: '0xblock',
    txHash: '0xtx',
    logIndex,
    unconfirmed: false,
  });
}

function ctx(address: string, args: Record<string, any>, logIndex = 4, readContract = vi.fn()) {
  return {
    log: { address } as any,
    args,
    address,
    block: { number: 123, hash: '0xblock', timestamp: 1_700_000_000 },
    txHash: '0xtx',
    logIndex,
    eventId: `0xtx:${logIndex}`,
    envelope: envelope(logIndex),
    batcher: new Batcher(),
    client: { readContract },
  } as any;
}

describe('creation-handler replay', () => {
  let store: ReturnType<typeof installMemoryFirestore>;

  beforeEach(() => {
    store = installMemoryFirestore();
  });

  it('UniverseCreated replay preserves nodeCount, tokenAddress, and governorAddress', async () => {
    const universe = '0x2222222222222222222222222222222222222222';
    const creator = '0x3333333333333333333333333333333333333333';
    const manager = '0x1111111111111111111111111111111111111111';
    const readContract = vi
      .fn()
      .mockResolvedValueOnce('The Expanse')
      .mockResolvedValueOnce('A space opera')
      .mockResolvedValueOnce('ipfs://cover')
      .mockResolvedValue('The Expanse');

    const created = ctx(manager, { universe, creator }, 1, readContract);
    await findHandler(universeManagerHandlers, 'UniverseCreated').run(created);

    const universeId = scopedId(chainId, universe);
    store.set(COLLECTIONS.universes, universeId, {
      ...store.get(COLLECTIONS.universes, universeId),
      nodeCount: 3,
      tokenAddress: '0xtoken',
      governorAddress: '0xgov',
    });

    await findHandler(universeManagerHandlers, 'UniverseCreated').run(
      ctx(manager, { universe, creator }, 1, vi.fn().mockResolvedValue('The Expanse'))
    );

    expect(store.get(COLLECTIONS.universes, universeId)).toMatchObject({
      nodeCount: 3,
      tokenAddress: '0xtoken',
      governorAddress: '0xgov',
      name: 'The Expanse',
    });
  });

  it('confirmed UniverseCreated replay clears unconfirmed without resetting nodeCount', async () => {
    const universe = '0x2222222222222222222222222222222222222222';
    const creator = '0x3333333333333333333333333333333333333333';
    const manager = '0x1111111111111111111111111111111111111111';
    const readContract = vi
      .fn()
      .mockResolvedValueOnce('The Expanse')
      .mockResolvedValueOnce('A space opera')
      .mockResolvedValueOnce('ipfs://cover');

    const first = ctx(manager, { universe, creator }, 1, readContract);
    first.envelope = { ...first.envelope, unconfirmed: true };
    await findHandler(universeManagerHandlers, 'UniverseCreated').run(first);

    const universeId = scopedId(chainId, universe);
    store.set(COLLECTIONS.universes, universeId, {
      ...store.get(COLLECTIONS.universes, universeId),
      nodeCount: 3,
    });
    expect(store.get(COLLECTIONS.universes, universeId)._event.unconfirmed).toBe(true);

    await findHandler(universeManagerHandlers, 'UniverseCreated').run(
      ctx(manager, { universe, creator }, 1, vi.fn().mockResolvedValue('The Expanse'))
    );

    expect(store.get(COLLECTIONS.universes, universeId)).toMatchObject({
      nodeCount: 3,
      _event: expect.objectContaining({ unconfirmed: false }),
    });
  });

  it('replayed NodeCreated does not restore nodeCount after UniverseCreated replay', async () => {
    const universe = '0x2222222222222222222222222222222222222222';
    const creator = '0x3333333333333333333333333333333333333333';
    const manager = '0x1111111111111111111111111111111111111111';

    await findHandler(universeManagerHandlers, 'UniverseCreated').run(
      ctx(
        manager,
        { universe, creator },
        1,
        vi.fn().mockResolvedValueOnce('U').mockResolvedValueOnce('D').mockResolvedValueOnce('')
      )
    );

    const nodeCtx = ctx(
      universe,
      {
        id: 1n,
        previous: 0n,
        creator,
        contentHash: '0xabc',
        plotHash: '0xdef',
        link: '',
        plot: '',
      },
      2
    );
    nodeCtx.envelope = { ...nodeCtx.envelope, unconfirmed: true };
    await findHandler(universeHandlers, 'NodeCreated').run(nodeCtx);

    const universeId = scopedId(chainId, universe);
    expect(store.get(COLLECTIONS.universes, universeId).nodeCount).toBe(1);

    // Pass 1 replay of UniverseCreated, then Pass 2 replay of NodeCreated.
    await findHandler(universeManagerHandlers, 'UniverseCreated').run(
      ctx(
        manager,
        { universe, creator },
        1,
        vi.fn().mockResolvedValueOnce('U').mockResolvedValueOnce('D').mockResolvedValueOnce('')
      )
    );
    await findHandler(universeHandlers, 'NodeCreated').run(nodeCtx);

    expect(store.get(COLLECTIONS.universes, universeId).nodeCount).toBe(1);
  });

  it('BondingCurveCreated replay preserves trade aggregates, graduation, and trading status', async () => {
    const curve = '0x5555555555555555555555555555555555555555';
    const token = '0x4444444444444444444444444444444444444444';
    const manager = '0x1111111111111111111111111111111111111111';
    const args = {
      universeId: 7n,
      token,
      bondingCurve: curve,
      graduationEth: 10n,
      curveSupply: 1000n,
    };

    await findHandler(universeManagerHandlers, 'BondingCurveCreated').run(ctx(manager, args, 1));

    const curveId = scopedId(chainId, curve);
    store.set(COLLECTIONS.bondingCurves, curveId, {
      ...store.get(COLLECTIONS.bondingCurves, curveId),
      tokensSold: '500',
      ethRaised: '1000',
      lastPrice: '3',
      tradeCount: 2,
      pendingRefundsTotal: '25',
      graduated: true,
      graduatedAt: 1_700_000_100,
      tradingStatus: 'graduated',
      tradingStatusUpdatedAt: 1_700_000_100,
    });

    await findHandler(universeManagerHandlers, 'BondingCurveCreated').run(ctx(manager, args, 1));

    expect(store.get(COLLECTIONS.bondingCurves, curveId)).toMatchObject({
      tokensSold: '500',
      ethRaised: '1000',
      lastPrice: '3',
      tradeCount: 2,
      pendingRefundsTotal: '25',
      graduated: true,
      tradingStatus: 'graduated',
      tokenAddress: token,
      universeId: 7,
    });
  });

  it('replayed curve trade does not rebuild aggregates after BondingCurveCreated replay', async () => {
    const curve = '0x5555555555555555555555555555555555555555';
    const token = '0x4444444444444444444444444444444444444444';
    const buyer = '0x6666666666666666666666666666666666666666';
    const manager = '0x1111111111111111111111111111111111111111';

    await findHandler(universeManagerHandlers, 'BondingCurveCreated').run(
      ctx(
        manager,
        {
          universeId: 7n,
          token,
          bondingCurve: curve,
          graduationEth: 10n,
          curveSupply: 1000n,
        },
        1
      )
    );

    const tradeCtx = ctx(curve, { buyer, ethAmount: 1000n, tokenAmount: 500n, newPrice: 3n }, 2);
    await findHandler(bondingCurveHandlers, 'TokensPurchased').run(tradeCtx);
    await tradeCtx.batcher.commit();

    const curveId = scopedId(chainId, curve);
    expect(store.get(COLLECTIONS.bondingCurves, curveId)).toMatchObject({
      tokensSold: '500',
      ethRaised: '1000',
      tradeCount: 1,
    });

    await findHandler(universeManagerHandlers, 'BondingCurveCreated').run(
      ctx(
        manager,
        {
          universeId: 7n,
          token,
          bondingCurve: curve,
          graduationEth: 10n,
          curveSupply: 1000n,
        },
        1
      )
    );
    await findHandler(bondingCurveHandlers, 'TokensPurchased').run(tradeCtx);

    expect(store.get(COLLECTIONS.bondingCurves, curveId)).toMatchObject({
      tokensSold: '500',
      ethRaised: '1000',
      tradeCount: 1,
    });
  });

  it('SubmissionCreated replay preserves vote tallies and terminal status', async () => {
    const canon = '0x1111111111111111111111111111111111111111';
    const creator = '0x2222222222222222222222222222222222222222';
    const universeToken = '0x4444444444444444444444444444444444444444';
    const readContract = vi
      .fn()
      .mockResolvedValue([
        1n,
        42n,
        universeToken,
        0,
        1,
        creator,
        '0xdead',
        'ipfs://metadata',
        1000n,
        0n,
        0n,
        1_700_000_100n,
        0n,
        0n,
      ]);

    await findHandler(canonMarketplaceHandlers, 'SubmissionCreated').run(
      ctx(
        canon,
        {
          id: 1n,
          universeId: 42n,
          subType: 0,
          creator,
          contentHash: '0xdead',
        },
        1,
        readContract
      )
    );

    const subId = scopedId(chainId, '1');
    store.set(COLLECTIONS.canonSubmissions, subId, {
      ...store.get(COLLECTIONS.canonSubmissions, subId),
      votesFor: '50',
      votesAgainst: '10',
      status: 2,
      finalizedAt: 1_700_000_200,
    });

    await findHandler(canonMarketplaceHandlers, 'SubmissionCreated').run(
      ctx(
        canon,
        {
          id: 1n,
          universeId: 42n,
          subType: 0,
          creator,
          contentHash: '0xdead',
        },
        1,
        readContract
      )
    );

    expect(store.get(COLLECTIONS.canonSubmissions, subId)).toMatchObject({
      votesFor: '50',
      votesAgainst: '10',
      status: 2,
      finalizedAt: 1_700_000_200,
    });
  });

  it('LicenseCreated, BountyCreated, and ProposalCreated replays keep later status fields', async () => {
    const licenseAddr = '0x1111111111111111111111111111111111111111';
    const licensesRead = vi
      .fn()
      .mockResolvedValue([
        1n,
        2n,
        0,
        0,
        '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        0n,
        250,
        0n,
        0n,
        0n,
        '',
      ]);
    await findHandler(licensingHandlers, 'LicenseCreated').run(
      ctx(
        licenseAddr,
        {
          licenseId: 9n,
          universeId: 2n,
          licenseType: 0,
          licensee: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          upfrontFee: 5n,
        },
        1,
        licensesRead
      )
    );
    const licenseId = scopedId(chainId, '9');
    store.set(COLLECTIONS.licenses, licenseId, {
      ...store.get(COLLECTIONS.licenses, licenseId),
      status: 1,
      startTime: 1_700_000_050,
    });
    await findHandler(licensingHandlers, 'LicenseCreated').run(
      ctx(
        licenseAddr,
        {
          licenseId: 9n,
          universeId: 2n,
          licenseType: 0,
          licensee: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          upfrontFee: 5n,
        },
        1,
        licensesRead
      )
    );
    expect(store.get(COLLECTIONS.licenses, licenseId)).toMatchObject({
      status: 1,
      startTime: 1_700_000_050,
    });

    await findHandler(storyBountiesHandlers, 'BountyCreated').run(
      ctx(
        licenseAddr,
        {
          bountyId: 3n,
          poster: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          universeId: 2n,
          reward: 10n,
          contentType: 'episode',
        },
        2
      )
    );
    const bountyId = scopedId(chainId, '3');
    store.set(COLLECTIONS.bounties, bountyId, {
      ...store.get(COLLECTIONS.bounties, bountyId),
      status: 'CLAIMED',
      winner: '0xcccccccccccccccccccccccccccccccccccccccc',
    });
    await findHandler(storyBountiesHandlers, 'BountyCreated').run(
      ctx(
        licenseAddr,
        {
          bountyId: 3n,
          poster: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          universeId: 2n,
          reward: 10n,
          contentType: 'episode',
        },
        2
      )
    );
    expect(store.get(COLLECTIONS.bounties, bountyId)).toMatchObject({
      status: 'CLAIMED',
      winner: '0xcccccccccccccccccccccccccccccccccccccccc',
    });

    const governor = '0x7777777777777777777777777777777777777777';
    await findHandler(governorHandlers, 'ProposalCreated').run(
      ctx(
        governor,
        {
          proposalId: 1n,
          proposer: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          targets: [],
          values: [],
          signatures: [],
          calldatas: [],
          voteStart: 10n,
          voteEnd: 20n,
          description: 'ship it',
        },
        3
      )
    );
    const proposalId = scopedId(chainId, `${governor}:1`);
    store.set(COLLECTIONS.proposals, proposalId, {
      ...store.get(COLLECTIONS.proposals, proposalId),
      executed: true,
    });
    await findHandler(governorHandlers, 'ProposalCreated').run(
      ctx(
        governor,
        {
          proposalId: 1n,
          proposer: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          targets: [],
          values: [],
          signatures: [],
          calldatas: [],
          voteStart: 10n,
          voteEnd: 20n,
          description: 'ship it',
        },
        3
      )
    );
    expect(store.get(COLLECTIONS.proposals, proposalId).executed).toBe(true);
  });

  it('claimed child mutations stay skipped on replay', async () => {
    const envelope = {
      chainId,
      txHash: '0xabc',
      logIndex: 1,
    } as any;
    const mutate = vi.fn().mockResolvedValue(true);
    expect(await runClaimedAggregateMutation(mockDb, 'scope', envelope, mutate)).toBe(true);
    expect(await runClaimedAggregateMutation(mockDb, 'scope', envelope, mutate)).toBe(false);
    expect(mutate).toHaveBeenCalledOnce();
  });
});
