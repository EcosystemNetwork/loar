/**
 * `reserve()`: phase 1 of a credit charge (hybrid BYOK + credits).
 *
 *   - User has their own key for the provider, the route didn't opt in
 *     (`creditsPayable`), or the job can't be paid in credits (see
 *     `poolProviderFor`): nothing is charged. Returns a synthetic
 *     `byok_` reservation id with `paid: false`; reconcile/cancel ignore it.
 *   - Otherwise the estimated credits are debited in a transaction that also
 *     enforces the account hold and the daily limits (spend.ts), a pending `creditReservations/{id}` doc is written, and a
 *     `creditTransactions` spend row is added (spend caps sum those). Throws
 *     `InsufficientCreditsError` (wrapped in a FORBIDDEN TRPCError whose
 *     message contains "credits", which the MCP client maps to
 *     INSUFFICIENT_CREDITS) when the balance can't cover it.
 *
 * The caller then runs the paid work inside `runInPaidScope` (withReservation
 * does this), which is what lets it use LOAR's server key.
 */
import { randomUUID } from 'crypto';
import { TRPCError } from '@trpc/server';
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { db } from '../../lib/firebase';
import { assertGenerationAllowed } from '../../lib/generation-guards';
import { hasUsableByokKey } from '../provider-keys/dispatcher';
import { poolProviderFor } from './config';
import { DailyCreditLimitError } from './funds';
import { planPlatformSpend } from './spend';
import { InsufficientCreditsError, type ReserveInput, type ReserveResult } from './types';

export const BYOK_RESERVATION_PREFIX = 'byok_';

export function isPaidReservationId(id: string | null | undefined): id is string {
  return !!id && !id.startsWith(BYOK_RESERVATION_PREFIX);
}

/** Would this job be charged credits? (No side effects.) */
export async function willCharge(userId: string, provider: string): Promise<boolean> {
  const pool = poolProviderFor(provider);
  if (!pool) return false;
  return !(await hasUsableByokKey(userId, pool));
}

export async function reserve(input: ReserveInput): Promise<ReserveResult> {
  const credits = Math.ceil(input.estimatedCredits);
  const charge =
    input.creditsPayable === true &&
    credits > 0 &&
    (await willCharge(input.userId, input.provider));

  // Kill switch + spend cap. BYOK jobs pass 0: their spend isn't LOAR's.
  await assertGenerationAllowed(input.userId, charge ? credits : 0);

  if (!charge) {
    return {
      reservationId: `${BYOK_RESERVATION_PREFIX}${randomUUID()}`,
      balanceAfter: null,
      paid: false,
      charged: 0,
    };
  }
  if (!db) throw new Error('Firebase is not configured');
  const firestore = db;

  const reservationId = randomUUID();
  const resRef = firestore.collection('creditReservations').doc(reservationId);
  const txRef = firestore.collection('creditTransactions').doc();

  let balanceAfter: number;
  try {
    balanceAfter = await firestore.runTransaction(async (tx: Transaction) => {
      const spend = await planPlatformSpend(tx, input.userId, credits);
      spend.commit();
      tx.set(resRef, {
        id: reservationId,
        userId: input.userId,
        modelId: input.modelId,
        provider: input.provider,
        byok: false,
        reservedCredits: credits,
        actualCredits: null,
        reconciledDelta: null,
        status: 'pending',
        spendDay: spend.day,
        freeCredits: spend.free,
        meta: input.meta ?? {},
        createdAt: FieldValue.serverTimestamp(),
        reconciledAt: null,
      });
      tx.set(txRef, {
        uid: input.userId,
        type: 'spend',
        generationType: input.modelId,
        credits: -credits,
        source: 'reservation',
        reservationId,
        provider: input.provider,
        createdAt: new Date(),
      });
      return spend.balanceAfter;
    });
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `${err.message} Buy credits at /credits or add your own ${input.provider} key at /settings/api-keys.`,
        cause: err,
      });
    }
    if (err instanceof DailyCreditLimitError) {
      if (err.scope !== 'user') {
        console.error(`[credits] ${err.scope} daily limit of ${err.limit} credits reached`);
      }
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: err.message, cause: err });
    }
    throw err;
  }

  void import('../spend-cap')
    .then(({ invalidateSpendCache }) => invalidateSpendCache(input.userId))
    .catch(() => {});

  return { reservationId, balanceAfter, paid: true, charged: credits };
}
