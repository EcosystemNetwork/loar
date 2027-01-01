/**
 * What a credit balance is made of, and the limits on spending it.
 *
 * `userCredits/{uid}` holds two numbers:
 *
 *   balance      everything the user has, including the free credits every new
 *                account gets
 *   paidBalance  the part that came from money: a credit pack or a plan
 *
 * Free credits (balance - paidBalance) can buy work on LOAR's provider keys,
 * but wallets cost nothing to make, so a script could turn new accounts into
 * LOAR's provider bill. All accounts therefore share one daily allowance of
 * free spending (`freeDailyLimit`). Paid credits never touch it.
 *
 * Invariant: 0 <= paidBalance <= balance. Free credits are spent
 * before paid ones. Every debit must go through `debitPatch` or
 * `planPlatformSpend`, so later free credits can never refill `paidBalance`.
 *
 * Accounts from before this field have none, which counts as all free until
 * `scripts/backfill-paid-credits.ts` runs.
 *
 * Pure except for env reads: callers do the Firestore I/O.
 */
import { TRPCError } from '@trpc/server';

export type CreditDoc = Record<string, unknown> | undefined;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Card disputes usually surface after this; until then a buyer is "new". */
export const NEW_BUYER_DAYS = 7;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function millis(v: unknown): number {
  if (!v) return 0;
  const ts = v as { toMillis?: () => number };
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  const t = new Date(v as string | number | Date).getTime();
  return Number.isFinite(t) ? t : 0;
}

export function balanceOf(doc: CreditDoc): number {
  return Math.max(0, num(doc?.balance));
}

/** Credits that came from money. */
export function paidBalanceOf(doc: CreditDoc): number {
  return Math.min(Math.max(0, num(doc?.paidBalance)), balanceOf(doc));
}

/** Free credits: limited by the shared daily allowance on LOAR's keys. */
export function freeBalanceOf(doc: CreditDoc): number {
  return balanceOf(doc) - paidBalanceOf(doc);
}

/** Fields after adding credits bought with money. */
export function addPaidPatch(doc: CreditDoc, credits: number, now = new Date()) {
  return {
    balance: balanceOf(doc) + credits,
    paidBalance: paidBalanceOf(doc) + credits,
    firstPaidAt: doc?.firstPaidAt ?? now,
  };
}

/** Fields after an ordinary debit: free credits go first, then paid credits. */
export function debitPatch(doc: CreditDoc, credits: number) {
  const balance = Math.max(0, balanceOf(doc) - credits);
  return { balance, paidBalance: Math.min(paidBalanceOf(doc), balance) };
}

/** Fields after returning `credits`, of which `paid` were paid credits. */
export function refundPatch(doc: CreditDoc, credits: number, paid: number) {
  return { balance: balanceOf(doc) + credits, paidBalance: paidBalanceOf(doc) + paid };
}

// ── Holds ─────────────────────────────────────────────────────────────

export type HoldReason =
  | 'dispute'
  | 'fraud_warning'
  | 'refund_shortfall'
  | 'admin'
  | 'unpaid_overrun';

export function isHeld(doc: CreditDoc): boolean {
  return doc?.creditHold === true;
}

export function assertNotHeld(doc: CreditDoc): void {
  if (!isHeld(doc)) return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message:
      'Your credits are on hold because of a payment problem. Contact support to sort it out. Your own provider keys still work.',
  });
}

export function holdPatch(reason: HoldReason, now = new Date()) {
  return { creditHold: true, creditHoldReason: reason, creditHoldAt: now };
}

/**
 * Fields after money was taken back (refund or chargeback). Paid credits go
 * first, then free ones. Whatever was already spent is recorded as
 * `creditDebt`. A chargeback always holds the account; a refund only does
 * when some of the refunded credits were already spent.
 */
export function clawbackPatch(
  doc: CreditDoc,
  credits: number,
  isDispute: boolean,
  now = new Date()
) {
  const before = balanceOf(doc);
  const balance = Math.max(0, before - credits);
  const clawedBack = before - balance;
  const shortfall = credits - clawedBack;
  const hold = isDispute || shortfall > 0;
  return {
    clawedBack,
    shortfall,
    patch: {
      balance,
      paidBalance: Math.min(Math.max(0, paidBalanceOf(doc) - credits), balance),
      ...(shortfall > 0 ? { creditDebt: num(doc?.creditDebt) + shortfall } : {}),
      ...(hold ? holdPatch(isDispute ? 'dispute' : 'refund_shortfall', now) : {}),
    },
  };
}

// ── Daily limits ──────────────────────────────────────────────────────

function envLimit(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const v = Number(raw);
  // A typo must not remove the limit.
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** UTC day key for the daily counters. */
export function spendDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** All accounts together, per UTC day. 20,000 credits = $200 sold, about $148 of provider cost. */
export function platformDailyLimit(): number {
  return envLimit('CREDITS_DAILY_PLATFORM_CAP', 20_000);
}

/** Free credits all accounts together may spend per UTC day. 2,000 = about $15 of provider cost. */
export function freeDailyLimit(): number {
  return envLimit('CREDITS_DAILY_FREE_CAP', 2_000);
}

export function isNewBuyer(doc: CreditDoc, now = new Date()): boolean {
  const first = millis(doc?.firstPaidAt);
  return !first || now.getTime() - first < NEW_BUYER_DAYS * DAY_MS;
}

/**
 * One account, per UTC day. New buyers get less, so a stolen card cannot be
 * turned into $200 of video before the bank notices.
 */
export function userDailyLimit(doc: CreditDoc, now = new Date()): number {
  return isNewBuyer(doc, now)
    ? envLimit('CREDITS_DAILY_NEW_BUYER_CAP', 2_500)
    : envLimit('CREDITS_DAILY_USER_CAP', 10_000);
}

export function userSpentToday(doc: CreditDoc, now = new Date()): number {
  return doc?.spendDay === spendDay(now) ? Math.max(0, num(doc?.spendDayCredits)) : 0;
}

export class DailyCreditLimitError extends Error {
  constructor(
    public scope: 'user' | 'platform' | 'free',
    public limit: number
  ) {
    super(
      scope === 'user'
        ? `Daily limit reached: this account can spend ${limit.toLocaleString('en-US')} credits a day. It resets at 00:00 UTC.`
        : scope === 'free'
          ? "Today's free credits are all used up across LOAR. Try again after 00:00 UTC, or buy credits at /pricing."
          : 'LOAR has reached its generation limit for today. It resets at 00:00 UTC.'
    );
    this.name = 'DailyCreditLimitError';
  }
}
