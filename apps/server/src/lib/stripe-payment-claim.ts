/**
 * Shared Stripe PaymentIntent claim — the card-payment analogue of `claimTxHash`.
 *
 * Personal credit packs (`creditTransactions/fiat-{pi}`) and universe pool
 * funding (`universeCreditTransactions/fund-{universeId}-{pi}`) used disjoint
 * dedup keys, so one succeeded PaymentIntent could be redeemed for personal
 * credits AND again into every universe pool the buyer admins. Every
 * PaymentIntent redemption writes `claimedPaymentIntents/{pi}` inside the
 * same Firestore transaction that grants value.
 */
import type { Transaction } from 'firebase-admin/firestore';
import { db } from './firebase';

export const CLAIMED_PAYMENT_INTENTS = 'claimedPaymentIntents';

export type PaymentIntentClaimReplay = 'allow' | 'reject';

export interface PaymentIntentClaimParams {
  paymentIntentId: string;
  purpose: string;
  callerUid: string;
  /** `reject` throws even when the same user retries the same purpose. */
  replay?: PaymentIntentClaimReplay;
}

export function claimedPaymentIntentRef(paymentIntentId: string) {
  if (!db) throw new Error('Firebase is not configured');
  if (!paymentIntentId || typeof paymentIntentId !== 'string') {
    throw new Error('Invalid PaymentIntent id');
  }
  return db.collection(CLAIMED_PAYMENT_INTENTS).doc(paymentIntentId);
}

export function paymentIntentClaimDecision(
  existing: { purpose?: unknown; callerUid?: unknown } | undefined,
  params: PaymentIntentClaimParams
): 'fresh' | 'idempotent' {
  if (!existing) return 'fresh';
  if (
    params.replay !== 'reject' &&
    existing.callerUid === params.callerUid &&
    existing.purpose === params.purpose
  ) {
    return 'idempotent';
  }
  throw new Error(
    `PaymentIntent ${params.paymentIntentId} has already been used for "${String(existing.purpose ?? 'unknown')}". Each payment can only be claimed once.`
  );
}

/**
 * Read the shared claim doc inside an open transaction. Callers MUST invoke
 * this with the other transaction reads (Firestore requires all reads before
 * writes) and then `writePaymentIntentClaim` if the decision is `fresh`.
 */
export async function readPaymentIntentClaim(
  tx: Transaction,
  params: PaymentIntentClaimParams
): Promise<'fresh' | 'idempotent'> {
  const snap = await tx.get(claimedPaymentIntentRef(params.paymentIntentId));
  return paymentIntentClaimDecision(snap.exists ? (snap.data() ?? {}) : undefined, params);
}

export function writePaymentIntentClaim(tx: Transaction, params: PaymentIntentClaimParams): void {
  tx.set(claimedPaymentIntentRef(params.paymentIntentId), {
    paymentIntentId: params.paymentIntentId,
    purpose: params.purpose,
    callerUid: params.callerUid,
    claimedAt: new Date(),
  });
}
