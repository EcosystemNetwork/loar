import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/firebase', () => ({ db: null }));
vi.mock('../lib/circle-solana', () => ({ getUserSolanaWallet: async () => null }));

import {
  computeAllowance,
  creatorIdsFor,
  freeUniverseLimit,
  isPaidPlanActive,
  universeLimitMessage,
} from './universe-quota';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const DAY = 24 * 60 * 60_000;

describe('isPaidPlanActive', () => {
  it('no subscription is free', () => {
    expect(isPaidPlanActive(null, NOW)).toBe(false);
    expect(isPaidPlanActive(undefined, NOW)).toBe(false);
  });

  it('Stripe plans follow the Stripe status', () => {
    const stripe = { stripeSubscriptionId: 'sub_1', currentPeriodEnd: new Date(NOW - DAY) };
    for (const status of ['active', 'trialing', 'past_due', 'unpaid']) {
      expect(isPaidPlanActive({ ...stripe, status }, NOW)).toBe(true);
    }
    for (const status of ['canceled', 'incomplete', 'incomplete_expired', 'paused']) {
      expect(isPaidPlanActive({ ...stripe, status }, NOW)).toBe(false);
    }
  });

  it('$LOAR plans count only until the period ends', () => {
    const loar = { stripeSubscriptionId: null, status: 'active' };
    expect(isPaidPlanActive({ ...loar, currentPeriodEnd: new Date(NOW + DAY) }, NOW)).toBe(true);
    expect(isPaidPlanActive({ ...loar, currentPeriodEnd: new Date(NOW - DAY) }, NOW)).toBe(false);
    expect(isPaidPlanActive({ ...loar, currentPeriodEnd: null }, NOW)).toBe(false);
    // Firestore Timestamp shape
    expect(
      isPaidPlanActive({ ...loar, currentPeriodEnd: { toMillis: () => NOW + DAY } }, NOW)
    ).toBe(true);
    expect(
      isPaidPlanActive({ ...loar, status: 'canceled', currentPeriodEnd: new Date(NOW + DAY) }, NOW)
    ).toBe(false);
  });
});

describe('computeAllowance', () => {
  it('free accounts get the limit minus what they own', () => {
    expect(computeAllowance(false, 0, 3)).toEqual({
      hasPaidPlan: false,
      limit: 3,
      used: 0,
      remaining: 3,
    });
    expect(computeAllowance(false, 2, 3).remaining).toBe(1);
    expect(computeAllowance(false, 3, 3).remaining).toBe(0);
    // Accounts that already owned more before the cap keep them; remaining floors at 0.
    expect(computeAllowance(false, 7, 3).remaining).toBe(0);
  });

  it('a paid plan is unlimited', () => {
    expect(computeAllowance(true, 12, 3)).toEqual({
      hasPaidPlan: true,
      limit: null,
      used: 12,
      remaining: null,
    });
  });
});

describe('freeUniverseLimit', () => {
  afterEach(() => {
    delete process.env.FREE_UNIVERSE_LIMIT;
  });

  it('defaults to 3', () => {
    expect(freeUniverseLimit()).toBe(3);
  });

  it('reads a whole-number override and ignores junk', () => {
    process.env.FREE_UNIVERSE_LIMIT = '5';
    expect(freeUniverseLimit()).toBe(5);
    process.env.FREE_UNIVERSE_LIMIT = '0';
    expect(freeUniverseLimit()).toBe(0);
    for (const bad of ['-1', '2.5', 'lots', '']) {
      process.env.FREE_UNIVERSE_LIMIT = bad;
      expect(freeUniverseLimit()).toBe(3);
    }
  });
});

describe('creatorIdsFor', () => {
  it('covers the raw uid, the lowercased address and extra wallets, without duplicates', () => {
    expect(creatorIdsFor('0xAbC', ['So1anaWa11et'])).toEqual(['0xAbC', '0xabc', 'So1anaWa11et']);
    expect(creatorIdsFor('0xabc')).toEqual(['0xabc']);
  });
});

describe('universeLimitMessage', () => {
  it('reads naturally', () => {
    expect(universeLimitMessage(3)).toBe(
      'Free accounts can create up to 3 universes. Subscribe to a plan to create more.'
    );
    expect(universeLimitMessage(1)).toContain('up to 1 universe.');
  });
});
