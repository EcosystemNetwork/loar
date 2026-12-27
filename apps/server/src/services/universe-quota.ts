/**
 * Free accounts can own up to FREE_UNIVERSE_LIMIT universes. A paid platform
 * plan (Starter / Plus / Ultra / Business) removes the cap. Buying one-time
 * credit packs does not: credits pay for generation, the plan pays for room.
 *
 * Every path that writes a new `cinematicUniverses` row calls
 * `assertCanCreateUniverse` first: universes.create and pipeline.createUniverse.
 *
 * Deleting a universe frees its slot (the row is gone, so it is not counted).
 */
import { TRPCError } from '@trpc/server';
import { db } from '../lib/firebase';

/** Override with FREE_UNIVERSE_LIMIT (a whole number, 0 or more). */
export function freeUniverseLimit(): number {
  const raw = process.env.FREE_UNIVERSE_LIMIT;
  const n = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 3;
}

export const UNIVERSE_LIMIT_REACHED = 'UNIVERSE_LIMIT_REACHED';

export interface PlatformSubscriptionLike {
  status?: string;
  stripeSubscriptionId?: string | null;
  currentPeriodEnd?: unknown;
}

function toMillis(value: unknown): number | null {
  if (value == null) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' || typeof value === 'number') {
    const t = new Date(value).getTime();
    return Number.isNaN(t) ? null : t;
  }
  const maybe = value as { toMillis?: () => number; toDate?: () => Date };
  if (typeof maybe.toMillis === 'function') return maybe.toMillis();
  if (typeof maybe.toDate === 'function') return maybe.toDate().getTime();
  return null;
}

/**
 * Whether a `platformSubscriptions` record is a live paid plan.
 *
 * Stripe plans: Stripe owns the status (the webhook mirrors it), so any
 * status that still renews counts, even if a renewal webhook is late.
 * $LOAR plans never renew and their status stays 'active', so they count
 * only until currentPeriodEnd.
 */
export function isPaidPlanActive(
  sub: PlatformSubscriptionLike | null | undefined,
  now = Date.now()
): boolean {
  if (!sub) return false;
  const status = sub.status;
  if (sub.stripeSubscriptionId) {
    return (
      status === 'active' || status === 'trialing' || status === 'past_due' || status === 'unpaid'
    );
  }
  if (status !== 'active') return false;
  const end = toMillis(sub.currentPeriodEnd);
  return end !== null && end > now;
}

export interface UniverseAllowance {
  hasPaidPlan: boolean;
  /** null when the plan removes the cap. */
  limit: number | null;
  used: number;
  /** null when unlimited. */
  remaining: number | null;
}

export function computeAllowance(
  hasPaidPlan: boolean,
  used: number,
  limit = freeUniverseLimit()
): UniverseAllowance {
  if (hasPaidPlan) return { hasPaidPlan, limit: null, used, remaining: null };
  return { hasPaidPlan, limit, used, remaining: Math.max(0, limit - used) };
}

/** Every `creator` value a user's universes can carry: older rows kept the ID's original case. */
export function creatorIdsFor(uid: string): string[] {
  return [...new Set([uid, uid.toLowerCase()].filter(Boolean))];
}

async function hasPaidPlan(uid: string): Promise<boolean> {
  if (!db) return false;
  const doc = await db.collection('platformSubscriptions').doc(uid.toLowerCase()).get();
  return isPaidPlanActive(doc.exists ? (doc.data() as PlatformSubscriptionLike) : null);
}

async function countUniversesCreatedBy(creatorIds: string[]): Promise<number> {
  if (!db || creatorIds.length === 0) return 0;
  const snap = await db
    .collection('cinematicUniverses')
    .where('creator', 'in', creatorIds)
    .count()
    .get();
  return snap.data().count;
}

export async function getUniverseAllowance(uid: string): Promise<UniverseAllowance> {
  const [paid, used] = await Promise.all([
    hasPaidPlan(uid),
    countUniversesCreatedBy(creatorIdsFor(uid)),
  ]);
  return computeAllowance(paid, used);
}

export function universeLimitMessage(limit: number): string {
  return `Free accounts can create up to ${limit} universe${limit === 1 ? '' : 's'}. Subscribe to a plan to create more.`;
}

/** Throws FORBIDDEN when a free user is at the cap. */
export async function assertCanCreateUniverse(uid: string): Promise<UniverseAllowance> {
  const allowance = await getUniverseAllowance(uid);
  if (allowance.remaining === 0) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: universeLimitMessage(allowance.limit ?? 0),
      cause: new Error(UNIVERSE_LIMIT_REACHED),
    });
  }
  return allowance;
}
