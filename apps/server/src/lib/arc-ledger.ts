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
 * Debit the caller, then send. A failed send is credited back.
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
  try {
    const result = await args.send();
    return { ...result, amountRaw: amountRaw.toString() };
  } catch (err) {
    await args.store.credit(args.uid, amountRaw).catch(() => {
      /* refund failure is logged by the caller; the debit already happened */
    });
    throw err;
  }
}
