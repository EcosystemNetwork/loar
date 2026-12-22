/**
 * Cross-replica Solana wallet creation must keep the Firestore winner and
 * must not publish a walletLinks row for the losing orphan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../lib/firebase';

process.env.CIRCLE_API_KEY = 'TEST_API_KEY:abc:def';
process.env.CIRCLE_ENTITY_SECRET = 'secret';
process.env.CIRCLE_WALLET_SET_ID = 'ws-1';
process.env.SOLANA_RPC_URL = 'http://solana.test';
process.env.SOLANA_CLUSTER = 'devnet';

const createWalletsMock = vi.fn();
vi.mock('@circle-fin/developer-controlled-wallets', () => ({
  initiateDeveloperControlledWalletsClient: () => ({
    createWallets: (args: unknown) => createWalletsMock(args),
  }),
}));

const recordWalletLink = vi.fn();
vi.mock('../lib/wallet-bridge', () => ({
  recordWalletLink: (...args: unknown[]) => recordWalletLink(...args),
}));

describe('createUserSolanaWallet cross-replica race', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('returns the winner and skips recordWalletLink for the losing orphan', async () => {
    const winner = {
      walletId: 'sw-winner',
      address: 'Winner1111111111111111111111111111111111111',
      blockchain: 'SOL-DEVNET',
      cluster: 'devnet',
    };
    (db as any).collection = vi.fn().mockImplementation((name: string) => {
      if (name === 'circleSolanaWallets') {
        return {
          doc: () => ({
            get: vi.fn().mockImplementation(async () => {
              // createUserSolanaWallet does not pre-read; the first get is the
              // ALREADY_EXISTS re-read and must return the winner.
              return { exists: true, data: () => winner };
            }),
            create: vi.fn().mockImplementation(async () => {
              const err: any = new Error('ALREADY_EXISTS');
              err.code = 6;
              throw err;
            }),
          }),
        };
      }
      return {
        doc: () => ({
          get: vi.fn().mockResolvedValue({ exists: false, data: () => null }),
          create: vi.fn(),
        }),
      };
    });

    createWalletsMock.mockResolvedValue({
      data: {
        wallets: [
          {
            id: 'sw-loser',
            address: 'Loser11111111111111111111111111111111111111',
            blockchain: 'SOL-DEVNET',
          },
        ],
      },
    });

    const { createUserSolanaWallet } = await import('../lib/circle-solana');
    const result = await createUserSolanaWallet(
      '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
      'devnet'
    );
    expect(result.walletId).toBe('sw-winner');
    expect(result.address).toBe(winner.address);
    expect(recordWalletLink).not.toHaveBeenCalled();
  });

  it('records the wallet link only for the replica that won create()', async () => {
    const docs = new Map<string, any>();
    (db as any).collection = vi.fn().mockImplementation((name: string) => {
      if (name === 'circleSolanaWallets') {
        return {
          doc: (id: string) => ({
            get: vi.fn().mockImplementation(async () => ({
              exists: docs.has(id),
              data: () => docs.get(id),
            })),
            create: vi.fn().mockImplementation(async (val: any) => {
              if (docs.has(id)) {
                const err: any = new Error('ALREADY_EXISTS');
                err.code = 6;
                throw err;
              }
              docs.set(id, val);
            }),
          }),
        };
      }
      return { doc: () => ({ get: vi.fn().mockResolvedValue({ exists: false }) }) };
    });
    createWalletsMock.mockResolvedValue({
      data: {
        wallets: [
          {
            id: 'sw-first',
            address: 'First11111111111111111111111111111111111111',
            blockchain: 'SOL-DEVNET',
          },
        ],
      },
    });

    const { createUserSolanaWallet } = await import('../lib/circle-solana');
    const result = await createUserSolanaWallet(
      '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
      'devnet'
    );
    expect(result.walletId).toBe('sw-first');
    expect(recordWalletLink).toHaveBeenCalledWith({
      evmAddress: '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
      solanaAddress: 'First11111111111111111111111111111111111111',
      source: 'circle-provision',
    });
  });
});
