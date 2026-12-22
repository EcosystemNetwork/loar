/**
 * Custodial bridge finality: SENT / timeouts stay in-flight, retries reconcile
 * persisted Circle ids and Solana signatures, and cap quota is not released
 * until a source transfer is verified failed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair } from '@solana/web3.js';
import { createPublicClient } from 'viem';

const store = vi.hoisted(() => new Map<string, Record<string, any>>());
const tokenBalance = vi.hoisted(() => ({ amount: (10n ** 18n).toString() }));
const executeTransaction = vi.hoisted(() => vi.fn());
const getTransactionStatus = vi.hoisted(() => vi.fn());
const executeSolanaTransaction = vi.hoisted(() => vi.fn());
const getSolanaTransactionStatus = vi.hoisted(() => vi.fn());
const receiptStatus = vi.hoisted(() => ({
  value: 'success' as 'success' | 'reverted' | 'missing',
}));
const keys = vi.hoisted(() => ({
  userSol: '',
  vaultAta: '',
  mint: '',
  destSol: '',
  mintAuthority: '',
}));

vi.mock('../lib/firebase', () => {
  const ref = (path: string) => ({
    path,
    id: path.split('/').pop(),
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    set: async (d: any, o?: any) => {
      const next = o?.merge ? { ...(store.get(path) ?? {}), ...d } : { ...d };
      for (const [k, v] of Object.entries(next)) {
        if (v && typeof v === 'object' && (v as any).methodName === 'FieldValue.delete') {
          delete next[k];
        }
      }
      store.set(path, next);
    },
    create: async (d: any) => {
      if (store.has(path)) {
        const err: any = new Error('ALREADY_EXISTS');
        err.code = 6;
        throw err;
      }
      store.set(path, d);
    },
  });
  const collection = (col: string) => ({
    doc: (id: string) => ref(`${col}/${id}`),
    where: () => ({
      where: () => ({
        limit: () => ({
          get: async () => ({ empty: true, docs: [] }),
        }),
      }),
      limit: () => ({
        get: async () => ({ empty: true, docs: [] }),
      }),
    }),
  });
  return {
    firebaseAvailable: true,
    db: {
      collection,
      runTransaction: (() => {
        let chain: Promise<unknown> = Promise.resolve();
        return (fn: any) => {
          const run = chain.then(() =>
            fn({
              get: (r: any) => r.get(),
              set: (r: any, d: any, o?: any) => r.set(d, o),
            })
          );
          chain = run.then(
            () => undefined,
            () => undefined
          );
          return run;
        };
      })(),
    },
  };
});

vi.mock('../lib/circle-solana', async () => ({
  activeCluster: () => 'devnet',
  executeSolanaTransaction: (...args: unknown[]) => executeSolanaTransaction(...args),
  getOrCreateSolanaWallet: vi.fn(async () => ({
    walletId: 'sol-user',
    address: keys.userSol,
  })),
  getSolanaConnection: () => ({
    getTokenAccountBalance: async () => ({ value: { amount: tokenBalance.amount } }),
  }),
  getSolanaTransactionStatus: (...args: unknown[]) => getSolanaTransactionStatus(...args),
}));

vi.mock('../lib/circle-wallets', () => ({
  executeTransaction: (...args: unknown[]) => executeTransaction(...args),
  getTransactionStatus: (...args: unknown[]) => getTransactionStatus(...args),
  getOrCreateWallet: vi.fn(async () => ({
    walletId: 'evm-user',
    address: '0x4444444444444444444444444444444444444444',
    blockchain: 'ETH-SEPOLIA',
  })),
}));

vi.mock('@circle-fin/developer-controlled-wallets', () => ({
  initiateDeveloperControlledWalletsClient: () => ({
    getWallet: async () => ({
      data: { wallet: { address: keys.mintAuthority } },
    }),
  }),
}));

const EVM_HASH = '0x' + 'ab'.repeat(32);
const DEST_HASH = '0x' + 'cd'.repeat(32);
const SOL_SIG = '5'.repeat(88);
const DEST_SIG = '6'.repeat(88);

const env = { ...process.env };

function counters() {
  return [...store.entries()].filter(([k]) => k.startsWith('bridgeCapCounters/'));
}

function intentDocs() {
  return [...store.entries()].filter(([k]) => k.startsWith('bridgeIntents/')).map(([, v]) => v);
}

beforeEach(() => {
  store.clear();
  keys.userSol = Keypair.generate().publicKey.toBase58();
  keys.vaultAta = Keypair.generate().publicKey.toBase58();
  keys.mint = Keypair.generate().publicKey.toBase58();
  keys.destSol = Keypair.generate().publicKey.toBase58();
  keys.mintAuthority = Keypair.generate().publicKey.toBase58();
  executeTransaction.mockReset();
  getTransactionStatus.mockReset();
  executeSolanaTransaction.mockReset();
  getSolanaTransactionStatus.mockReset();
  receiptStatus.value = 'success';
  tokenBalance.amount = (10n ** 18n).toString();
  Object.assign(process.env, {
    SOL_BRIDGE_VAULT_ATA: keys.vaultAta,
    EVM_BRIDGE_VAULT_ADDRESS: '0x1111111111111111111111111111111111111111',
    LOAR_TOKEN_ADDRESS: '0x2222222222222222222222222222222222222222',
    LOAR_MINT_DEVNET: keys.mint,
    CIRCLE_BRIDGE_SIGNER_ID_EVM: 'e',
    CIRCLE_BRIDGE_SIGNER_ID_SOL: 's',
    RPC_URL: 'http://evm.test',
    SOLANA_CLUSTER: 'devnet',
    CIRCLE_API_KEY: 'TEST_API_KEY:abc:def',
    CIRCLE_ENTITY_SECRET: 'secret',
  });
  vi.mocked(createPublicClient).mockReturnValue({
    getTransactionReceipt: vi.fn(async () => {
      if (receiptStatus.value === 'missing') throw new Error('not found');
      return { status: receiptStatus.value };
    }),
    readContract: vi.fn(async () => BigInt(tokenBalance.amount)),
  } as any);

  getTransactionStatus.mockImplementation(async (txId: string) => ({
    txId,
    state: 'CONFIRMED',
    txHash: txId === 'src-circle' ? EVM_HASH : DEST_HASH,
  }));
  getSolanaTransactionStatus.mockImplementation(async (signature: string) => ({
    txId: signature,
    signature,
    state: 'COMPLETE',
  }));
});

afterEach(() => {
  process.env = { ...env };
});

async function loadBridge() {
  return import('../lib/bridge-custodial');
}

describe('bridgeCircleIdempotencyKey', () => {
  it('is deterministic and Circle-safe', async () => {
    const { bridgeCircleIdempotencyKey } = await loadBridge();
    const a = bridgeCircleIdempotencyKey('bridge_1', 'source');
    const b = bridgeCircleIdempotencyKey('bridge_1', 'source');
    const c = bridgeCircleIdempotencyKey('bridge_1', 'destination');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
  });
});

describe('evm → sol finality', () => {
  it('does not mint when the source lock is only SENT', async () => {
    receiptStatus.value = 'missing';
    executeTransaction.mockImplementation(async (req: any) => {
      await req.onAccepted?.({ txId: 'src-circle' });
      return { txId: 'src-circle', txHash: EVM_HASH, state: 'SENT' };
    });
    getTransactionStatus.mockResolvedValue({
      txId: 'src-circle',
      state: 'SENT',
      txHash: EVM_HASH,
    });

    const { bridgeEvmToSol } = await loadBridge();
    const intent = await bridgeEvmToSol({
      userId: 'u-sent',
      amountBaseUnits: (10n ** 18n).toString(),
      recipient: keys.destSol,
    });

    expect(intent.state).toBe('pending_source');
    expect(intent.sourceCircleTxId).toBe('src-circle');
    expect(executeSolanaTransaction).not.toHaveBeenCalled();
    expect(executeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.any(String),
        onAccepted: expect.any(Function),
      })
    );
    for (const [, v] of counters()) expect(v.used).not.toBe('0');
  });

  it('keeps caps reserved when Circle times out after accept', async () => {
    executeTransaction.mockImplementation(async (req: any) => {
      await req.onAccepted?.({ txId: 'src-circle' });
      throw new Error('Transaction still SENT after timeout');
    });
    getTransactionStatus.mockResolvedValue({
      txId: 'src-circle',
      state: 'SENT',
      txHash: EVM_HASH,
    });
    receiptStatus.value = 'missing';

    const { bridgeEvmToSol } = await loadBridge();
    const intent = await bridgeEvmToSol({
      userId: 'u-timeout',
      amountBaseUnits: (10n ** 18n).toString(),
      recipient: keys.destSol,
      idempotencyKey: 'timeout-key-1',
    });
    expect(intent.state).toBe('pending_source');
    expect(intent.sourceCircleTxId).toBe('src-circle');
    for (const [, v] of counters()) expect(v.used).not.toBe('0');

    const replay = await bridgeEvmToSol({
      userId: 'u-timeout',
      amountBaseUnits: (10n ** 18n).toString(),
      recipient: keys.destSol,
      idempotencyKey: 'timeout-key-1',
    });
    expect(replay.id).toBe(intent.id);
    expect(replay.state).toBe('pending_source');
    // Replay must not start a second source lock.
    expect(executeTransaction).toHaveBeenCalledTimes(1);
  });

  it('does not complete when the destination mint is SENT', async () => {
    executeTransaction.mockImplementation(async (req: any) => {
      await req.onAccepted?.({ txId: 'src-circle' });
      return { txId: 'src-circle', txHash: EVM_HASH, state: 'CONFIRMED' };
    });
    getTransactionStatus.mockResolvedValue({
      txId: 'src-circle',
      state: 'CONFIRMED',
      txHash: EVM_HASH,
    });
    receiptStatus.value = 'success';

    const { bridgeEvmToSol } = await loadBridge();
    executeSolanaTransaction.mockImplementation(async (req: any) => {
      await req.onBroadcast?.({ txId: DEST_SIG, signature: DEST_SIG });
      return { txId: DEST_SIG, signature: DEST_SIG, state: 'SENT' };
    });
    getSolanaTransactionStatus.mockResolvedValue({
      txId: DEST_SIG,
      signature: DEST_SIG,
      state: 'PROCESSING',
    });

    const intent = await bridgeEvmToSol({
      userId: 'u-dest-sent',
      amountBaseUnits: (10n ** 18n).toString(),
      recipient: keys.destSol,
    });
    expect(intent.state).toBe('pending_destination');
    expect(intent.destinationTxRef).toBe(DEST_SIG);
    expect(executeSolanaTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ onBroadcast: expect.any(Function) })
    );
  });

  it('reconciles a persisted destination signature on retry instead of reminting', async () => {
    const { retryBridgeDestination } = await loadBridge();
    store.set('bridgeIntents/bridge_retry', {
      id: 'bridge_retry',
      userId: 'u-retry',
      direction: 'evm_to_sol',
      amountBaseUnits: (10n ** 18n).toString(),
      recipient: keys.destSol,
      state: 'settling',
      settlingAt: Date.now() - 180_000,
      destinationTxRef: DEST_SIG,
      sourceTxRef: EVM_HASH,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      expiresAt: Date.now() + 1000,
    });
    getSolanaTransactionStatus.mockResolvedValue({
      txId: DEST_SIG,
      signature: DEST_SIG,
      state: 'COMPLETE',
    });

    const intent = await retryBridgeDestination('bridge_retry', 'u-retry');
    expect(intent.state).toBe('completed');
    expect(executeSolanaTransaction).not.toHaveBeenCalled();
  });

  it('does not remint on stale settling takeover while the destination tx is in flight', async () => {
    const { retryBridgeDestination } = await loadBridge();
    store.set('bridgeIntents/bridge_stale', {
      id: 'bridge_stale',
      userId: 'u-stale',
      direction: 'evm_to_sol',
      amountBaseUnits: (10n ** 18n).toString(),
      recipient: keys.destSol,
      state: 'settling',
      settlingAt: Date.now() - 180_000,
      destinationTxRef: DEST_SIG,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      expiresAt: Date.now() + 1000,
    });
    getSolanaTransactionStatus.mockResolvedValue({
      txId: DEST_SIG,
      signature: DEST_SIG,
      state: 'PROCESSING',
    });

    const intent = await retryBridgeDestination('bridge_stale', 'u-stale');
    expect(intent.state).not.toBe('completed');
    expect(executeSolanaTransaction).not.toHaveBeenCalled();
  });

  it('releases source-failure caps only once across concurrent retries', async () => {
    const { retryBridgeDestination, capBucket } = await loadBridge();
    const amount = 10n ** 18n;
    const bucket = capBucket();
    const used = (amount * 3n).toString();
    store.set(`bridgeCapCounters/u-capfail:evm_to_sol:h${bucket}`, { used });
    store.set(`bridgeCapCounters/global:evm_to_sol:h${bucket}`, { used });
    store.set('bridgeIntents/bridge_capfail', {
      id: 'bridge_capfail',
      userId: 'u-capfail',
      direction: 'evm_to_sol',
      amountBaseUnits: amount.toString(),
      recipient: keys.destSol,
      state: 'pending_source',
      sourceCircleTxId: 'src-circle',
      sourceTxRef: EVM_HASH,
      capBucket: bucket,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      expiresAt: Date.now() + 1000,
    });
    getTransactionStatus.mockResolvedValue({
      txId: 'src-circle',
      state: 'FAILED',
      txHash: EVM_HASH,
    });

    const [a, b] = await Promise.all([
      retryBridgeDestination('bridge_capfail', 'u-capfail'),
      retryBridgeDestination('bridge_capfail', 'u-capfail'),
    ]);
    expect(a.state).toBe('failed');
    expect(b.state).toBe('failed');
    expect(store.get(`bridgeCapCounters/u-capfail:evm_to_sol:h${bucket}`)?.used).toBe(
      (amount * 2n).toString()
    );
    expect(store.get(`bridgeCapCounters/global:evm_to_sol:h${bucket}`)?.used).toBe(
      (amount * 2n).toString()
    );
  });
});

describe('sol → evm finality', () => {
  beforeEach(() => {
    tokenBalance.amount = (10n ** 9n).toString();
  });

  it('persists the source signature before confirm and does not fail caps on timeout', async () => {
    executeSolanaTransaction.mockImplementation(async (req: any) => {
      await req.onBroadcast?.({ txId: SOL_SIG, signature: SOL_SIG });
      throw new Error(`Solana tx ${SOL_SIG} failed to confirm: timeout`);
    });
    getSolanaTransactionStatus.mockResolvedValue({
      txId: SOL_SIG,
      signature: SOL_SIG,
      state: 'PROCESSING',
    });

    const { bridgeSolToEvm } = await loadBridge();
    const intent = await bridgeSolToEvm({
      userId: 'u-sol-timeout',
      amountBaseUnits: (10n ** 9n).toString(),
      recipient: '0x3333333333333333333333333333333333333333',
      idempotencyKey: 'sol-timeout-1',
    });
    expect(intent.state).toBe('pending_source');
    expect(intent.sourceTxRef).toBe(SOL_SIG);
    expect(executeTransaction).not.toHaveBeenCalled();
    for (const [, v] of counters()) expect(v.used).not.toBe('0');

    const replay = await bridgeSolToEvm({
      userId: 'u-sol-timeout',
      amountBaseUnits: (10n ** 9n).toString(),
      recipient: '0x3333333333333333333333333333333333333333',
      idempotencyKey: 'sol-timeout-1',
    });
    expect(replay.id).toBe(intent.id);
    expect(executeSolanaTransaction).toHaveBeenCalledTimes(1);
  });

  it('does not complete an EVM mint that is only SENT', async () => {
    executeSolanaTransaction.mockImplementation(async (req: any) => {
      await req.onBroadcast?.({ txId: SOL_SIG, signature: SOL_SIG });
      return { txId: SOL_SIG, signature: SOL_SIG, state: 'COMPLETE' };
    });
    executeTransaction.mockImplementation(async (req: any) => {
      await req.onAccepted?.({ txId: 'dst-circle' });
      return { txId: 'dst-circle', txHash: DEST_HASH, state: 'SENT' };
    });
    getTransactionStatus.mockResolvedValue({
      txId: 'dst-circle',
      state: 'SENT',
      txHash: DEST_HASH,
    });
    receiptStatus.value = 'missing';

    const { bridgeSolToEvm } = await loadBridge();
    const intent = await bridgeSolToEvm({
      userId: 'u-mint-sent',
      amountBaseUnits: (10n ** 9n).toString(),
      recipient: '0x3333333333333333333333333333333333333333',
    });
    expect(intent.state).toBe('pending_destination');
    expect(intent.destinationCircleTxId).toBe('dst-circle');
    expect(intent.state).not.toBe('completed');
  });

  it('mints only after source and destination receipts succeed', async () => {
    executeSolanaTransaction.mockImplementation(async (req: any) => {
      await req.onBroadcast?.({ txId: SOL_SIG, signature: SOL_SIG });
      return { txId: SOL_SIG, signature: SOL_SIG, state: 'COMPLETE' };
    });
    executeTransaction.mockImplementation(async (req: any) => {
      await req.onAccepted?.({ txId: 'dst-circle' });
      return { txId: 'dst-circle', txHash: DEST_HASH, state: 'CONFIRMED' };
    });
    getTransactionStatus.mockResolvedValue({
      txId: 'dst-circle',
      state: 'CONFIRMED',
      txHash: DEST_HASH,
    });
    receiptStatus.value = 'success';

    const { bridgeSolToEvm } = await loadBridge();
    const intent = await bridgeSolToEvm({
      userId: 'u-happy',
      amountBaseUnits: (10n ** 9n).toString(),
      recipient: '0x3333333333333333333333333333333333333333',
    });
    expect(intent.state).toBe('completed');
    expect(intent.destinationTxRef).toBe(DEST_HASH);
    expect(intentDocs().some((d) => d.state === 'completed')).toBe(true);
  });
});
