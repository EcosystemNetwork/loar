/**
 * Refund audit trail — logs failed credit refunds to Firestore for
 * operational recovery. When a refund fails (Firestore quota exceeded,
 * network partition, etc.), users lose credits silently. This audit
 * trail enables operators to detect and manually reconcile.
 *
 * Collection: `failedRefunds`
 */
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { db } from './firebase';

export interface GenerationFailureInput {
  userId: string;
  generationId: string;
  creditsCharged: number;
  failureReason: string;
  latencyMs: number;
}

export type GenerationFailureResult =
  | 'refunded'
  | 'already_refunded'
  | 'already_completed'
  | 'already_cancelled'
  | 'not_charged';

export async function finalizeGenerationFailure(
  firestore: Firestore,
  input: GenerationFailureInput
): Promise<GenerationFailureResult> {
  const generationRef = firestore.collection('videoGenerations').doc(input.generationId);

  let refundReservation: string | null = null;
  const outcome = await firestore.runTransaction(async (tx: Transaction) => {
    refundReservation = null; // transactions may retry
    const generationDoc = await tx.get(generationRef);
    if (!generationDoc.exists) throw new Error(`Generation ${input.generationId} not found`);

    const generation = generationDoc.data() ?? {};
    if (generation.creditsRefundedAt) return 'already_refunded' as const;
    if (generation.status === 'completed') return 'already_completed' as const;
    // A user cancel already settled this record — don't relabel it as a failure.
    if (generation.status === 'cancelled') return 'already_cancelled' as const;

    const completedAt = new Date();
    // Hybrid credits: only a job paid through services/credits has anything
    // to refund (its reservation). BYOK jobs were never charged.
    const reservationId = generation.creditReservationId as string | undefined;
    const paid = !!reservationId && generation.creditsPaid === true;
    tx.update(generationRef, {
      status: 'failed',
      failureReason: input.failureReason,
      latencyMs: input.latencyMs,
      completedAt,
      ...(paid ? { creditsRefundedAt: completedAt, creditsRefunded: true } : {}),
    });
    if (paid) refundReservation = reservationId;
    return paid ? ('refunded' as const) : ('not_charged' as const);
  });
  if (refundReservation) {
    // Idempotent and never throws; a failed refund lands in failedRefunds.
    const { cancel } = await import('../services/credits');
    await cancel(refundReservation, input.failureReason || 'generation_failed');
  }
  return outcome;
}

export interface FailedRefundEntry {
  userId: string;
  credits: number;
  source: string;
  generationId: string;
  error: string;
  resolved?: boolean;
  resolvedAt?: Date;
  resolvedBy?: string;
}

/**
 * Log a failed refund to the `failedRefunds` Firestore collection.
 * Best-effort — if this fails too, we log to console as last resort.
 */
export async function logFailedRefund(entry: FailedRefundEntry): Promise<void> {
  try {
    if (!db) {
      console.error('CRITICAL: Cannot log failed refund — db not configured:', entry);
      return;
    }
    await db.collection('failedRefunds').add({
      ...entry,
      resolved: false,
      createdAt: new Date(),
    });
    console.error(
      `REFUND AUDIT: Logged failed refund of ${entry.credits} credits for user ${entry.userId} from ${entry.source}`
    );
  } catch (auditErr) {
    // Last resort — console is the only option
    console.error('CRITICAL: Failed to log refund audit entry:', entry, auditErr);
  }
}
