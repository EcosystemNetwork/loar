/** Credit ledger rules that keep free credits off LOAR's provider bill. */
import { afterEach, describe, expect, it } from 'vitest';
import {
  addPaidPatch,
  assertNotHeld,
  clawbackPatch,
  debitPatch,
  isNewBuyer,
  paidBalanceOf,
  platformDailyLimit,
  userDailyLimit,
  userSpentToday,
} from '../services/credits/funds';

const NOW = new Date('2027-01-10T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

afterEach(() => {
  delete process.env.CREDITS_DAILY_PLATFORM_CAP;
  delete process.env.CREDITS_DAILY_NEW_BUYER_CAP;
});

describe('paid vs reward credits', () => {
  it('counts accounts without the field as having bought nothing', () => {
    expect(paidBalanceOf({ balance: 5000 })).toBe(0);
    expect(paidBalanceOf(undefined)).toBe(0);
  });

  it('never lets later rewards refill spent paid credits', () => {
    let doc: Record<string, unknown> = { ...addPaidPatch(undefined, 400, NOW) };
    doc = { ...doc, ...debitPatch(doc, 400) };
    doc = { ...doc, balance: (doc.balance as number) + 1000 }; // farmed rewards
    expect(paidBalanceOf(doc)).toBe(0);
  });

  it('spends rewards before paid credits on ordinary debits', () => {
    expect(debitPatch({ balance: 500, paidBalance: 400 }, 150)).toEqual({
      balance: 350,
      paidBalance: 350,
    });
  });

  it('keeps the first purchase date', () => {
    const first = daysAgo(30);
    expect(addPaidPatch({ firstPaidAt: first }, 1, NOW).firstPaidAt).toBe(first);
  });
});

describe('clawback', () => {
  it('takes paid credits, so rewards cannot shelter refunded ones', () => {
    const r = clawbackPatch({ balance: 900, paidBalance: 400 }, 400, false, NOW);
    expect(r.patch).toEqual({ balance: 500, paidBalance: 0 });
  });

  it('records debt and holds the account when the credits were already spent', () => {
    const r = clawbackPatch({ balance: 100, paidBalance: 100, creditDebt: 5 }, 400, false, NOW);
    expect(r).toMatchObject({ clawedBack: 100, shortfall: 300 });
    expect(r.patch).toMatchObject({ balance: 0, creditDebt: 305, creditHold: true });
    expect(() => assertNotHeld(r.patch)).toThrow(/on hold/);
  });

  it('holds on a chargeback even when every credit was recovered', () => {
    const { patch } = clawbackPatch({ balance: 400, paidBalance: 400 }, 400, true, NOW);
    expect(patch).toMatchObject({ creditHold: true, creditHoldReason: 'dispute' });
  });
});

describe('daily limits', () => {
  it('gives new buyers the lower limit for a week', () => {
    expect(isNewBuyer({}, NOW)).toBe(true);
    expect(userDailyLimit({ firstPaidAt: daysAgo(6) }, NOW)).toBe(2_500);
    expect(userDailyLimit({ firstPaidAt: daysAgo(8) }, NOW)).toBe(10_000);
  });

  it('starts again each UTC day', () => {
    const doc = { spendDay: '2027-01-10', spendDayCredits: 90 };
    expect(userSpentToday(doc, NOW)).toBe(90);
    expect(userSpentToday(doc, new Date('2027-01-11T00:00:01Z'))).toBe(0);
  });

  it('keeps the default when the env value is a typo, and allows 0 as a stop', () => {
    process.env.CREDITS_DAILY_PLATFORM_CAP = '20k';
    expect(platformDailyLimit()).toBe(20_000);
    process.env.CREDITS_DAILY_PLATFORM_CAP = '0';
    expect(platformDailyLimit()).toBe(0);
  });
});
