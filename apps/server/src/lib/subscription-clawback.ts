/**
 * Subscription credit grants are keyed `sub-stripe-{sessionOrInvoice}` and
 * were invisible to `charge.refunded` / `charge.dispute.created`, which only
 * looked up personal `fiat-{pi}` packs and pool `fund-*` rows.
 */

export interface SubscriptionGrantRecord {
  uid?: unknown;
  type?: unknown;
  totalCredits?: unknown;
  credits?: unknown;
  refunded?: unknown;
  stripePaymentIntentId?: unknown;
  stripeInvoiceId?: unknown;
  stripeChargeId?: unknown;
}

export function subscriptionGrantCredits(data: SubscriptionGrantRecord): number {
  const total =
    typeof data.totalCredits === 'number' ? data.totalCredits : Number(data.totalCredits);
  if (Number.isFinite(total) && total > 0) return total;
  const credits = typeof data.credits === 'number' ? data.credits : Number(data.credits);
  return Number.isFinite(credits) && credits > 0 ? credits : 0;
}

export function subscriptionGrantMatchesPayment(
  data: SubscriptionGrantRecord,
  ids: { paymentIntentId?: string | null; invoiceId?: string | null; chargeId?: string | null }
): boolean {
  if (data.type !== 'subscription_purchase' && data.type !== 'subscription_refresh') return false;
  if (ids.paymentIntentId && data.stripePaymentIntentId === ids.paymentIntentId) return true;
  if (ids.invoiceId && data.stripeInvoiceId === ids.invoiceId) return true;
  if (ids.chargeId && data.stripeChargeId === ids.chargeId) return true;
  return false;
}

export function clawbackDebit(
  prevBalance: number,
  credits: number
): {
  newBalance: number;
  clawedBack: number;
} {
  const safePrev = Number.isFinite(prevBalance) ? Math.max(0, prevBalance) : 0;
  const safeCredits = Number.isFinite(credits) ? Math.max(0, credits) : 0;
  const newBalance = Math.max(0, safePrev - safeCredits);
  return { newBalance, clawedBack: safePrev - newBalance };
}
