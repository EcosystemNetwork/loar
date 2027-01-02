/**
 * The one way credits pay for work on LOAR's provider keys. Checks the account
 * hold, the balance and the three daily limits, all inside the caller's
 * transaction, so parallel requests cannot slip past them.
 *
 * Does every read before returning. The caller makes its own reads first, then
 * calls `commit()` with any extra user fields.
 *
 * `orLess` settles for fewer whole credits when that is all the account may
 * spend now, and still throws when that is none.
 */
import type { Transaction } from 'firebase-admin/firestore';
import { db } from '../../lib/firebase';
import {
  assertNotHeld,
  balanceOf,
  DailyCreditLimitError,
  freeBalanceOf,
  freeDailyLimit,
  paidBalanceOf,
  platformDailyLimit,
  spendDay,
  userDailyLimit,
  userSpentToday,
} from './funds';
import { InsufficientCreditsError } from './types';

export async function planPlatformSpend(
  tx: Transaction,
  uid: string,
  wanted: number,
  opts: { orLess?: boolean } = {}
) {
  if (!db) throw new Error('Firebase is not configured');
  const now = new Date();
  const day = spendDay(now);
  const userRef = db.collection('userCredits').doc(uid);
  const dayRef = db.collection('creditDailySpend').doc(day);
  const [userSnap, daySnap] = await Promise.all([tx.get(userRef), tx.get(dayRef)]);
  const user = userSnap.data();
  const today = daySnap.data();

  assertNotHeld(user);
  const balance = balanceOf(user);
  const spentToday = userSpentToday(user, now);
  const userLimit = userDailyLimit(user, now);
  const platformSpent = (today?.credits as number) ?? 0;
  const platformLimit = platformDailyLimit();
  // Free credits first, as far as today's shared free allowance goes.
  const freeSpent = (today?.freeCredits as number) ?? 0;
  const freeLimit = freeDailyLimit();
  const freeLeft = Math.min(freeBalanceOf(user), Math.max(0, freeLimit - freeSpent));

  const most = Math.min(
    balance,
    userLimit - spentToday,
    platformLimit - platformSpent,
    freeLeft + paidBalanceOf(user)
  );
  // At least one, so that the checks below say what is in the way.
  const credits = opts.orLess ? Math.max(1, Math.min(wanted, Math.floor(most))) : wanted;

  if (balance < credits) throw new InsufficientCreditsError(credits, balance);
  if (spentToday + credits > userLimit) throw new DailyCreditLimitError('user', userLimit);
  if (platformSpent + credits > platformLimit) {
    throw new DailyCreditLimitError('platform', platformLimit);
  }
  const free = Math.min(freeLeft, credits);
  const paid = credits - free;
  if (paid > paidBalanceOf(user)) throw new DailyCreditLimitError('free', freeLimit);

  return {
    credits,
    day,
    free,
    paid,
    balanceAfter: balance - credits,
    commit() {
      tx.set(
        userRef,
        {
          balance: balance - credits,
          paidBalance: paidBalanceOf(user) - paid,
          totalSpent: ((user?.totalSpent as number) ?? 0) + credits,
          spendDay: day,
          spendDayCredits: spentToday + credits,
          updatedAt: now,
        },
        { merge: true }
      );
      tx.set(
        dayRef,
        { day, credits: platformSpent + credits, freeCredits: freeSpent + free, updatedAt: now },
        { merge: true }
      );
    },
  };
}
