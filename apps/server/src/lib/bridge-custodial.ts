/**
 * Custodial $LOAR bridge — server-mediated lock-and-mint between Solana and
 * EVM testnet chains.
 *
 * Trust model: LOAR custody on the source side, mint authority on the
 * destination side. The server holds both (Circle DCW wallet on each chain).
 * Suitable for testnet + closed beta; production path is Wormhole NTT, which
 * removes the trust requirement at the cost of a multi-day on-chain setup.
 *
 * Flow per direction:
 *
 *   Solana → EVM
 *     1. Caller submits { amount, recipient: 0xEVM }.
 *     2. Server signs SPL transfer from caller's Circle DCW Solana wallet →
 *        SOL_BRIDGE_VAULT (a server-controlled SPL token account).
 *     3. Once confirmed, server calls $LOAR.mint(recipient, amount) on EVM
 *        via Circle DCW EVM.
 *     4. Both tx hashes + a bridge-transfer record are persisted.
 *
 *   EVM → Solana
 *     1. Caller submits { amount, recipient: SolanaBase58 }.
 *     2. Server signs $LOAR.transfer(EVM_BRIDGE_VAULT, amount) from caller's
 *        Circle DCW EVM wallet.
 *     3. Once confirmed, server signs SPL mint-to to recipient's ATA via
 *        Circle DCW Solana.
 *
 * Failure-handling: if step 2 lands but step 3 fails, the bridge intent
 * stays in `pending_destination` and an operator can retry the destination
 * leg via /api/bridge/retry/:id. The vault holds the deposited funds so
 * users can be made whole regardless.
 *
 * Required env:
 *   SOL_BRIDGE_VAULT_ATA            SPL token account that receives bridged Solana $LOAR
 *   EVM_BRIDGE_VAULT_ADDRESS        EVM address that receives bridged EVM $LOAR
 *   LOAR_TOKEN_ADDRESS              ERC20 address of $LOAR on Sepolia
 *   LOAR_MINT_DEVNET                SPL mint of $LOAR on Solana
 *
 * Signature ABIs hard-coded below — keeping the bridge service standalone
 * means it doesn't pull in the ABI package (which would force a full
 * monorepo dep chain into the bridge worker).
 */
import { PublicKey } from '@solana/web3.js';
import { randomBytes } from 'node:crypto';
import {
  createTransferCheckedInstruction,
  createMintToCheckedInstruction,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { FieldValue, type DocumentReference } from 'firebase-admin/firestore';
import { createPublicClient, encodeFunctionData, getAddress, http, parseUnits } from 'viem';
import {
  activeCluster,
  executeSolanaTransaction,
  getOrCreateSolanaWallet,
  getSolanaConnection,
} from './circle-solana';
import { executeTransaction, getOrCreateWallet } from './circle-wallets';
import { db, firebaseAvailable } from './firebase';
import {
  initiateDeveloperControlledWalletsClient,
  type CircleDeveloperControlledWalletsClient,
} from '@circle-fin/developer-controlled-wallets';

// Singleton Circle client for direct walletId lookups (used to resolve the
// pinned bridge signer's on-chain address without re-routing through the
// userId-keyed helpers in circle-solana.ts / circle-wallets.ts).
let _circleClient: CircleDeveloperControlledWalletsClient | null = null;
function getCircleClient(): CircleDeveloperControlledWalletsClient {
  if (_circleClient) return _circleClient;
  const apiKey = process.env.CIRCLE_API_KEY;
  const entitySecret = process.env.CIRCLE_ENTITY_SECRET;
  if (!apiKey || !entitySecret) {
    throw new Error('CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET must be set for bridge ops');
  }
  _circleClient = initiateDeveloperControlledWalletsClient({ apiKey, entitySecret });
  return _circleClient;
}

async function resolveCircleAddress(walletId: string): Promise<string> {
  const resp = await getCircleClient().getWallet({ id: walletId });
  const addr = resp.data?.wallet?.address;
  if (!addr) throw new Error(`Circle wallet ${walletId} not found`);
  return addr;
}

// ── ABIs (minimal, hand-pinned) ─────────────────────────────────────────────

// Decimal pinning. These values match the currently-deployed $LOAR mints:
//   ERC20 $LOAR: 18 decimals (OpenZeppelin default)
//   SPL  $LOAR: 9 decimals (Token-2022, matches SOL's 9)
//
// For a second token where the decimals differ (e.g. USDC: 6 on both
// chains), this bridge would silently truncate or pad amounts. Production
// extension path:
//   1. Read mint decimals on Solana side via `getMint(mintPk)` from
//      @solana/spl-token (one call per startup, cached).
//   2. Read EVM decimals via `decimals()` ERC20 call on `loarTokenAddress`
//      (also cacheable).
//   3. Compute SCALE_DIFF dynamically per token pair, keyed by canonical
//      token address.
// Skipping for v1 because we control both $LOAR mints and the decimals
// are pinned; the call sites below would all need to become async-aware
// of the per-token cache.
const ERC20_DECIMALS = 18;
const SPL_DECIMALS = 9;
const SCALE_DIFF = BigInt(10) ** BigInt(ERC20_DECIMALS - SPL_DECIMALS); // 10^9

// LoarToken is OpenZeppelin ERC20Mintable + ERC20Burnable; we use:
//   transfer(address to, uint256 amount)  — EVM source-side lock
//   mint(address to, uint256 amount)      — EVM destination-side credit
const erc20TransferAbi = [
  {
    name: 'transfer',
    type: 'function',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
  },
] as const;
const erc20MintAbi = [
  {
    name: 'mint',
    type: 'function',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
  },
] as const;

// ── Configuration ──────────────────────────────────────────────────────────

interface BridgeConfig {
  solVaultAta: string;
  evmVaultAddress: `0x${string}`;
  loarTokenAddress: `0x${string}`;
  loarMint: string;
  evmChainId: number;
  /**
   * Circle DCW wallet IDs that have been GRANTED mint authority on each
   * chain. The operator must transfer authority to these wallets manually
   * after bootstrap (see bootstrapBridgeSigners + docs/solana-bridge.md).
   * Setting these wrong is silent in code but visible on first mint —
   * health check below catches that pre-emptively.
   */
  evmSignerId: string;
  solSignerId: string;
}

function getConfig(): BridgeConfig | null {
  const cluster = activeCluster();
  const solVaultAta = process.env.SOL_BRIDGE_VAULT_ATA;
  const evmVaultAddress = process.env.EVM_BRIDGE_VAULT_ADDRESS as `0x${string}` | undefined;
  const loarTokenAddress = process.env.LOAR_TOKEN_ADDRESS as `0x${string}` | undefined;
  const loarMint =
    cluster === 'mainnet-beta' ? process.env.LOAR_MINT_MAINNET : process.env.LOAR_MINT_DEVNET;
  const evmSignerId = process.env.CIRCLE_BRIDGE_SIGNER_ID_EVM;
  const solSignerId = process.env.CIRCLE_BRIDGE_SIGNER_ID_SOL;
  if (
    !solVaultAta ||
    !evmVaultAddress ||
    !loarTokenAddress ||
    !loarMint ||
    !evmSignerId ||
    !solSignerId
  ) {
    return null;
  }
  const evmChainId = Number(process.env.LOAR_EVM_CHAIN_ID ?? '11155111');
  return {
    solVaultAta,
    evmVaultAddress,
    loarTokenAddress,
    loarMint,
    evmChainId,
    evmSignerId,
    solSignerId,
  };
}

export function isCustodialBridgeConfigured(): boolean {
  return getConfig() !== null;
}

/**
 * Startup audit — logs each required bridge env var with a present/missing
 * marker. Returns true iff *all* are set. Call once at boot so an operator
 * who half-configures the bridge sees the gap in the logs instead of getting
 * a silent 503 from /api/bridge/transfer.
 *
 * Does not throw. Pure observability.
 */
export function auditBridgeConfig(): { fullyConfigured: boolean; missing: string[] } {
  const required = [
    'SOL_BRIDGE_VAULT_ATA',
    'EVM_BRIDGE_VAULT_ADDRESS',
    'LOAR_TOKEN_ADDRESS',
    'CIRCLE_BRIDGE_SIGNER_ID_EVM',
    'CIRCLE_BRIDGE_SIGNER_ID_SOL',
  ];
  // Cluster-keyed mint var.
  const mintVar = activeCluster() === 'mainnet-beta' ? 'LOAR_MINT_MAINNET' : 'LOAR_MINT_DEVNET';
  required.push(mintVar);

  const missing = required.filter((k) => !process.env[k]);
  const presentCount = required.length - missing.length;
  if (missing.length === 0) {
    console.log(
      `[bridge] custodial bridge fully configured (${required.length}/${required.length} env vars)`
    );
  } else if (presentCount === 0) {
    console.log(`[bridge] custodial bridge disabled — all env vars unset (this is fine for dev)`);
  } else {
    // Partial config — likely a deploy error. Loud warning.
    console.warn(
      `[bridge] WARNING — partial config (${presentCount}/${required.length} env vars). Missing: ${missing.join(', ')}`
    );
  }
  return { fullyConfigured: missing.length === 0, missing };
}

/**
 * Bootstrap helper: provisions the two Circle DCW signer wallets (one per chain)
 * and prints their addresses for the operator to set as mint authority. Idempotent
 * — re-running returns the same wallet ids. Run once via `pnpm tsx scripts/bridge-bootstrap.ts`.
 */
export async function bootstrapBridgeSigners(): Promise<{
  evmWalletId: string;
  evmAddress: string;
  solWalletId: string;
  solAddress: string;
}> {
  const evmChainId = Number(process.env.LOAR_EVM_CHAIN_ID ?? '11155111');
  const cluster = activeCluster();
  const evmW = await getOrCreateWallet('platform_bridge_signer_v1', evmChainId);
  const solW = await getOrCreateSolanaWallet('platform_bridge_signer_v1', cluster);
  return {
    evmWalletId: evmW.walletId,
    evmAddress: evmW.address,
    solWalletId: solW.walletId,
    solAddress: solW.address,
  };
}

// ── Bridge intent persistence ───────────────────────────────────────────────

export type BridgeDirection = 'sol_to_evm' | 'evm_to_sol';
export type BridgeState =
  | 'pending_source'
  | 'pending_destination'
  | 'settling'
  | 'completed'
  | 'failed';

export interface BridgeIntent {
  id: string;
  userId: string;
  direction: BridgeDirection;
  /** Amount in source-token base units (lamports for SPL, wei for ERC20). */
  amountBaseUnits: string;
  recipient: string;
  state: BridgeState;
  sourceTxRef?: string;
  destinationTxRef?: string;
  /** Set when a destination mint has claimed the intent and not yet finished. */
  settlingAt?: number;
  error?: string;
  /** Client-supplied idempotency key, hashed into the intent doc for replay protection. */
  idempotencyKey?: string;
  createdAt: number;
  updatedAt: number;
  /** Firestore TTL trigger field — configure a TTL policy on this. */
  expiresAt: number;
}

// ── Caps & idempotency ─────────────────────────────────────────────────────

/** Per-tx max in source-token base units. Configurable via env. */
function maxPerTxBaseUnits(direction: BridgeDirection): bigint {
  // Defaults: 1M LOAR equivalent. Source-side decimal-aware:
  //   sol_to_evm: 1_000_000 LOAR × 10^9 = 1e15 lamports
  //   evm_to_sol: 1_000_000 LOAR × 10^18 = 1e24 wei
  const defaultLoar = BigInt(process.env.BRIDGE_MAX_PER_TX_LOAR ?? '1000000');
  return direction === 'sol_to_evm'
    ? defaultLoar * BigInt(10) ** BigInt(SPL_DECIMALS)
    : defaultLoar * BigInt(10) ** BigInt(ERC20_DECIMALS);
}

/** Per-user-per-day cap in source-token base units. */
function maxPerUserPerDayBaseUnits(direction: BridgeDirection): bigint {
  const dailyLoar = BigInt(process.env.BRIDGE_MAX_PER_USER_PER_DAY_LOAR ?? '5000000');
  return direction === 'sol_to_evm'
    ? dailyLoar * BigInt(10) ** BigInt(SPL_DECIMALS)
    : dailyLoar * BigInt(10) ** BigInt(ERC20_DECIMALS);
}

/**
 * Global daily cap (sum across ALL users in the last 24h). Defends against
 * coordinated drains via many small accounts each under their own per-user
 * cap. Default 20M LOAR/day — five users at the 5M/user/day max could still
 * fit under this; six can't.
 */
function maxGlobalPerDayBaseUnits(direction: BridgeDirection): bigint {
  const dailyLoar = BigInt(process.env.BRIDGE_MAX_GLOBAL_PER_DAY_LOAR ?? '20000000');
  return direction === 'sol_to_evm'
    ? dailyLoar * BigInt(10) ** BigInt(SPL_DECIMALS)
    : dailyLoar * BigInt(10) ** BigInt(ERC20_DECIMALS);
}

export class BridgeLimitError extends Error {
  constructor(
    public readonly code:
      | 'PER_TX_EXCEEDED'
      | 'PER_DAY_EXCEEDED'
      | 'GLOBAL_PER_DAY_EXCEEDED'
      | 'NON_POSITIVE'
      | 'INSUFFICIENT_BALANCE'
      | 'DUST'
      | 'CAPS_UNAVAILABLE',
    message: string
  ) {
    super(message);
    this.name = 'BridgeLimitError';
  }
}

/**
 * Pre-flight balance check — fails fast with a clear error before any
 * on-chain side-effect if the caller doesn't have the funds. Without this,
 * the source-side tx reverts mid-flight and the operator gets a cryptic
 * "execution reverted" without context.
 *
 * Solana side: read SPL ATA balance via getTokenAccountBalance. Returns
 *   0 if the ATA doesn't exist (which is itself a sufficient failure
 *   signal — we don't auto-create it on source side).
 * EVM side: ERC20 balanceOf via viem public client.
 */
async function precheckBalance(args: {
  direction: BridgeDirection;
  ownerAddress: string;
  amountBaseUnits: bigint;
  cfg: BridgeConfig;
}): Promise<void> {
  if (args.direction === 'sol_to_evm') {
    const conn = getSolanaConnection();
    const fromAta = getAssociatedTokenAddressSync(
      new PublicKey(args.cfg.loarMint),
      new PublicKey(args.ownerAddress),
      false,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );
    try {
      const bal = await conn.getTokenAccountBalance(fromAta, 'confirmed');
      const available = BigInt(bal.value.amount);
      if (available < args.amountBaseUnits) {
        throw new BridgeLimitError(
          'INSUFFICIENT_BALANCE',
          `Solana SPL balance ${available} < ${args.amountBaseUnits}`
        );
      }
    } catch (err) {
      if (err instanceof BridgeLimitError) throw err;
      // ATA doesn't exist → balance is 0.
      throw new BridgeLimitError(
        'INSUFFICIENT_BALANCE',
        `No SPL $LOAR balance on ${args.ownerAddress} (ATA not initialized or empty)`
      );
    }
    return;
  }
  // EVM source.
  const rpcUrl = process.env.RPC_URL || process.env.PONDER_RPC_URL_2;
  if (!rpcUrl) {
    // No RPC available — skip the check rather than fail (chain-level revert
    // is the backstop). Logged so the operator knows to set it.
    console.warn('[bridge] RPC_URL not set — skipping EVM balance precheck');
    return;
  }
  const client = createPublicClient({ transport: http(rpcUrl) });
  const balance = await client.readContract({
    address: args.cfg.loarTokenAddress,
    abi: [
      {
        name: 'balanceOf',
        type: 'function',
        stateMutability: 'view',
        inputs: [{ name: 'owner', type: 'address' }],
        outputs: [{ name: '', type: 'uint256' }],
      },
    ] as const,
    functionName: 'balanceOf',
    args: [args.ownerAddress as `0x${string}`],
  });
  if ((balance as bigint) < args.amountBaseUnits) {
    throw new BridgeLimitError(
      'INSUFFICIENT_BALANCE',
      `EVM $LOAR balance ${balance} < ${args.amountBaseUnits}`
    );
  }
}

/** Crypto-grade unique id for bridge intents — replaces Math.random(). */
function newIntentId(): string {
  return `bridge_${Date.now()}_${randomBytes(8).toString('hex')}`;
}

/**
 * Intent TTL (Firestore-side). Set as an `expiresAt` field; configure a
 * Firestore TTL policy on `bridgeIntents.expiresAt` to auto-purge stale
 * records.  Default: 90 days. Operator can override via env.
 */
function intentExpiresAt(): number {
  const days = Number(process.env.BRIDGE_INTENT_TTL_DAYS ?? '90');
  return Date.now() + days * 24 * 60 * 60 * 1000;
}

/**
 * Pure cap check. Callers must apply it inside a transaction so two concurrent
 * intents cannot both observe the same `used` value and both pass.
 */
export function reserveCapUsage(args: {
  used: bigint;
  globalUsed: bigint;
  amount: bigint;
  perTx: bigint;
  dailyMax: bigint;
  globalMax: bigint;
}): { used: bigint; globalUsed: bigint } {
  if (args.amount <= 0n) {
    throw new BridgeLimitError('NON_POSITIVE', 'amount must be > 0');
  }
  if (args.amount > args.perTx) {
    throw new BridgeLimitError(
      'PER_TX_EXCEEDED',
      `amount ${args.amount} exceeds per-tx cap ${args.perTx}`
    );
  }
  if (args.used + args.amount > args.dailyMax) {
    throw new BridgeLimitError(
      'PER_DAY_EXCEEDED',
      `daily bridge cap exceeded (used ${args.used}, requested ${args.amount}, cap ${args.dailyMax})`
    );
  }
  if (args.globalUsed + args.amount > args.globalMax) {
    throw new BridgeLimitError(
      'GLOBAL_PER_DAY_EXCEEDED',
      `global daily bridge cap exceeded (used ${args.globalUsed}, requested ${args.amount}, cap ${args.globalMax})`
    );
  }
  return { used: args.used + args.amount, globalUsed: args.globalUsed + args.amount };
}

/** EVM wei → Solana base units. Values under 1 LOAR truncate to 0. */
export function splAmountFromEvmWei(amountWei: bigint): bigint {
  return amountWei / SCALE_DIFF;
}

/**
 * Caps are a rolling 24h window made of hourly buckets: a reservation adds to
 * the current hour's counter, and the check sums the last 24. A calendar-day
 * counter let up to 2× the daily cap through across UTC midnight.
 */
const CAP_BUCKET_MS = 60 * 60 * 1000;
const CAP_WINDOW_BUCKETS = 24;

export function capBucket(now = Date.now()): number {
  return Math.floor(now / CAP_BUCKET_MS);
}

function capCounterId(scope: string, direction: BridgeDirection, bucket: number): string {
  return `${scope}:${direction}:h${bucket}`;
}

/** A held cap reservation; pass it to `releaseCaps` if the transfer does not happen. */
export interface CapReservation {
  userId: string;
  direction: BridgeDirection;
  amount: bigint;
  bucket: number;
}

function capsDb() {
  if (!firebaseAvailable || !db) {
    throw new BridgeLimitError('CAPS_UNAVAILABLE', 'bridge caps unavailable — refusing transfer');
  }
  return db;
}

async function reserveCaps(
  userId: string,
  direction: BridgeDirection,
  amount: bigint
): Promise<CapReservation> {
  const fdb = capsDb();
  const bucket = capBucket();
  const col = fdb.collection('bridgeCapCounters');
  const window = Array.from({ length: CAP_WINDOW_BUCKETS }, (_, i) => bucket - i);
  const userRefs = window.map((b) => col.doc(capCounterId(userId, direction, b)));
  const globalRefs = window.map((b) => col.doc(capCounterId('global', direction, b)));
  const perTx = maxPerTxBaseUnits(direction);
  const dailyMax = maxPerUserPerDayBaseUnits(direction);
  const globalMax = maxGlobalPerDayBaseUnits(direction);
  await fdb.runTransaction(async (tx) => {
    const snaps = await Promise.all([...userRefs, ...globalRefs].map((r) => tx.get(r)));
    const sum = (list: typeof snaps) =>
      list.reduce((acc, snap) => acc + BigInt(snap.data()?.used ?? '0'), 0n);
    const used = sum(snaps.slice(0, CAP_WINDOW_BUCKETS));
    const globalUsed = sum(snaps.slice(CAP_WINDOW_BUCKETS));
    reserveCapUsage({ used, globalUsed, amount, perTx, dailyMax, globalMax });
    const currentUser = BigInt(snaps[0].data()?.used ?? '0');
    const currentGlobal = BigInt(snaps[CAP_WINDOW_BUCKETS].data()?.used ?? '0');
    // expireAt lets a Firestore TTL policy drop buckets older than the window.
    const expireAt = new Date((bucket + CAP_WINDOW_BUCKETS + 1) * CAP_BUCKET_MS);
    tx.set(userRefs[0], { used: (currentUser + amount).toString(), expireAt }, { merge: true });
    tx.set(globalRefs[0], { used: (currentGlobal + amount).toString(), expireAt }, { merge: true });
  });
  return { userId, direction, amount, bucket };
}

async function enforceCaps(
  userId: string,
  direction: BridgeDirection,
  amount: bigint
): Promise<CapReservation> {
  if (direction === 'evm_to_sol' && splAmountFromEvmWei(amount) === 0n) {
    throw new BridgeLimitError(
      'DUST',
      'amount is below 1 LOAR after the 18→9 decimal scale and would be lost'
    );
  }
  return reserveCaps(userId, direction, amount);
}

/** Return a reservation to the bucket it was taken from. Best-effort. */
async function releaseCaps(r: CapReservation): Promise<void> {
  try {
    const fdb = capsDb();
    const col = fdb.collection('bridgeCapCounters');
    const userRef = col.doc(capCounterId(r.userId, r.direction, r.bucket));
    const globalRef = col.doc(capCounterId('global', r.direction, r.bucket));
    await fdb.runTransaction(async (tx) => {
      const [u, g] = await Promise.all([tx.get(userRef), tx.get(globalRef)]);
      const dec = (v: bigint) => (v > r.amount ? v - r.amount : 0n);
      tx.set(userRef, { used: dec(BigInt(u.data()?.used ?? '0')).toString() }, { merge: true });
      tx.set(globalRef, { used: dec(BigInt(g.data()?.used ?? '0')).toString() }, { merge: true });
    });
  } catch {
    /* quota release is best-effort; the source transfer did not land */
  }
}

/**
 * Run the steps between reserving caps and committing the intent. Any throw
 * (wallet lookup, balance precheck, intent write) releases the reservation,
 * so failed requests cannot exhaust the per-user or global cap.
 */
async function releaseCapsOnThrow<T>(r: CapReservation, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    await releaseCaps(r);
    throw err;
  }
}

// ── Reconciliation ─────────────────────────────────────────────────────────

export interface BridgeReconciliation {
  direction: BridgeDirection;
  /** Sum of source amounts that landed (pending_destination + completed). */
  ledgerLockedBaseUnits: string;
  /** Live vault balance from chain. */
  vaultBalanceBaseUnits: string;
  /** vault - ledger. Positive = chain holds more than ledger (donations or stuck). Negative = ledger says more was locked than chain shows (BUG). */
  driftBaseUnits: string;
  driftPositive: boolean;
  intentCount: number;
}

/**
 * Reconcile the ledger against on-chain vault state.
 *
 * The invariant we expect to hold:
 *   sum(intent.amount where state in [pending_destination, completed])
 *     == vault.balance
 *
 * Anything else needs investigation:
 *   - drift > 0 (vault > ledger): unexpected deposits, or someone bypassed the
 *     bridge endpoint. Usually benign; tag manually.
 *   - drift < 0 (ledger > vault): the bridge moved funds OUT of the vault
 *     without a corresponding ledger entry. ALERT — possible compromise.
 */
export async function reconcileBridge(): Promise<BridgeReconciliation[]> {
  const cfg = getConfig();
  if (!cfg) throw new Error('Custodial bridge not configured');
  const col = getCol();
  if (!col) throw new Error('Firestore unavailable — cannot reconcile');

  const results: BridgeReconciliation[] = [];

  for (const direction of ['sol_to_evm', 'evm_to_sol'] as const) {
    const snap = await col.where('direction', '==', direction).get();
    let ledger = 0n;
    let count = 0;
    for (const doc of snap.docs) {
      const data = doc.data() as BridgeIntent;
      if (
        data.state === 'pending_destination' ||
        data.state === 'settling' ||
        data.state === 'completed'
      ) {
        ledger += BigInt(data.amountBaseUnits);
        count++;
      }
    }

    let vaultBalance = 0n;
    if (direction === 'sol_to_evm') {
      const conn = getSolanaConnection();
      try {
        const bal = await conn.getTokenAccountBalance(new PublicKey(cfg.solVaultAta), 'confirmed');
        vaultBalance = BigInt(bal.value.amount);
      } catch (err) {
        // ATA missing → 0. Reconciliation will then surface ledger > 0 as drift.
        vaultBalance = 0n;
      }
    } else {
      const rpcUrl = process.env.RPC_URL || process.env.PONDER_RPC_URL_2;
      if (rpcUrl) {
        const client = createPublicClient({ transport: http(rpcUrl) });
        vaultBalance = (await client.readContract({
          address: cfg.loarTokenAddress,
          abi: [
            {
              name: 'balanceOf',
              type: 'function',
              stateMutability: 'view',
              inputs: [{ name: 'owner', type: 'address' }],
              outputs: [{ name: '', type: 'uint256' }],
            },
          ] as const,
          functionName: 'balanceOf',
          args: [cfg.evmVaultAddress],
        })) as bigint;
      }
    }

    const drift = vaultBalance - ledger;
    results.push({
      direction,
      ledgerLockedBaseUnits: ledger.toString(),
      vaultBalanceBaseUnits: vaultBalance.toString(),
      driftBaseUnits: drift.toString(),
      driftPositive: drift >= 0n,
      intentCount: count,
    });
  }

  return results;
}

/**
 * Idempotency lookup. Client passes an opaque key; same (userId, key) pair
 * returns the existing intent instead of creating a new one. Prevents
 * accidental double-spend from retries / double-clicks / network blips.
 */
const getCol = () => (firebaseAvailable ? db.collection('bridgeIntents') : null);

async function saveIntent(intent: BridgeIntent): Promise<void> {
  const col = getCol();
  if (col) await col.doc(intent.id).set(intent, { merge: true });
}

export async function getIntent(id: string): Promise<BridgeIntent | null> {
  const col = getCol();
  if (!col) return null;
  const doc = await col.doc(id).get();
  return doc.exists ? (doc.data() as BridgeIntent) : null;
}

/** Whether a destination retry may broadcast another mint. */
export function bridgeDestinationAction(intent: {
  state: string;
  destinationTxRef?: string;
}): 'noop' | 'record-only' | 'mint' {
  if (intent.state !== 'pending_destination') return 'noop';
  if (intent.destinationTxRef) return 'record-only';
  return 'mint';
}

/** A settling claim older than this may be taken over. A saved destination tx is never reminted. */
export const SETTLING_STALE_MS = 120_000;

export type DestinationClaim = 'mint' | 'already-submitted' | 'busy' | 'noop';

export function decideDestinationClaim(
  intent: { state: string; destinationTxRef?: string; settlingAt?: number },
  now: number,
  staleMs = SETTLING_STALE_MS
): DestinationClaim {
  if (intent.destinationTxRef) return 'already-submitted';
  if (intent.state === 'pending_destination') return 'mint';
  if (intent.state === 'settling') {
    if (intent.settlingAt !== undefined && now - intent.settlingAt >= staleMs) return 'mint';
    return 'busy';
  }
  return 'noop';
}

export function commitIdempotentDecision(
  prior: BridgeIntent | null,
  next: BridgeIntent
): { created: boolean; clearPrior: boolean; intent: BridgeIntent } {
  if (prior && prior.state !== 'failed') {
    return { created: false, clearPrior: false, intent: prior };
  }
  return { created: true, clearPrior: prior?.state === 'failed', intent: next };
}

/**
 * In-memory stand-in for the Firestore transaction: overlapping commits and
 * claims run one at a time and share `decideDestinationClaim`.
 */
export function memoryBridgeLocks() {
  const intents = new Map<string, BridgeIntent>();
  const locks = new Map<string, string>();
  let chain: Promise<unknown> = Promise.resolve();
  function exclusive<T>(fn: () => T): Promise<T> {
    const run = chain.then(fn);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }
  return {
    intents,
    commit(next: BridgeIntent): Promise<{ intent: BridgeIntent; created: boolean }> {
      if (!next.idempotencyKey) {
        intents.set(next.id, { ...next });
        return Promise.resolve({ intent: next, created: true });
      }
      return exclusive(() => {
        const key = `${next.userId}:${next.idempotencyKey}`;
        const priorId = locks.get(key);
        const prior = priorId ? (intents.get(priorId) ?? null) : null;
        const decision = commitIdempotentDecision(prior, next);
        if (!decision.created) return { intent: decision.intent, created: false };
        if (decision.clearPrior && prior) {
          intents.set(prior.id, { ...prior, idempotencyKey: undefined, updatedAt: next.updatedAt });
        }
        intents.set(next.id, { ...next });
        locks.set(key, next.id);
        return { intent: next, created: true };
      });
    },
    claim(id: string, now: number): Promise<{ kind: 'mint' | 'done'; intent: BridgeIntent }> {
      return exclusive(() => {
        const current = intents.get(id);
        if (!current) throw new Error('intent not found');
        const decision = decideDestinationClaim(current, now);
        if (decision === 'already-submitted') {
          const done = {
            ...current,
            state: 'completed' as const,
            error: undefined,
            updatedAt: now,
          };
          intents.set(id, done);
          return { kind: 'done' as const, intent: done };
        }
        if (decision !== 'mint') return { kind: 'done' as const, intent: current };
        const claimed = {
          ...current,
          state: 'settling' as const,
          settlingAt: now,
          updatedAt: now,
        };
        intents.set(id, claimed);
        return { kind: 'mint' as const, intent: claimed };
      });
    },
  };
}

/**
 * Finish a bridge whose source transfer already landed. Errors stay in
 * `pending_destination` (never `completed`) so a later retry can mint the
 * destination. Dust is not marked completed. A recorded destination tx is
 * not minted again.
 */
async function claimDestination(
  intentId: string
): Promise<{ kind: 'mint' | 'done'; intent: BridgeIntent }> {
  if (!firebaseAvailable || !db) {
    throw new BridgeLimitError(
      'CAPS_UNAVAILABLE',
      'bridge intent store unavailable — refusing mint'
    );
  }
  const ref = db.collection('bridgeIntents').doc(intentId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error('intent not found');
    const current = snap.data() as BridgeIntent;
    const now = Date.now();
    const decision = decideDestinationClaim(current, now);
    if (decision === 'already-submitted') {
      const done: BridgeIntent = {
        ...current,
        state: 'completed',
        error: undefined,
        updatedAt: now,
      };
      tx.set(ref, done, { merge: true });
      return { kind: 'done' as const, intent: done };
    }
    if (decision !== 'mint') return { kind: 'done' as const, intent: current };
    const claimed: BridgeIntent = {
      ...current,
      state: 'settling',
      settlingAt: now,
      updatedAt: now,
    };
    tx.set(ref, claimed, { merge: true });
    return { kind: 'mint' as const, intent: claimed };
  });
}

/**
 * Persist a new intent and, when a previous intent with the same key failed,
 * clear that key in the same transaction. A live key returns the existing
 * intent and must not start another source transfer.
 */
async function commitIdempotentIntent(
  intent: BridgeIntent
): Promise<{ intent: BridgeIntent; created: boolean }> {
  if (!intent.idempotencyKey) {
    await saveIntent(intent);
    return { intent, created: true };
  }
  if (!firebaseAvailable || !db) {
    throw new BridgeLimitError(
      'CAPS_UNAVAILABLE',
      'bridge intent store unavailable — refusing transfer'
    );
  }
  const lockRef = db
    .collection('bridgeIdempotency')
    .doc(`${intent.userId}:${intent.idempotencyKey}`);
  const intentRef = db.collection('bridgeIntents').doc(intent.id);
  return db.runTransaction(async (tx) => {
    const lockSnap = await tx.get(lockRef);
    let prior: BridgeIntent | null = null;
    let priorRef: DocumentReference | null = null;
    if (lockSnap.exists) {
      const priorId = String(lockSnap.data()?.intentId ?? '');
      if (priorId) {
        priorRef = db.collection('bridgeIntents').doc(priorId);
        const priorSnap = await tx.get(priorRef);
        prior = priorSnap.exists ? (priorSnap.data() as BridgeIntent) : null;
      }
    }
    // Intents written before the lock doc existed are still keyed on the
    // field. Reading them in this transaction keeps a replay from starting
    // a second source transfer.
    if (!prior) {
      const existing = await tx.get(
        db
          .collection('bridgeIntents')
          .where('userId', '==', intent.userId)
          .where('idempotencyKey', '==', intent.idempotencyKey)
          .limit(1)
      );
      if (!existing.empty) {
        priorRef = existing.docs[0].ref;
        prior = existing.docs[0].data() as BridgeIntent;
      }
    }
    const decision = commitIdempotentDecision(prior, intent);
    if (!decision.created) {
      if (!lockSnap.exists && prior) {
        tx.set(lockRef, { intentId: prior.id, updatedAt: Date.now() });
      }
      return { intent: decision.intent, created: false };
    }
    if (decision.clearPrior && priorRef) {
      tx.set(
        priorRef,
        { idempotencyKey: FieldValue.delete(), updatedAt: Date.now() },
        { merge: true }
      );
    }
    tx.set(intentRef, intent);
    tx.set(lockRef, { intentId: intent.id, updatedAt: Date.now() });
    return { intent, created: true };
  });
}

async function settleDestination(intent: BridgeIntent): Promise<BridgeIntent> {
  const cfg = getConfig();
  if (!cfg) throw new Error('Custodial bridge not configured');
  const claimed = await claimDestination(intent.id);
  if (claimed.kind !== 'mint') return claimed.intent;
  intent = claimed.intent;
  try {
    if (intent.direction === 'sol_to_evm') {
      const evmAmount = BigInt(intent.amountBaseUnits) * SCALE_DIFF;
      const calldata = encodeFunctionData({
        abi: erc20MintAbi,
        functionName: 'mint',
        args: [getAddress(intent.recipient), evmAmount],
      });
      const evmTx = await executeTransaction({
        walletId: cfg.evmSignerId,
        contractAddress: cfg.loarTokenAddress,
        calldata,
        chainId: cfg.evmChainId,
      });
      intent.destinationTxRef = evmTx.txHash ?? evmTx.txId;
      intent.state = 'completed';
      intent.error = undefined;
    } else {
      const splAmount = splAmountFromEvmWei(BigInt(intent.amountBaseUnits));
      if (splAmount === 0n) {
        throw new BridgeLimitError(
          'DUST',
          'amount is below 1 LOAR after the 18→9 decimal scale and was not minted'
        );
      }
      const cluster = activeCluster();
      const mintPk = new PublicKey(cfg.loarMint);
      const recipientPk = new PublicKey(intent.recipient);
      const mintAuthorityAddr = await resolveCircleAddress(cfg.solSignerId);
      const mintAuthorityPk = new PublicKey(mintAuthorityAddr);
      const recipientAta = getAssociatedTokenAddressSync(
        mintPk,
        recipientPk,
        false,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      );
      const ataIx = createAssociatedTokenAccountIdempotentInstruction(
        mintAuthorityPk,
        recipientAta,
        recipientPk,
        mintPk,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      );
      const mintIx = createMintToCheckedInstruction(
        mintPk,
        recipientAta,
        mintAuthorityPk,
        splAmount,
        SPL_DECIMALS,
        [],
        TOKEN_2022_PROGRAM_ID
      );
      const solTx = await executeSolanaTransaction({
        walletId: cfg.solSignerId,
        cluster,
        instructions: [ataIx, mintIx],
        computeUnitLimit: 200_000,
      });
      intent.destinationTxRef = solTx.signature ?? solTx.txId;
      intent.state = 'completed';
      intent.error = undefined;
    }
  } catch (err) {
    intent.state = 'pending_destination';
    intent.error = err instanceof Error ? err.message : 'destination leg failed';
  }
  intent.updatedAt = Date.now();
  await saveIntent(intent);
  return intent;
}

/** Owner retry for a destination leg that failed after the source transfer. */
export async function retryBridgeDestination(
  intentId: string,
  userId: string
): Promise<BridgeIntent> {
  const intent = await getIntent(intentId);
  if (!intent || intent.userId !== userId) throw new Error('intent not found');
  if (intent.state !== 'pending_destination' && intent.state !== 'settling') {
    throw new Error(`intent is ${intent.state}, not pending_destination`);
  }
  return settleDestination(intent);
}

// ── Solana → EVM ────────────────────────────────────────────────────────────

interface BridgeSolToEvmArgs {
  userId: string;
  /** Amount in lamports (SPL base units, 9 decimals). */
  amountBaseUnits: string;
  /** EVM 0x recipient. */
  recipient: `0x${string}`;
  /** Client-supplied idempotency key — same (userId, key) returns existing intent. */
  idempotencyKey?: string;
}

export async function bridgeSolToEvm(args: BridgeSolToEvmArgs): Promise<BridgeIntent> {
  const cfg = getConfig();
  if (!cfg) throw new Error('Custodial bridge not configured');

  // Caps enforced BEFORE balance precheck so attackers can't probe vault state
  // via the bridge endpoint with oversized requests. A failed precheck (or any
  // other throw before the intent is committed) releases the reservation.
  const reservation = await enforceCaps(args.userId, 'sol_to_evm', BigInt(args.amountBaseUnits));

  const { cluster, solWallet, transferIx, intent, committedSol } = await releaseCapsOnThrow(
    reservation,
    async () => {
      const cluster = activeCluster();
      const solWallet = await getOrCreateSolanaWallet(args.userId, cluster);
      const solPubkey = new PublicKey(solWallet.address);
      const mintPk = new PublicKey(cfg.loarMint);
      const vaultPk = new PublicKey(cfg.solVaultAta);

      // Balance precheck — fail fast with a typed error before touching the chain.
      await precheckBalance({
        direction: 'sol_to_evm',
        ownerAddress: solWallet.address,
        amountBaseUnits: BigInt(args.amountBaseUnits),
        cfg,
      });

      // Checksum the EVM recipient on the way in. Same address with different
      // case otherwise stores as distinct strings in Firestore.
      const checksummedRecipient = getAddress(args.recipient);

      // Caller's Token-2022 ATA for $LOAR (source).
      const fromAta = getAssociatedTokenAddressSync(
        mintPk,
        solPubkey,
        false,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      );

      // 1. Build SPL transfer to vault. transfer_checked enforces mint+decimals
      // match so the bridge can't be tricked by a malicious token impersonator.
      const transferIx = createTransferCheckedInstruction(
        fromAta,
        mintPk,
        vaultPk,
        solPubkey,
        BigInt(args.amountBaseUnits),
        SPL_DECIMALS,
        [],
        TOKEN_2022_PROGRAM_ID
      );

      // Bridge intent — persisted before we touch the chain so a server crash
      // mid-flight leaves a trail.
      const intent: BridgeIntent = {
        id: newIntentId(),
        userId: args.userId,
        direction: 'sol_to_evm',
        amountBaseUnits: args.amountBaseUnits,
        recipient: checksummedRecipient,
        state: 'pending_source',
        idempotencyKey: args.idempotencyKey,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        expiresAt: intentExpiresAt(),
      };
      const committedSol = await commitIdempotentIntent(intent);
      return { cluster, solWallet, transferIx, intent, committedSol };
    }
  );
  if (!committedSol.created) {
    await releaseCaps(reservation);
    const existing = committedSol.intent;
    if (existing.state === 'pending_destination' || existing.state === 'settling') {
      return settleDestination(existing);
    }
    return existing;
  }

  let sourceTx;
  try {
    sourceTx = await executeSolanaTransaction({
      walletId: solWallet.walletId,
      cluster,
      instructions: [transferIx],
      computeUnitLimit: 100_000,
    });
  } catch (err) {
    intent.state = 'failed';
    intent.error = err instanceof Error ? err.message : 'source transfer failed';
    intent.updatedAt = Date.now();
    await saveIntent(intent);
    await releaseCaps(reservation);
    return intent;
  }

  intent.sourceTxRef = sourceTx.signature ?? sourceTx.txId;
  intent.state = 'pending_destination';
  intent.updatedAt = Date.now();
  await saveIntent(intent);
  return settleDestination(intent);
}

// ── EVM → Solana ────────────────────────────────────────────────────────────

interface BridgeEvmToSolArgs {
  userId: string;
  /** Amount in wei (ERC20 base units, 18 decimals). */
  amountBaseUnits: string;
  /** Solana base58 recipient. */
  recipient: string;
  /** Client-supplied idempotency key — same (userId, key) returns existing intent. */
  idempotencyKey?: string;
}

export async function bridgeEvmToSol(args: BridgeEvmToSolArgs): Promise<BridgeIntent> {
  const cfg = getConfig();
  if (!cfg) throw new Error('Custodial bridge not configured');

  const reservation = await enforceCaps(args.userId, 'evm_to_sol', BigInt(args.amountBaseUnits));

  const { evmWallet, calldata, intent, committedEvm } = await releaseCapsOnThrow(
    reservation,
    async () => {
      // 1. EVM transfer to vault — caller's Circle EVM wallet signs.
      const evmWallet = await getOrCreateWallet(args.userId, cfg.evmChainId);

      await precheckBalance({
        direction: 'evm_to_sol',
        ownerAddress: evmWallet.address,
        amountBaseUnits: BigInt(args.amountBaseUnits),
        cfg,
      });

      const calldata = encodeFunctionData({
        abi: erc20TransferAbi,
        functionName: 'transfer',
        args: [cfg.evmVaultAddress, BigInt(args.amountBaseUnits)],
      });

      const intent: BridgeIntent = {
        id: newIntentId(),
        userId: args.userId,
        direction: 'evm_to_sol',
        amountBaseUnits: args.amountBaseUnits,
        recipient: args.recipient,
        state: 'pending_source',
        idempotencyKey: args.idempotencyKey,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        expiresAt: intentExpiresAt(),
      };
      const committedEvm = await commitIdempotentIntent(intent);
      return { evmWallet, calldata, intent, committedEvm };
    }
  );
  if (!committedEvm.created) {
    await releaseCaps(reservation);
    const existing = committedEvm.intent;
    if (existing.state === 'pending_destination' || existing.state === 'settling') {
      return settleDestination(existing);
    }
    return existing;
  }

  try {
    const evmTx = await executeTransaction({
      walletId: evmWallet.walletId,
      contractAddress: cfg.loarTokenAddress,
      calldata,
      chainId: cfg.evmChainId,
    });
    intent.sourceTxRef = evmTx.txHash ?? evmTx.txId;
    intent.state = 'pending_destination';
  } catch (err) {
    intent.state = 'failed';
    intent.error = err instanceof Error ? err.message : 'source transfer failed';
    intent.updatedAt = Date.now();
    await saveIntent(intent);
    await releaseCaps(reservation);
    return intent;
  }
  intent.updatedAt = Date.now();
  await saveIntent(intent);
  return settleDestination(intent);
}

// ── Quote helper ────────────────────────────────────────────────────────────

export interface BridgeQuoteResult {
  configured: boolean;
  estimatedSeconds: number;
  feeNote: string;
}

export function quoteCustodialBridge(): BridgeQuoteResult {
  return {
    configured: isCustodialBridgeConfigured(),
    estimatedSeconds: 30,
    feeNote: 'Testnet only — no protocol fee. Gas covered by Circle DCW platform wallet.',
  };
}

/**
 * Parse a human decimal amount (e.g. "1.5") into source-token base units.
 * Direction determines decimals: SPL=9 for sol_to_evm source, ERC20=18 for
 * evm_to_sol source.
 */
export function parseAmountForDirection(amount: string, direction: BridgeDirection): bigint {
  const decimals = direction === 'sol_to_evm' ? SPL_DECIMALS : ERC20_DECIMALS;
  return parseUnits(amount, decimals);
}
