/**
 * Custodial Arc USDC ledger.
 *
 * `arc.pay` used to transfer USDC from the platform signer with no debit.
 * Payments now move only a balance this user has already deposited, and each
 * call is capped.
 */
import { formatUnits, parseUnits } from 'viem';
import { hasScope } from './apiKeys';

export const USDC_DECIMALS = 6;
/** Default per-call cap: 100 USDC. Override with ARC_PAY_MAX_USDC. */
const DEFAULT_MAX_USDC = '100';

export class ArcPayError extends Error {
  constructor(
    readonly code:
      | 'NON_POSITIVE'
      | 'EXCEEDS_CAP'
      | 'INSUFFICIENT_BALANCE'
      | 'FORBIDDEN'
      | 'LEDGER_UNAVAILABLE',
    message: string
  ) {
    super(message);
    this.name = 'ArcPayError';
  }
}

export function maxPayRaw(): bigint {
  const raw = process.env.ARC_PAY_MAX_USDC || DEFAULT_MAX_USDC;
  try {
    const parsed = parseUnits(raw, USDC_DECIMALS);
    if (parsed <= 0n) return parseUnits(DEFAULT_MAX_USDC, USDC_DECIMALS);
    return parsed;
  } catch {
    return parseUnits(DEFAULT_MAX_USDC, USDC_DECIMALS);
  }
}

export function parsePayAmount(amountUsdc: string): bigint {
  let amountRaw: bigint;
  try {
    amountRaw = parseUnits(amountUsdc, USDC_DECIMALS);
  } catch {
    throw new ArcPayError('NON_POSITIVE', 'amount must be positive');
  }
  if (amountRaw <= 0n) throw new ArcPayError('NON_POSITIVE', 'amount must be positive');
  const cap = maxPayRaw();
  if (amountRaw > cap) {
    throw new ArcPayError(
      'EXCEEDS_CAP',
      `amount exceeds per-call cap of ${formatUnits(cap, USDC_DECIMALS)} USDC`
    );
  }
  return amountRaw;
}

/** API keys need `arc.pay`. Session callers (no permission list) pass. */
export function assertArcPayPermission(perms: string[] | undefined | null): void {
  if (!hasScope(perms, 'arc.pay')) {
    throw new ArcPayError('FORBIDDEN', 'API key lacks required permission: arc.pay');
  }
}

export interface ArcBalanceStore {
  getBalanceRaw(uid: string): Promise<bigint>;
  /** Subtract `amount` only when the balance covers it. */
  debit(uid: string, amount: bigint): Promise<void>;
  credit(uid: string, amount: bigint): Promise<void>;
}

export interface ArcPaySendResult {
  txHash: string;
  amountRaw: string;
}

/**
 * Debit the caller, then send. A failed send is NOT credited back: the RPC
 * can throw after the node has already accepted the transaction, and a refund
 * would let the caller spend the same balance twice.
 * The send callback must not be invoked when the debit fails.
 */
export async function executeGuardedArcPay(args: {
  uid: string;
  amountUsdc: string;
  apiKeyPermissions?: string[] | null;
  store: ArcBalanceStore;
  send: () => Promise<ArcPaySendResult>;
}): Promise<ArcPaySendResult & { amountRaw: string }> {
  assertArcPayPermission(args.apiKeyPermissions);
  const amountRaw = parsePayAmount(args.amountUsdc);
  try {
    await args.store.debit(args.uid, amountRaw);
  } catch (err) {
    if (err instanceof ArcPayError) throw err;
    throw new ArcPayError(
      'LEDGER_UNAVAILABLE',
      err instanceof Error ? err.message : 'Arc ledger unavailable'
    );
  }
  const result = await args.send();
  return { ...result, amountRaw: amountRaw.toString() };
}

const TRANSFER_SELECTOR = 'a9059cbb';
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export interface DirectDepositTx {
  from: string;
  to: string | null;
  input: string;
}

export interface DirectDepositLog {
  address: string;
  topics: readonly string[];
  data: string;
}

/**
 * Amount of a direct ERC-20 `transfer` from `payer` to `payTo` on `usdc`.
 * Returns null for any other call, including transferWithAuthorization, a
 * transfer from someone else, or a router transaction that merely contains
 * a matching log. The credited amount is the calldata value, and only when
 * a Transfer log from that exact sender matches it — extra logs do not add.
 */
export function directUsdcDepositRaw(args: {
  tx: DirectDepositTx;
  logs: readonly DirectDepositLog[];
  payer: string;
  payTo: string;
  usdc: string;
}): bigint | null {
  const payer = args.payer.toLowerCase();
  const payTo = args.payTo.toLowerCase();
  const usdc = args.usdc.toLowerCase();
  if (!args.tx.to || args.tx.from.toLowerCase() !== payer || args.tx.to.toLowerCase() !== usdc) {
    return null;
  }
  const input = args.tx.input.toLowerCase().replace(/^0x/, '');
  if (!input.startsWith(TRANSFER_SELECTOR) || input.length !== 8 + 64 + 64) return null;
  const toAddr = `0x${input.slice(8 + 24, 8 + 64)}`;
  if (toAddr !== payTo) return null;
  let amount: bigint;
  try {
    amount = BigInt(`0x${input.slice(8 + 64)}`);
  } catch {
    return null;
  }
  if (amount <= 0n) return null;
  const fromTopic = `0x${payer.slice(2).padStart(64, '0')}`;
  const toTopic = `0x${payTo.slice(2).padStart(64, '0')}`;
  const matched = args.logs.some((log) => {
    if (log.address.toLowerCase() !== usdc) return false;
    if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) return false;
    if (log.topics[1]?.toLowerCase() !== fromTopic) return false;
    if (log.topics[2]?.toLowerCase() !== toTopic) return false;
    try {
      return BigInt(log.data) === amount;
    } catch {
      return false;
    }
  });
  return matched ? amount : null;
}
