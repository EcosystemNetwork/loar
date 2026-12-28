/**
 * Shared types for the reserve/reconcile credit primitives.
 *
 * Two-phase commit on the user's credit bucket:
 *
 *   reserve(...)   → debits an estimated amount, returns reservationId
 *   reconcile(...) → finalises with the actual amount; refunds overage,
 *                    debits underrun (within the 1.20 buffer headroom),
 *                    or marks the reservation `overrun_blocked` when the
 *                    user can no longer cover the true cost.
 *   cancel(...)    → full refund for failed jobs.
 *
 * Matches PRD `docs/prd-model-metering.md` §"Per-job flow". Hybrid rules
 * (who is charged) live in `config.ts` and `reserve.ts`.
 */

export type ReservationStatus = 'pending' | 'reconciled' | 'cancelled' | 'overrun_blocked';

export type BucketName = 'freeMonthly' | 'subscription' | 'topup';

export interface CreditReservation {
  id: string;
  userId: string;
  /** Optional context for analytics + admin debugging. */
  modelId: string;
  provider: string;
  /** Server pool key used vs. user-supplied BYOK key. */
  byok: boolean;
  /** Credits actually debited at reserve() time (estimate × 1.20 buffer). */
  reservedCredits: number;
  /** Credits truly owed once the job finished. null until reconciled. */
  actualCredits: number | null;
  /** Net delta refunded (+) or charged (-) by reconcile(). */
  reconciledDelta: number | null;
  status: ReservationStatus;
  /** UTC day whose spend counters this job was added to. */
  spendDay?: string;
  /** How many of `reservedCredits` were free credits. The rest were paid. */
  freeCredits?: number;
  /** Free-form metadata for audit (e.g. caption project id, episode id). */
  meta: Record<string, string | number | boolean | null>;
  createdAt: Date;
  reconciledAt: Date | null;
}

export interface ReserveInput {
  userId: string;
  modelId: string;
  provider: string;
  /** Credits the caller has already padded with the 1.20 buffer. */
  estimatedCredits: number;
  /** Ignored: reserve() looks up whether the user has their own key. */
  byok?: boolean;
  /**
   * Opt in to charging credits (and the server key) for users without their
   * own key. Set it only when every provider call for the job happens inside
   * the reservation, or the job resumes the scope later (`resumePaidScope`).
   * Async jobs that poll the provider outside it (3D, tripo-world, dubbing…)
   * would charge the user and then fail to fetch the result. Default false:
   * the job is BYOK-only and never charged.
   */
  creditsPayable?: boolean;
  meta?: Record<string, string | number | boolean | null>;
}

export interface ReserveResult {
  /** `byok_…` when nothing was charged; reconcile/cancel ignore those. */
  reservationId: string;
  /** Balance after the debit, or null when nothing was charged. */
  balanceAfter: number | null;
  /** True when credits were debited and the work may use LOAR's server key. */
  paid: boolean;
  /** Credits debited (0 when not paid). */
  charged: number;
}

export interface ReconcileInput {
  reservationId: string;
  actualCredits: number;
}

export interface ReconcileResult {
  status: 'reconciled' | 'overrun_blocked' | 'already_reconciled';
  refunded: number; // 0 if no refund
  charged: number; // 0 if no overrun charge
  /** null for BYOK reservations, where no balance was touched. */
  balanceAfter: number | null;
}

export class InsufficientCreditsError extends Error {
  constructor(
    public requested: number,
    public available: number
  ) {
    super(`Insufficient credits. Need ${requested}, have ${available}.`);
    this.name = 'InsufficientCreditsError';
  }
}

export class ReservationNotFoundError extends Error {
  constructor(public reservationId: string) {
    super(`Reservation not found: ${reservationId}`);
    this.name = 'ReservationNotFoundError';
  }
}
