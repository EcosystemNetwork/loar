/**
 * bounties.create / bounties.award hardening (Wave 2, High):
 *  - award must bind the submission to the bounty and require `pending`
 *  - award runs its check-and-flip inside a transaction (no double award)
 *  - create caps the reward and verifies the on-chain BountyCreated escrow
 *  - downstream canon / licensing / revenue writes only follow a verified
 *    BountyClaimed payout, and are idempotent
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem';
import { storyBountiesAbi } from '@loar/abis/generated';

const CONTRACT = '0x00000000000000000000000000000000000b0b17';
process.env.STORY_BOUNTIES_ADDRESS = CONTRACT;

const mem = vi.hoisted(() => ({
  store: new Map<string, any>(),
  receipt: null as any,
  claimed: new Set<string>(),
}));

vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);

// setup.ts stubs this module; these tests need the real ownership checks.
vi.unmock('../lib/safe-admin');
vi.mock('../services/tx-verify', () => ({
  verifyAndClaimTx: vi.fn(async (txHash: string, purpose: string, _uid: string, binding: any) => {
    if (mem.claimed.has(txHash)) throw new Error('Transaction has already been used');
    if (binding.expectedTo && binding.expectedTo !== CONTRACT) throw new Error('wrong payee');
    binding.assertReceipt?.(mem.receipt, {});
    mem.claimed.add(txHash);
    return { receipt: mem.receipt, tx: {} };
  }),
}));

vi.mock('../services/agentAuth', () => ({
  resolveActingUid: vi.fn(async (uid: string) => ({ actingUid: uid })),
  recordAgentCommission: vi.fn().mockResolvedValue(undefined),
}));

import { createAuthCaller } from './helpers';

const POSTER = { uid: 'poster', address: '0x' + 'aa'.repeat(20) };
const ATTACKER = { uid: 'attacker', address: '0x' + 'cc'.repeat(20) };
const WINNER = '0x' + 'bb'.repeat(20);
const TX1 = ('0x' + '11'.repeat(32)) as Hex;
const TX2 = ('0x' + '22'.repeat(32)) as Hex;
const WEI = 10n ** 18n;

const UNIVERSE = '0x' + '5a'.repeat(20);

function createdLog(
  bountyId: bigint,
  poster: string,
  reward: bigint,
  universeId = BigInt(UNIVERSE)
) {
  return {
    address: CONTRACT,
    topics: encodeEventTopics({
      abi: storyBountiesAbi,
      eventName: 'BountyCreated',
      args: { bountyId, poster: poster as Hex },
    }),
    data: encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'uint256' }, { type: 'string' }],
      [universeId, reward, 'story']
    ),
  };
}

function claimedLog(bountyId: bigint, winner: string, reward: bigint, fee: bigint) {
  return {
    address: CONTRACT,
    topics: encodeEventTopics({
      abi: storyBountiesAbi,
      eventName: 'BountyClaimed',
      args: { bountyId, winner: winner as Hex },
    }),
    data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [reward, fee]),
  };
}

function seedBounty(id: string, extra: Record<string, unknown> = {}) {
  mem.store.set(`bounties/${id}`, {
    poster: POSTER.address,
    posterUid: POSTER.uid,
    universeId: 'u1',
    reward: 100,
    title: 'Title here',
    description: 'description long enough',
    contentType: 'story',
    status: 'open',
    escrowVerified: false,
    onChainBountyId: null,
    ...extra,
  });
}

function seedSubmission(id: string, bountyId: string, extra: Record<string, unknown> = {}) {
  mem.store.set(`bountySubmissions/${id}`, {
    bountyId,
    submitter: WINNER,
    submitterUid: 'winner',
    contentUrl: 'https://example.com/x',
    contentHash: '0x' + 'dd'.repeat(32),
    status: 'pending',
    ...extra,
  });
}

const collection = (name: string) => [...mem.store.keys()].filter((k) => k.startsWith(`${name}/`));

beforeEach(() => {
  mem.store.clear();
  mem.claimed.clear();
  mem.receipt = null;
});

describe('bounties.award submission binding', () => {
  it('rejects a submission that belongs to a different bounty (cross-bounty hijack)', async () => {
    seedBounty('mine');
    seedBounty('victim', { posterUid: 'victim-poster' });
    seedSubmission('s-victim', 'victim');

    await expect(
      createAuthCaller(POSTER).bounties.award({ bountyId: 'mine', submissionId: 's-victim' })
    ).rejects.toThrow(/does not belong/);

    expect(mem.store.get('bountySubmissions/s-victim').status).toBe('pending');
    expect(mem.store.get('bounties/mine').status).toBe('open');
  });

  it('rejects a submission that is not pending', async () => {
    seedBounty('b1');
    seedSubmission('s1', 'b1', { status: 'rejected' });
    await expect(
      createAuthCaller(POSTER).bounties.award({ bountyId: 'b1', submissionId: 's1' })
    ).rejects.toThrow(/not pending/);
  });

  it('rejects a non-poster', async () => {
    seedBounty('b1');
    seedSubmission('s1', 'b1');
    await expect(
      createAuthCaller(ATTACKER).bounties.award({ bountyId: 'b1', submissionId: 's1' })
    ).rejects.toThrow(/Only poster/);
  });

  it('only one of two concurrent awards succeeds', async () => {
    seedBounty('b1');
    seedSubmission('s1', 'b1');
    seedSubmission('s2', 'b1');
    const caller = createAuthCaller(POSTER);
    const results = await Promise.allSettled([
      caller.bounties.award({ bountyId: 'b1', submissionId: 's1' }),
      caller.bounties.award({ bountyId: 'b1', submissionId: 's2' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const accepted = ['s1', 's2'].filter(
      (s) => mem.store.get(`bountySubmissions/${s}`).status === 'accepted'
    );
    expect(accepted).toHaveLength(1);
  });

  it('an unverified (off-chain) bounty award writes no canon, deal, or revenue rows', async () => {
    seedBounty('b1');
    seedSubmission('s1', 'b1');
    const res = await createAuthCaller(POSTER).bounties.award({
      bountyId: 'b1',
      submissionId: 's1',
      txHash: TX1,
    });
    expect(res.settlementVerified).toBe(false);
    expect(collection('canonSubmissions')).toHaveLength(0);
    expect(collection('contentDeals')).toHaveLength(0);
    expect(collection('contentRegistrations')).toHaveLength(0);
    expect(mem.store.get('bounties/b1').awardTxHash).toBeNull();
  });
});

describe('bounties.create escrow verification', () => {
  const base = {
    universeId: UNIVERSE,
    title: 'A bounty title',
    description: 'A description that is long enough',
    contentType: 'story' as const,
    deadlineDays: 7,
  };

  it('caps the reward', async () => {
    await expect(
      createAuthCaller(POSTER).bounties.create({ ...base, reward: 1e12 })
    ).rejects.toThrow();
  });

  it('records a verified escrow from the BountyCreated event', async () => {
    mem.receipt = { logs: [createdLog(7n, POSTER.address, 100n * WEI)] };
    const res = await createAuthCaller(POSTER).bounties.create({
      ...base,
      reward: 100,
      txHash: TX1,
    });
    expect(res.escrowVerified).toBe(true);
    expect(res.onChainBountyId).toBe('7');
    expect(res.onChainRewardWei).toBe((100n * WEI).toString());
  });

  it('rejects an escrow made for a different universe', async () => {
    mem.receipt = { logs: [createdLog(7n, POSTER.address, 100n * WEI, 999n)] };
    await expect(
      createAuthCaller(POSTER).bounties.create({ ...base, reward: 100, txHash: TX1 })
    ).rejects.toThrow(/this universe/);
    // A platform-wide escrow (0) is not one for this universe either.
    mem.receipt = { logs: [createdLog(7n, POSTER.address, 100n * WEI, 0n)] };
    await expect(
      createAuthCaller(POSTER).bounties.create({ ...base, reward: 100, txHash: TX1 })
    ).rejects.toThrow(/this universe/);
  });

  it('accepts the numeric mint id recorded on the universe', async () => {
    mem.store.set(`cinematicUniverses/${UNIVERSE}`, { onChainUniverseId: '42' });
    mem.receipt = { logs: [createdLog(7n, POSTER.address, 100n * WEI, 42n)] };
    const res = await createAuthCaller(POSTER).bounties.create({
      ...base,
      reward: 100,
      txHash: TX1,
    });
    expect(res.escrowVerified).toBe(true);
  });

  it('rejects an escrow posted by another wallet', async () => {
    mem.receipt = { logs: [createdLog(7n, ATTACKER.address, 100n * WEI)] };
    await expect(
      createAuthCaller(POSTER).bounties.create({ ...base, reward: 100, txHash: TX1 })
    ).rejects.toThrow(/BountyCreated/);
  });

  it('rejects an escrow smaller than the claimed reward', async () => {
    mem.receipt = { logs: [createdLog(7n, POSTER.address, 10n * WEI)] };
    await expect(
      createAuthCaller(POSTER).bounties.create({ ...base, reward: 100_000, txHash: TX1 })
    ).rejects.toThrow(/BountyCreated/);
  });

  it('rejects a BountyCreated log from a different contract', async () => {
    const log = createdLog(7n, POSTER.address, 100n * WEI);
    mem.receipt = { logs: [{ ...log, address: '0x' + 'ee'.repeat(20) }] };
    await expect(
      createAuthCaller(POSTER).bounties.create({ ...base, reward: 100, txHash: TX1 })
    ).rejects.toThrow(/BountyCreated/);
  });
});

describe('bounties.award on-chain settlement', () => {
  const escrowed = { escrowVerified: true, onChainBountyId: '7', chainId: 11155111 };

  it('requires the awardBounty tx for an escrowed bounty', async () => {
    seedBounty('b1', escrowed);
    seedSubmission('s1', 'b1');
    await expect(
      createAuthCaller(POSTER).bounties.award({ bountyId: 'b1', submissionId: 's1' })
    ).rejects.toThrow(/transaction hash/);
  });

  it('rejects a payout to someone other than the submitter', async () => {
    seedBounty('b1', escrowed);
    seedSubmission('s1', 'b1');
    mem.receipt = { logs: [claimedLog(7n, ATTACKER.address, 95n * WEI, 5n * WEI)] };
    await expect(
      createAuthCaller(POSTER).bounties.award({ bountyId: 'b1', submissionId: 's1', txHash: TX1 })
    ).rejects.toThrow(/BountyClaimed/);
    expect(mem.store.get('bounties/b1').status).toBe('open');
  });

  it('rejects a payout for a different on-chain bounty', async () => {
    seedBounty('b1', escrowed);
    seedSubmission('s1', 'b1');
    mem.receipt = { logs: [claimedLog(8n, WINNER, 95n * WEI, 5n * WEI)] };
    await expect(
      createAuthCaller(POSTER).bounties.award({ bountyId: 'b1', submissionId: 's1', txHash: TX1 })
    ).rejects.toThrow(/BountyClaimed/);
  });

  it('pays the winner but writes no canon when the poster does not run the universe', async () => {
    mem.store.set('cinematicUniverses/u1', { creator: 'someone-else' });
    seedBounty('b1', escrowed);
    seedSubmission('s1', 'b1');
    mem.receipt = { logs: [claimedLog(7n, WINNER, 95n * WEI, 5n * WEI)] };
    const res = await createAuthCaller(POSTER).bounties.award({
      bountyId: 'b1',
      submissionId: 's1',
      txHash: TX1,
    });
    expect(res.settlementVerified).toBe(true);
    expect(res.canonSubmissionId).toBeNull();
    expect(collection('canonSubmissions')).toHaveLength(0);
    expect(collection('contentDeals')).toHaveLength(1);
  });

  it('writes canon, registration and deal once, priced from the verified payout', async () => {
    mem.store.set('cinematicUniverses/u1', { creator: POSTER.uid });
    seedBounty('b1', escrowed);
    seedSubmission('s1', 'b1');
    mem.receipt = { logs: [claimedLog(7n, WINNER, 95n * WEI, 5n * WEI)] };
    const res = await createAuthCaller(POSTER).bounties.award({
      bountyId: 'b1',
      submissionId: 's1',
      txHash: TX1,
    });
    expect(res.settlementVerified).toBe(true);
    expect(res.canonSubmissionId).toBe('bounty-b1');
    expect(mem.store.get('contentDeals/bounty-b1').pricePaid).toBe((100n * WEI).toString());
    expect(collection('canonSubmissions')).toHaveLength(1);

    // A second award (new tx) is refused because the bounty is claimed.
    await expect(
      createAuthCaller(POSTER).bounties.award({ bountyId: 'b1', submissionId: 's1', txHash: TX2 })
    ).rejects.toThrow();
    expect(collection('contentDeals')).toHaveLength(1);
    expect(collection('contentRegistrations')).toHaveLength(1);
  });
});
