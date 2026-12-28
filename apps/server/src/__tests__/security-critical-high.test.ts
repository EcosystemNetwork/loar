/**
 * Regression tests for the December 2026 Critical + High findings:
 * generation refund mint, Stripe PI replay, subscription clawback,
 * captions takeover and persona prompt leak.
 */
import { describe, expect, it } from 'vitest';
import {
  actualDebitedAmount,
  clampMinCreditsPerGen,
  generationRefundCredits,
  MAX_MIN_CREDITS_PER_GEN,
} from '../lib/generation-credits';
import { paymentIntentClaimDecision } from '../lib/stripe-payment-claim';
import {
  clawbackDebit,
  subscriptionGrantCredits,
  subscriptionGrantMatchesPayment,
} from '../lib/subscription-clawback';
import { captionProjectWriteDecision } from '../lib/caption-project-auth';
import {
  redactPersonaProfile,
  redactPersonaVersion,
  versionDealAllowsPaidFields,
} from '../lib/persona-redact';
import type { PersonaProfile, PersonaVersion } from '../routers/entities/entities.types';

describe('1. generation refund mint', () => {
  it('debits only the available balance and refunds that amount, never the quote', () => {
    expect(actualDebitedAmount(0, 25)).toBe(0);
    expect(actualDebitedAmount(7, 25)).toBe(7);
    expect(actualDebitedAmount(40, 25)).toBe(25);

    // Empty balance: quoted 25, actually took 0 → refund 0 (no mint).
    expect(generationRefundCredits({ creditsCharged: 25, actualDebited: 0 })).toBe(0);
    expect(generationRefundCredits({ creditsCharged: 25, actualDebited: 7 })).toBe(7);
    // Legacy records without actualDebited must not refund the full quote.
    expect(generationRefundCredits({ creditsCharged: 25 })).toBe(0);
  });

  it('caps minCreditsPerGen so a universe cannot inflate the debit without bound', () => {
    expect(clampMinCreditsPerGen(0)).toBe(0);
    expect(clampMinCreditsPerGen(12)).toBe(12);
    expect(clampMinCreditsPerGen(MAX_MIN_CREDITS_PER_GEN + 50)).toBe(MAX_MIN_CREDITS_PER_GEN);
    expect(clampMinCreditsPerGen(-3)).toBe(0);
  });
});

describe('2. Stripe PaymentIntent cross-flow replay', () => {
  const pi = 'pi_shared';

  it('lets the same user retry the same purpose and rejects every other redemption', () => {
    expect(
      paymentIntentClaimDecision(undefined, {
        paymentIntentId: pi,
        purpose: 'credits:starter',
        callerUid: 'alice',
      })
    ).toBe('fresh');

    expect(
      paymentIntentClaimDecision(
        { purpose: 'credits:starter', callerUid: 'alice' },
        { paymentIntentId: pi, purpose: 'credits:starter', callerUid: 'alice' }
      )
    ).toBe('idempotent');

    expect(() =>
      paymentIntentClaimDecision(
        { purpose: 'credits:starter', callerUid: 'alice' },
        {
          paymentIntentId: pi,
          purpose: 'treasury:fund:0xabc',
          callerUid: 'alice',
          replay: 'reject',
        }
      )
    ).toThrow(/already been used/);

    expect(() =>
      paymentIntentClaimDecision(
        { purpose: 'credits:starter', callerUid: 'alice' },
        { paymentIntentId: pi, purpose: 'credits:starter', callerUid: 'bob' }
      )
    ).toThrow(/already been used/);
  });
});

describe('3. subscription credit clawback', () => {
  it('matches a grant by PaymentIntent, invoice, or charge and claws back idempotently', () => {
    const grant = {
      uid: 'alice',
      type: 'subscription_purchase',
      totalCredits: 500,
      stripePaymentIntentId: 'pi_sub',
      stripeInvoiceId: 'in_1',
      stripeChargeId: 'ch_1',
    };
    expect(subscriptionGrantMatchesPayment(grant, { paymentIntentId: 'pi_sub' })).toBe(true);
    expect(subscriptionGrantMatchesPayment(grant, { invoiceId: 'in_1' })).toBe(true);
    expect(subscriptionGrantMatchesPayment(grant, { chargeId: 'ch_1' })).toBe(true);
    expect(subscriptionGrantMatchesPayment(grant, { paymentIntentId: 'pi_other' })).toBe(false);
    expect(
      subscriptionGrantMatchesPayment({ ...grant, type: 'purchase' }, { paymentIntentId: 'pi_sub' })
    ).toBe(false);
    expect(subscriptionGrantCredits(grant)).toBe(500);
    expect(clawbackDebit(120, 500)).toEqual({ newBalance: 0, clawedBack: 120 });
    expect(clawbackDebit(800, 500)).toEqual({ newBalance: 300, clawedBack: 500 });
  });
});

describe('4. captions.transcribe project takeover', () => {
  it("refuses to write another user's project and allows the owner to refresh", () => {
    expect(captionProjectWriteDecision(undefined, 'alice')).toBe('create');
    expect(captionProjectWriteDecision({ userId: 'alice' }, 'alice')).toBe('update');
    expect(() => captionProjectWriteDecision({ userId: 'alice' }, 'mallory')).toThrow(/do not own/);
  });
});

describe('5. persona.listVersions paid prompt leak', () => {
  const profile = {
    bio: 'public bio',
    systemPrompt: 'SECRET STEERING PROMPT',
    redLines: ['never say X'],
  } as PersonaProfile;
  const version = {
    version: 1,
    active: true,
    profile,
  } as PersonaVersion;

  it('strips systemPrompt and redLines the same way get/getVersion do', () => {
    const redacted = redactPersonaVersion(version);
    expect(redacted.profile.systemPrompt).toBe('');
    expect(redacted.profile.redLines).toBeUndefined();
    expect(redacted.profile.bio).toBe('public bio');
    expect(redactPersonaProfile(profile)?.systemPrompt).toBe('');
  });

  it('lets a buyer with a version-pinned deal keep paid fields', () => {
    expect(
      versionDealAllowsPaidFields({ personaVersionIdAtSale: 'v2' }, { active: false }, 'v2')
    ).toBe(true);
    expect(
      versionDealAllowsPaidFields({ personaVersionIdAtSale: 'v1' }, { active: true }, 'v2')
    ).toBe(false);
    expect(versionDealAllowsPaidFields({}, { active: true }, 'v2')).toBe(true);
  });
});
