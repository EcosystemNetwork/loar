/**
 * Atomic userCredits debit/refund for metered routes that still charge the
 * platform ledger (clip renders, VLM on the platform Google key, live voice).
 *
 * Generation spend was retired in favour of BYOK; these paths still hit
 * platform-paid infrastructure, so they keep a real balance check.
 */
import { TRPCError } from '@trpc/server';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from './firebase';

export async function getCreditBalance(uid: string): Promise<number> {
  if (!db) return 0;
  const doc = await db.collection('userCredits').doc(uid).get();
  return doc.exists ? Number(doc.data()?.balance || 0) : 0;
}

export async function deductCredits(uid: string, credits: number): Promise<void> {
  if (credits <= 0) return;
  if (!db) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase is not configured' });
  }
  const ref = db.collection('userCredits').doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const balance = snap.exists ? Number(snap.data()?.balance || 0) : 0;
    if (balance < credits) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `Insufficient credits. Need ${credits}, have ${balance}.`,
      });
    }
    if (snap.exists) {
      tx.update(ref, {
        balance: balance - credits,
        totalSpent: Number(snap.data()?.totalSpent || 0) + credits,
        updatedAt: new Date(),
      });
    } else {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `Insufficient credits. Need ${credits}, have 0.`,
      });
    }
  });
}

export async function refundCredits(uid: string, credits: number): Promise<void> {
  if (credits <= 0) return;
  if (!db) return;
  const ref = db.collection('userCredits').doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      tx.update(ref, {
        balance: FieldValue.increment(credits),
        totalSpent: FieldValue.increment(-credits),
        updatedAt: new Date(),
      });
    } else {
      tx.set(ref, {
        uid,
        balance: credits,
        totalSpent: 0,
        updatedAt: new Date(),
      });
    }
  });
}
