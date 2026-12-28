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
import { creditsEnabled } from '../services/credits/config';
import {
  assertNotHeld,
  balanceOf,
  DailyCreditLimitError,
  debitPatch,
  paidBalanceOf,
} from '../services/credits/funds';
import { planPlatformSpend } from '../services/credits/spend';
import { InsufficientCreditsError } from '../services/credits/types';

export async function getCreditBalance(uid: string): Promise<number> {
  if (!db) return 0;
  const doc = await db.collection('userCredits').doc(uid).get();
  return balanceOf(doc.data());
}

/**
 * Debit `credits` and return how many of them were paid credits; pass that
 * back to `refundCredits` if the work fails.
 *
 * `platformKey`: the work runs on LOAR's provider key, so once credits are on
 * it counts against the daily limits (see services/credits/spend.ts).
 */
export async function deductCredits(
  uid: string,
  credits: number,
  opts: { platformKey?: boolean } = {}
): Promise<number> {
  if (credits <= 0) return 0;
  if (!db) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase is not configured' });
  }
  const ref = db.collection('userCredits').doc(uid);
  if (opts.platformKey && creditsEnabled()) {
    try {
      return await db.runTransaction(async (tx) => {
        const spend = await planPlatformSpend(tx, uid, credits);
        spend.commit();
        return spend.paid;
      });
    } catch (err) {
      if (err instanceof InsufficientCreditsError) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: err.message, cause: err });
      }
      if (err instanceof DailyCreditLimitError) {
        throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: err.message, cause: err });
      }
      throw err;
    }
  }
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const doc = snap.data();
    assertNotHeld(doc);
    const paid = paidBalanceOf(doc);
    const balance = balanceOf(doc);
    if (balance < credits) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `Insufficient credits. Need ${credits}, have ${balance}.`,
      });
    }
    if (snap.exists) {
      const patch = debitPatch(doc, credits);
      tx.update(ref, {
        ...patch,
        totalSpent: Number(doc?.totalSpent || 0) + credits,
        updatedAt: new Date(),
      });
      return paid - patch.paidBalance;
    } else {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `Insufficient credits. Need ${credits}, have 0.`,
      });
    }
  });
}

/** Return credits after a failure. `paid` is what `deductCredits` returned. */
export async function refundCredits(uid: string, credits: number, paid = 0): Promise<void> {
  if (credits <= 0) return;
  if (!db) return;
  const ref = db.collection('userCredits').doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      tx.update(ref, {
        balance: FieldValue.increment(credits),
        ...(paid > 0 ? { paidBalance: paidBalanceOf(snap.data()) + paid } : {}),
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
