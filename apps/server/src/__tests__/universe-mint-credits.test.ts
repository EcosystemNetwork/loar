/**
 * Mint credits can reach a personal balance, so only a mint with a verified
 * mainnet fee earns them. Free testnet, Solana and unproven mints get none.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, parseAbi } from 'viem';

const { getSuccessfulTx, writes, db } = vi.hoisted(() => {
  const writes: Array<{ collection: string; data: any }> = [];
  const db = {
    collection: (collection: string) => ({
      doc: () => ({
        collection,
        get: async () => ({ exists: false, data: () => undefined }),
        set: async (data: any) => void writes.push({ collection, data }),
      }),
    }),
    runTransaction: async (fn: any) =>
      fn({
        get: async () => ({ exists: false, data: () => undefined }),
        set: (ref: any, data: any) => void writes.push({ collection: ref.collection, data }),
      }),
  };
  return { getSuccessfulTx: vi.fn(), writes, db };
});
vi.mock('../services/tx-verify', () => ({ getSuccessfulTx }));
vi.mock('../lib/firebase', () => ({ db, firebaseAvailable: true }));
vi.mock('../lib/analytics', () => ({ captureServerEvent: vi.fn() }));

const { paidMintFeeWei } = await import('../routers/universes/mint-fee');
const { createUniverse } = await import('../routers/universes/universes.handlers');

const ABI = parseAbi([
  'event UniverseCreated(address universe, address creator)',
  'event UniverseLpSeed(uint256 indexed universeId, address indexed creator, uint256 amount)',
]);
const MANAGER = `0x${'aa'.repeat(20)}`;
const CREATOR = `0x${'11'.repeat(20)}` as const;
const UNIVERSE = `0x${'22'.repeat(20)}` as const;
const HASH = `0x${'ab'.repeat(32)}`;
const FEE = 50_000_000_000_000_000n;
const managers = { '1': MANAGER };

const created = (universe: `0x${string}` = UNIVERSE, address = MANAGER) => ({
  address,
  topics: encodeEventTopics({ abi: ABI, eventName: 'UniverseCreated' }),
  data: encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [universe, CREATOR]),
});
const seed = (amount = FEE, address = MANAGER) => ({
  address,
  topics: encodeEventTopics({
    abi: ABI,
    eventName: 'UniverseLpSeed',
    args: { universeId: 1n, creator: CREATOR },
  }),
  data: encodeAbiParameters([{ type: 'uint256' }], [amount]),
});
const mockLogs = (...logs: any[]) => getSuccessfulTx.mockResolvedValue({ receipt: { logs } });
const query = { address: UNIVERSE, chainId: 1, mintTxHash: HASH };

beforeEach(() => {
  getSuccessfulTx.mockReset();
  writes.length = 0;
});

describe('paidMintFeeWei', () => {
  it('returns the fee paid for this universe on mainnet', async () => {
    mockLogs(created(), seed());
    await expect(paidMintFeeWei(query, managers)).resolves.toBe(FEE);
    expect(getSuccessfulTx).toHaveBeenCalledWith(HASH, 1);
  });

  it.each([
    ['Sepolia', { ...query, chainId: 11155111 }],
    ['no chain id', { ...query, chainId: undefined }],
    ['no tx hash', { ...query, mintTxHash: undefined }],
    ['Solana', { ...query, chainNamespace: 'solana' as const }],
  ])('returns 0 without a lookup: %s', async (_name, q) => {
    await expect(paidMintFeeWei(q, managers)).resolves.toBe(0n);
    expect(getSuccessfulTx).not.toHaveBeenCalled();
  });

  it('returns 0 when no mainnet manager is deployed', async () => {
    await expect(paidMintFeeWei(query, {})).resolves.toBe(0n);
  });

  it.each([
    ['a zero fee', [created(), seed(0n)]],
    ['another universe', [created(`0x${'33'.repeat(20)}`), seed()]],
    ['a fee event from another contract', [created(), seed(FEE, `0x${'bb'.repeat(20)}`)]],
    ['a batched mint', [created(), seed(), created(`0x${'33'.repeat(20)}`), seed()]],
  ])('returns 0 for %s', async (_name, logs) => {
    mockLogs(...logs);
    await expect(paidMintFeeWei(query, managers)).resolves.toBe(0n);
  });
});

describe('createUniverse', () => {
  it.each([
    ['Sepolia', { chainId: 11155111 }],
    ['Solana devnet', { chainNamespace: 'solana' as const, solanaCluster: 'devnet' as const }],
  ])('creates a %s universe with no credits', async (_name, chain) => {
    const result = await createUniverse({
      address: UNIVERSE,
      creator: CREATOR,
      tokenAddress: UNIVERSE,
      governanceAddress: UNIVERSE,
      imageUrl: 'https://example.com/a.png',
      description: 'test',
      mintTxHash: HASH,
      ...chain,
    });
    expect(result.mintCreditsAwarded).toBe(0);
    expect(result.seedingErrors).toBeUndefined();
    const touched = writes.map((w) => w.collection);
    expect(touched).toContain('cinematicUniverses');
    expect(touched).not.toContain('universeCredits');
    expect(touched).not.toContain('universeCreditTransactions');
  });
});
