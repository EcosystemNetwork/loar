/**
 * Paid scope: the only way a request gets one of LOAR's server keys.
 *
 * When `reserve()` charges a user credits, the work it pays for runs inside
 * this AsyncLocalStorage scope. `resolveProviderKey()` hands out a server key
 * only when the current scope belongs to the same user. Code that never
 * reserved credits (or reserved them for someone else) gets no server key and
 * falls back to the user's own key, exactly as before credits existed.
 *
 * Work that continues after the request returns (queue workers, pollers)
 * re-enters the scope with `resumePaidScope(reservationId, userId, fn)`, which
 * checks the reservation in Firestore first.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { db } from '../../lib/firebase';
import type { CreditReservation } from './types';

export interface PaidScope {
  userId: string;
  reservationId: string;
}

const als = new AsyncLocalStorage<PaidScope>();

/** How long after reserving a paid job may still use a server key (slow 3D/video jobs). */
export const PAID_SCOPE_MAX_AGE_MS = 24 * 60 * 60_000;

export function getPaidScope(): PaidScope | undefined {
  return als.getStore();
}

export function runInPaidScope<T>(scope: PaidScope, fn: () => Promise<T>): Promise<T> {
  return als.run(scope, fn);
}

function millis(v: unknown): number {
  if (!v) return 0;
  if (typeof (v as { toMillis?: () => number }).toMillis === 'function') {
    return (v as { toMillis: () => number }).toMillis();
  }
  return new Date(v as string | number | Date).getTime();
}

/**
 * Runs `fn` inside the paid scope of an earlier reservation, if that
 * reservation was paid in credits, belongs to `userId`, is not settled yet
 * (neither charged nor refunded) and is recent. Otherwise `fn` runs without a scope (BYOK keys only).
 */
export async function resumePaidScope<T>(
  reservationId: string | null | undefined,
  userId: string,
  fn: () => Promise<T>
): Promise<T> {
  if (!reservationId || !db) return fn();
  const snap = await db.collection('creditReservations').doc(reservationId).get();
  const res = snap.exists ? (snap.data() as CreditReservation) : null;
  const ok =
    res &&
    res.userId === userId &&
    !res.byok &&
    res.status === 'pending' &&
    Date.now() - millis(res.createdAt) < PAID_SCOPE_MAX_AGE_MS;
  return ok ? runInPaidScope({ userId, reservationId }, fn) : fn();
}
