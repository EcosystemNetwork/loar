/**
 * Bridge caps: a request that fails before the transfer (balance precheck,
 * wallet lookup) must not consume per-user or global quota, and the window
 * must be a rolling 24h, not a UTC calendar day.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = vi.hoisted(() => new Map<string, Record<string, any>>());
const tokenBalance = vi.hoisted(() => ({ amount: '0' }));

vi.mock('../lib/firebase', () => {
  const ref = (path: string) => ({
    path,
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    set: async (d: any, o?: any) =>
      void store.set(path, o?.merge ? { ...store.get(path), ...d } : d),
  });
  return {
    firebaseAvailable: true,
    db: {
      collection: (col: string) => ({ doc: (id: string) => ref(`${col}/${id}`) }),
      runTransaction: async (fn: any) =>
        fn({
          get: (r: any) => r.get(),
          set: (r: any, d: any, o?: any) => r.set(d, o),
        }),
    },
  };
});

vi.mock('../lib/circle-solana', async () => ({
  activeCluster: () => 'devnet',
  executeSolanaTransaction: vi.fn(async () => {
    throw new Error('should not be reached');
  }),
  getOrCreateSolanaWallet: vi.fn(async () => ({
    walletId: 'w',
    address: (await import('@solana/web3.js')).Keypair.generate().publicKey.toBase58(),
  })),
  getSolanaConnection: () => ({
    getTokenAccountBalance: async () => ({ value: { amount: tokenBalance.amount } }),
  }),
}));

vi.mock('../lib/circle-wallets', () => ({
  executeTransaction: vi.fn(),
  getOrCreateWallet: vi.fn(async () => {
    throw new Error('wallet service down');
  }),
}));

const env = { ...process.env };
beforeEach(() => {
  store.clear();
  Object.assign(process.env, {
    SOL_BRIDGE_VAULT_ATA: '11111111111111111111111111111113',
    EVM_BRIDGE_VAULT_ADDRESS: '0x1111111111111111111111111111111111111111',
    LOAR_TOKEN_ADDRESS: '0x2222222222222222222222222222222222222222',
    LOAR_MINT_DEVNET: 'So11111111111111111111111111111111111111112',
    CIRCLE_BRIDGE_SIGNER_ID_EVM: 'e',
    CIRCLE_BRIDGE_SIGNER_ID_SOL: 's',
  });
});
afterEach(() => {
  process.env = { ...env };
  vi.useRealTimers();
});

const ONE_M_LAMPORTS = (1_000_000n * 10n ** 9n).toString();

function counters() {
  return [...store.entries()].filter(([k]) => k.startsWith('bridgeCapCounters/'));
}

describe('bridge caps', () => {
  it('a failed balance precheck leaves user and global counters unchanged', async () => {
    const { bridgeSolToEvm } = await import('../lib/bridge-custodial');
    tokenBalance.amount = '0';
    for (let i = 0; i < 25; i++) {
      await expect(
        bridgeSolToEvm({
          userId: `zero-balance-${i % 4}`,
          amountBaseUnits: ONE_M_LAMPORTS,
          recipient: '0x3333333333333333333333333333333333333333',
        })
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' });
    }
    // 25 × 1M would exceed the 20M global cap if quota leaked.
    for (const [, v] of counters()) expect(v.used).toBe('0');
  });

  it('a wallet lookup failure releases the reservation', async () => {
    const { bridgeEvmToSol } = await import('../lib/bridge-custodial');
    await expect(
      bridgeEvmToSol({
        userId: 'u1',
        amountBaseUnits: (10n ** 24n).toString(),
        recipient: 'AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9',
      })
    ).rejects.toThrow(/wallet service down/);
    for (const [, v] of counters()) expect(v.used).toBe('0');
  });

  it('counts usage over a rolling 24h window, not a calendar day', async () => {
    const { capBucket } = await import('../lib/bridge-custodial');
    vi.useFakeTimers();
    // 23:30 UTC: 1M used just before midnight.
    vi.setSystemTime(new Date('2026-12-17T23:30:00Z'));
    const before = capBucket();
    store.set(`bridgeCapCounters/global:sol_to_evm:h${before}`, {
      used: (20_000_000n * 10n ** 9n).toString(),
    });
    // 00:10 UTC next day: a calendar-day counter would reset; the window must not.
    vi.setSystemTime(new Date('2026-12-18T00:10:00Z'));
    tokenBalance.amount = ONE_M_LAMPORTS;
    const { bridgeSolToEvm } = await import('../lib/bridge-custodial');
    await expect(
      bridgeSolToEvm({
        userId: 'u2',
        amountBaseUnits: ONE_M_LAMPORTS,
        recipient: '0x3333333333333333333333333333333333333333',
      })
    ).rejects.toMatchObject({ code: 'GLOBAL_PER_DAY_EXCEEDED' });
  });
});
