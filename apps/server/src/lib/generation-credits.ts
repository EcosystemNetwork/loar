/**
 * Generation credit debit / refund helpers.
 *
 * Deduct used to clamp the balance at 0 (`Math.max(0, balance - charged)`)
 * while failure and cancel paths refunded `creditsCharged` in full. An empty
 * (or short) balance could therefore mint free credits. Persist the amount
 * actually taken (`actualDebited`) and never refund more than that.
 */

/** Hard cap so a universe `minCreditsPerGen` cannot inflate a debit without bound. */
export const MAX_MIN_CREDITS_PER_GEN = 10_000;

export function clampMinCreditsPerGen(minCreditsPerGen: unknown): number {
  const n = typeof minCreditsPerGen === 'number' ? minCreditsPerGen : Number(minCreditsPerGen);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), MAX_MIN_CREDITS_PER_GEN);
}

/** Credits actually removed from the balance for this debit. */
export function actualDebitedAmount(currentBalance: unknown, creditsCharged: unknown): number {
  const balance = typeof currentBalance === 'number' ? currentBalance : Number(currentBalance);
  const charged = typeof creditsCharged === 'number' ? creditsCharged : Number(creditsCharged);
  const safeBalance = Number.isFinite(balance) ? Math.max(0, balance) : 0;
  const safeCharged = Number.isFinite(charged) ? Math.max(0, charged) : 0;
  return Math.min(safeBalance, safeCharged);
}

/**
 * Credits a failure/cancel path may return. Prefer the persisted debit.
 * Missing `actualDebited` refunds 0 so a legacy full `creditsCharged` refund
 * cannot mint against a clamped balance.
 */
export function generationRefundCredits(record: {
  actualDebited?: unknown;
  creditsCharged?: unknown;
}): number {
  if (typeof record.actualDebited === 'number' && Number.isFinite(record.actualDebited)) {
    return Math.max(0, record.actualDebited);
  }
  return 0;
}
