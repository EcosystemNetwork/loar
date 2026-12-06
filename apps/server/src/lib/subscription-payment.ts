/**
 * Decide whether a subscribe call paid for the tier it is about to grant.
 * The route looks up the receipt; this function is the check, so tests
 * don't need a chain.
 */
import { parseEther } from 'viem';

export type SubscriptionTier = 'FREE' | 'BASIC' | 'PREMIUM' | 'VIP';

/**
 * Tier prices are stored as ETH (the editor saves "0.005" and the dialog
 * pays parseEther of that). A 12+ digit integer is already wei, so an older
 * row written in wei still verifies.
 */
export function tierPriceToWei(raw: string): bigint {
  const price = raw.trim();
  if (!price || price === '0') return 0n;
  if (/^\d{12,}$/.test(price)) return BigInt(price);
  if (!/^\d+(\.\d+)?$/.test(price)) {
    throw new Error('Tier price is not a valid ETH amount');
  }
  return parseEther(price);
}

export interface SubscriptionPaymentInput {
  tier: SubscriptionTier;
  months: number;
  /** Tier price in wei. Ignored for FREE. */
  pricePerMonthWei: bigint;
  txHash: string;
  /** Caller-supplied amount. Never used as the credited value. */
  amount: string;
  receiptStatus?: string | null;
  txTo?: string | null;
  txFrom?: string | null;
  txValueWei?: bigint | null;
  treasury?: string | null;
  payer?: string | null;
}

export function assertSubscriptionPayment(input: SubscriptionPaymentInput): { grossWei: bigint } {
  if (input.tier === 'FREE') {
    if (input.txHash !== 'free') {
      throw new Error('Free tiers do not take a payment transaction');
    }
    if (input.amount !== '0') {
      throw new Error('Free tiers cannot declare a payment amount');
    }
    return { grossWei: 0n };
  }

  if (!/^0x[0-9a-fA-F]{64}$/.test(input.txHash)) {
    throw new Error('A paid subscription requires the treasury payment transaction hash');
  }
  if (input.receiptStatus !== 'success') {
    throw new Error('Subscription payment was not confirmed');
  }
  const treasury = (input.treasury ?? '').toLowerCase();
  if (!treasury || treasury === '0x' || !treasury.startsWith('0x')) {
    throw new Error('TREASURY_ADDRESS is not configured');
  }
  const to = (input.txTo ?? '').toLowerCase();
  if (to !== treasury) {
    throw new Error('Subscription payment was not sent to the treasury');
  }
  if (input.pricePerMonthWei <= 0n) {
    throw new Error('This tier has no price configured');
  }
  if (!Number.isInteger(input.months) || input.months < 1 || input.months > 12) {
    throw new Error('Subscription length must be 1 to 12 months');
  }
  const expected = input.pricePerMonthWei * BigInt(input.months);
  const paid = input.txValueWei ?? 0n;
  if (paid !== expected) {
    throw new Error('Subscription payment does not match the tier price');
  }
  if (input.payer && input.txFrom && input.txFrom.toLowerCase() !== input.payer.toLowerCase()) {
    throw new Error('Subscription payment sender does not match the subscriber');
  }
  return { grossWei: paid };
}
