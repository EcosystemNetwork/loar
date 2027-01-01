/**
 * `reconcile()` / `cancel()`: phase 2 of a credit charge.
 *
 * Both ignore BYOK reservations (`byok_` ids): nothing was charged.
 *
 * reconcile(id, actual):
 *   - actual <= reserved: refunds the difference,
 *   - actual >  reserved: debits the overrun if the balance covers it,
 *     otherwise marks the reservation `overrun_blocked` (the work is already
 *     done, so LOAR absorbs the difference and the row is left for ops).
 *   Idempotent: a reservation already settled returns `already_reconciled`.
 *
 * cancel(id): full refund for failed or cancelled jobs. Never throws: a failed
 * refund is written to `failedRefunds` for an operator to settle.
 */
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { db } from '../../lib/firebase';
import { logFailedRefund } from '../../lib/refund-audit';
import { balanceOf, debitPatch, holdPatch, refundPatch, spendDay, userSpentToday } from './funds';
import { isPaidReservationId } from './reserve';
import {
  ReservationNotFoundError,
  type CreditReservation,
  type ReconcileInput,
  type ReconcileResult,
} from './types';

function isTerminal(status: string): boolean {
  return status === 'reconciled' || status === 'cancelled' || status === 'overrun_blocked';
}

/**
 * User fields after returning `credits` of a reservation: paid credits first,
 * since the job used the free ones first. Also takes them back out of the
 * daily counters.
 */
function giveBack(
  tx: Transaction,
  res: CreditReservation,
  user: Record<string, unknown> | undefined,
  credits: number
) {
  const paid = Math.min(credits, res.reservedCredits - (res.freeCredits ?? 0));
  const fields = refundPatch(user, credits, paid);
  if (!res.spendDay || !db) return fields;
  tx.set(
    db.collection('creditDailySpend').doc(res.spendDay),
    {
      credits: FieldValue.increment(-credits),
      freeCredits: FieldValue.increment(paid - credits),
      updatedAt: new Date(),
    },
    { merge: true }
  );
  if (res.spendDay !== spendDay()) return fields;
  return { ...fields, spendDayCredits: Math.max(0, userSpentToday(user) - credits) };
}

function refundRow(uid: string, credits: number, reservationId: string, reason: string) {
  return {
    uid,
    type: 'refund',
    credits,
    source: 'reservation',
    reservationId,
    reason,
    createdAt: new Date(),
  };
}

export async function reconcile(input: ReconcileInput): Promise<ReconcileResult> {
  if (!isPaidReservationId(input.reservationId)) {
    return { status: 'reconciled', refunded: 0, charged: 0, balanceAfter: null };
  }
  if (!db) throw new Error('Firebase is not configured');
  const firestore = db;
  const actual = Math.max(0, Math.ceil(input.actualCredits));
  const resRef = firestore.collection('creditReservations').doc(input.reservationId);

  return firestore.runTransaction(async (tx: Transaction) => {
    const snap = await tx.get(resRef);
    if (!snap.exists) throw new ReservationNotFoundError(input.reservationId);
    const res = snap.data() as CreditReservation;
    const credRef = firestore.collection('userCredits').doc(res.userId);
    const credSnap = await tx.get(credRef);
    const user = credSnap.data();
    const balance = balanceOf(user);
    const totalSpent = (user?.totalSpent as number) ?? 0;

    if (isTerminal(res.status)) {
      return { status: 'already_reconciled', refunded: 0, charged: 0, balanceAfter: balance };
    }

    const delta = res.reservedCredits - actual; // >0 refund, <0 overrun
    if (delta >= 0) {
      if (delta > 0) {
        tx.set(
          credRef,
          {
            ...giveBack(tx, res, user, delta),
            totalSpent: totalSpent - delta,
            updatedAt: new Date(),
          },
          { merge: true }
        );
        tx.set(
          firestore.collection('creditTransactions').doc(),
          refundRow(res.userId, delta, input.reservationId, 'estimate_over_actual')
        );
      }
      tx.update(resRef, {
        status: 'reconciled',
        actualCredits: actual,
        reconciledDelta: delta,
        reconciledAt: FieldValue.serverTimestamp(),
      });
      return { status: 'reconciled', refunded: delta, charged: 0, balanceAfter: balance + delta };
    }

    const overrun = -delta;
    if (balance >= overrun) {
      tx.set(
        credRef,
        {
          ...debitPatch(user, overrun),
          totalSpent: totalSpent + overrun,
          updatedAt: new Date(),
        },
        { merge: true }
      );
      tx.set(firestore.collection('creditTransactions').doc(), {
        uid: res.userId,
        type: 'spend',
        generationType: res.modelId,
        credits: -overrun,
        source: 'reservation_overrun',
        reservationId: input.reservationId,
        createdAt: new Date(),
      });
      tx.update(resRef, {
        status: 'reconciled',
        actualCredits: actual,
        reconciledDelta: -overrun,
        reconciledAt: FieldValue.serverTimestamp(),
      });
      return {
        status: 'reconciled',
        refunded: 0,
        charged: overrun,
        balanceAfter: balance - overrun,
      };
    }

    tx.update(resRef, {
      status: 'overrun_blocked',
      actualCredits: actual,
      reconciledDelta: 0,
      reconciledAt: FieldValue.serverTimestamp(),
    });
    // The work already ran. Record the unpaid difference and hold the account
    // so the same balance cannot keep buying platform jobs.
    tx.set(
      credRef,
      {
        uid: res.userId,
        creditDebt: Number(user?.creditDebt ?? 0) + overrun,
        ...holdPatch('unpaid_overrun'),
        updatedAt: new Date(),
      },
      { merge: true }
    );
    return { status: 'overrun_blocked', refunded: 0, charged: 0, balanceAfter: balance };
  });
}

export async function cancel(reservationId: string, reason: string): Promise<void> {
  if (!isPaidReservationId(reservationId)) return;
  if (!db) {
    console.error(`CRITICAL: cannot refund reservation ${reservationId}: no Firestore`);
    return;
  }
  const firestore = db;
  const resRef = firestore.collection('creditReservations').doc(reservationId);
  try {
    await firestore.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(resRef);
      if (!snap.exists) throw new ReservationNotFoundError(reservationId);
      const res = snap.data() as CreditReservation;
      if (isTerminal(res.status)) return;
      const credRef = firestore.collection('userCredits').doc(res.userId);
      const credSnap = await tx.get(credRef);
      const user = credSnap.data();
      const totalSpent = (user?.totalSpent as number) ?? 0;
      tx.set(
        credRef,
        {
          ...giveBack(tx, res, user, res.reservedCredits),
          totalSpent: totalSpent - res.reservedCredits,
          updatedAt: new Date(),
        },
        { merge: true }
      );
      tx.set(
        firestore.collection('creditTransactions').doc(),
        refundRow(res.userId, res.reservedCredits, reservationId, reason.slice(0, 200))
      );
      tx.update(resRef, {
        status: 'cancelled',
        reconciledDelta: res.reservedCredits,
        reconciledAt: FieldValue.serverTimestamp(),
        meta: { ...res.meta, cancelReason: reason.slice(0, 200) },
      });
    });
  } catch (err) {
    console.error(`CRITICAL: refund failed for reservation ${reservationId}:`, err);
    try {
      const snap = await resRef.get();
      const data = snap.exists ? (snap.data() as CreditReservation) : null;
      await logFailedRefund({
        userId: data?.userId ?? 'unknown',
        credits: data?.reservedCredits ?? 0,
        source: 'reservation_cancel',
        generationId: reservationId,
        error: err instanceof Error ? err.message : 'Unknown',
      });
    } catch {
      // already logged to the console
    }
  }
}
