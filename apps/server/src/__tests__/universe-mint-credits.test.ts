/**
 * Universes come with no credits on any chain, mainnet included. Credits only
 * come from plans and credit packs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const { createUniverse } = await import('../routers/universes/universes.handlers');

const CREATOR = `0x${'11'.repeat(20)}`;
const UNIVERSE = `0x${'22'.repeat(20)}`;
const HASH = `0x${'ab'.repeat(32)}`;

beforeEach(() => {
  getSuccessfulTx.mockReset();
  writes.length = 0;
});

describe('createUniverse', () => {
  it.each([
    ['mainnet', { chainId: 1 }],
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
