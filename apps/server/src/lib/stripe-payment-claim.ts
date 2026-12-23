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
function alreadyUsedError(paymentIntentId: string, purpose: string): Error {
  return new Error(
    `PaymentIntent ${paymentIntentId} has already been used for "${purpose}". Each payment can only be claimed once.`
  );
}

/**
 * Historical redemptions wrote product-specific docs before
 * `claimedPaymentIntents` existed. Treat those as claims so an old personal
 * pack cannot be replayed into a universe pool (or the reverse).
 */
export async function readLegacyPaymentIntentRedemption(
  tx: Transaction,
  paymentIntentId: string
): Promise<{ purpose: string; callerUid: string } | null> {
  if (!db) throw new Error('Firebase is not configured');
  const fiatRef = db.collection('creditTransactions').doc(`fiat-${paymentIntentId}`);
  const gpuRef = db.collection('gpuLedger').doc(`topup:${paymentIntentId}`);
  const poolQuery = db
    .collection('universeCreditTransactions')
    .where('paymentRef', '==', paymentIntentId)
    .limit(1);
  const subQuery = db
    .collection('creditTransactions')
    .where('stripePaymentIntentId', '==', paymentIntentId)
    .limit(1);

  const [fiat, gpu, pool, sub] = await Promise.all([
    tx.get(fiatRef),
    tx.get(gpuRef),
    tx.get(poolQuery),
    tx.get(subQuery),
  ]);

  if (fiat?.exists) {
    const data = fiat.data() ?? {};
    return {
      purpose: `credits:${String(data.packageId ?? 'legacy')}`,
      callerUid: String(data.uid ?? ''),
    };
  }
  const poolDoc = Array.isArray(pool?.docs) ? pool.docs[0] : undefined;
  if (poolDoc) {
    const data = poolDoc.data() ?? {};
    return {
      purpose: `treasury:fund:${String(data.universeId ?? 'legacy')}`,
      callerUid: String(data.fundedByUid ?? ''),
    };
  }
  if (gpu?.exists) {
    const data = gpu.data() ?? {};
    return { purpose: 'gpu:topup', callerUid: String(data.uid ?? '') };
  }
  const subDoc = Array.isArray(sub?.docs) ? sub.docs[0] : undefined;
  if (subDoc) {
    const data = subDoc.data() ?? {};
    return {
      purpose: `subscription:${String(data.stripeSessionId ?? 'legacy')}`,
      callerUid: String(data.uid ?? ''),
    };
  }
  return null;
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
  if (snap.exists) {
    return paymentIntentClaimDecision(snap.data() ?? {}, params);
  }

  const legacy = await readLegacyPaymentIntentRedemption(tx, params.paymentIntentId);
  if (!legacy) return 'fresh';

  const samePersonalRetry =
    params.replay !== 'reject' &&
    params.purpose.startsWith('credits:') &&
    legacy.purpose.startsWith('credits:') &&
    legacy.callerUid === params.callerUid;
  if (samePersonalRetry) return 'idempotent';

  throw alreadyUsedError(params.paymentIntentId, legacy.purpose);
}

export function writePaymentIntentClaim(tx: Transaction, params: PaymentIntentClaimParams): void {
  tx.set(claimedPaymentIntentRef(params.paymentIntentId), {
    paymentIntentId: params.paymentIntentId,
    purpose: params.purpose,
    callerUid: params.callerUid,
    claimedAt: new Date(),
  });
}
