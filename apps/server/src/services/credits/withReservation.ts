/**
 * `withReservation`: the reserve → work → reconcile/cancel lifecycle.
 *
 *   return withReservation(
 *     { userId, modelId: 'fal-flux-pro', provider: 'fal', estimatedCredits: cost, byok: false },
 *     async (reservationId) => {
 *       const result = await provider.generate(...);
 *       if (result.status === 'failed') throw new Error(result.error);
 *       return { result, actualCredits: cost }; // actualCredits defaults to the estimate
 *     }
 *   );
 *
 * If the user has their own key for `provider`, nothing is charged and the work
 * runs on that key. Otherwise (credits enabled, LOAR holds a key) the estimate
 * is debited first and the work runs inside the paid scope, so key resolution
 * may fall back to LOAR's server key. A throw refunds in full and rethrows.
 *
 * The `byok` field of the input is ignored: whether the user brings a key is
 * looked up, not trusted from the caller.
 *
 * Inside `metered` nothing is reserved: the meter charges what the job really
 * cost, which for a short line is far below one credit.
 *
 * Async jobs that keep using the provider after `fn` returns (pollers, queue
 * workers) must store the reservation id and call `resumePaidScope`.
 */
import { assertGenerationAllowed } from '../../lib/generation-guards';
import { meteredUser } from './meter';
import { BYOK_RESERVATION_PREFIX, reserve, willCharge } from './reserve';
import { reconcile, cancel } from './reconcile';
import { runInPaidScope } from './scope';
import type { ReserveInput } from './types';

export interface ReservedWork<T> {
  result: T;
  /** Actual credits to bill. Defaults to `estimatedCredits` from the reserve. */
  actualCredits?: number;
}

export async function withReservation<T>(
  input: ReserveInput,
  fn: (reservationId: string) => Promise<ReservedWork<T>>
): Promise<T> {
  const { userId } = input;
  if (
    meteredUser() === userId &&
    input.creditsPayable &&
    (await willCharge(userId, input.provider))
  ) {
    await assertGenerationAllowed(userId, 0);
    const reservationId = `${BYOK_RESERVATION_PREFIX}meter`;
    return (await runInPaidScope({ userId, reservationId }, () => fn(reservationId))).result;
  }
  const reservation = await reserve(input);
  const { reservationId } = reservation;
  const run = () => fn(reservationId);
  let work: ReservedWork<T>;
  try {
    work = reservation.paid
      ? await runInPaidScope({ userId: input.userId, reservationId }, run)
      : await run();
  } catch (err) {
    await cancel(reservationId, err instanceof Error ? err.message : 'failed');
    throw err;
  }
  // The work is done and delivered: a settle failure must not lose the result.
  // The reservation stays `pending` at the estimate, which is what was charged.
  try {
    await reconcile({
      reservationId,
      actualCredits: work.actualCredits ?? input.estimatedCredits,
    });
  } catch (err) {
    console.error(`[credits] reconcile failed for ${reservationId}:`, err);
  }
  return work.result;
}
