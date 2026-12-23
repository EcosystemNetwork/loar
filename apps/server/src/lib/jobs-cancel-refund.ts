/**
 * Atomic job cancel + credit refund.
 *
 * `jobs.cancel` previously read `creditsRefunded`, incremented the user
 * balance, and wrote the flag in separate steps. Concurrent cancels could
 * credit the same refund more than once. This helper does the status flip,
 * refund flag, and balance increment in one Firestore transaction.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';

export const JOB_CANCEL_TERMINAL = new Set(['completed', 'failed', 'cancelled']);

export interface CancelJobRefundInput {
  collection: string;
  jobId: string;
  userId: string;
  kind: string;
  reason?: string | null;
  /**
   * Refund `creditsCharged` from the job doc to the user's balance. Default
   * true. Pass false when credits are refunded elsewhere (hybrid credits
   * refunds through the credit reservation, and BYOK jobs record a
   * `creditsCharged` estimate they never paid).
   */
  refundBalance?: boolean;
}

export interface CancelJobRefundResult {
  refunded: number;
  alreadyTerminal: boolean;
  status: string;
}

export async function cancelJobWithRefund(
  firestore: Firestore,
  input: CancelJobRefundInput
): Promise<CancelJobRefundResult> {
  const jobRef = firestore.collection(input.collection).doc(input.jobId);
  const creditsRef = firestore.collection('userCredits').doc(input.userId);

  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(jobRef);
    if (!snap.exists) {
      throw new Error('Job not found');
    }
    const data = (snap.data() ?? {}) as Record<string, unknown>;
    const status = typeof data.status === 'string' ? data.status : 'queued';
    if (JOB_CANCEL_TERMINAL.has(status)) {
      return { refunded: 0, alreadyTerminal: true, status };
    }

    const quotedCredits = Number(
      (input.kind === 'studio' ? data.totalCreditsCharged : data.creditsCharged) ?? 0
    );
    // Video generations persist `actualDebited` so a clamped debit cannot be
    // refunded in full. Legacy video records without that field refund 0
    // rather than the quote, which could mint credits. Other job kinds keep
    // the quoted charge.
    const creditsToRefund =
      typeof data.actualDebited === 'number' && Number.isFinite(data.actualDebited)
        ? Math.max(0, data.actualDebited)
        : input.kind === 'video'
          ? 0
          : quotedCredits;
    const alreadyRefunded = data.creditsRefunded === true;
    let refunded = 0;

    if (input.refundBalance !== false && creditsToRefund > 0 && !alreadyRefunded) {
      const creditsSnap = await tx.get(creditsRef);
      if (creditsSnap.exists) {
        tx.update(creditsRef, {
          balance: FieldValue.increment(creditsToRefund),
          totalSpent: FieldValue.increment(-creditsToRefund),
          updatedAt: new Date(),
        });
      } else {
        tx.set(creditsRef, {
          uid: input.userId,
          balance: creditsToRefund,
          totalSpent: 0,
          updatedAt: new Date(),
        });
      }
      refunded = creditsToRefund;
    }

    tx.update(jobRef, {
      status: 'cancelled',
      cancelledAt: new Date(),
      cancelReason: input.reason ?? null,
      creditsRefunded: refunded > 0 ? true : alreadyRefunded,
      completedAt: new Date(),
    });

    return { refunded, alreadyTerminal: false, status: 'cancelled' };
  });
}
