/**
 * Regression tests for the December 2026 Critical + High findings:
 * generation refund mint, Stripe PI replay, subscription clawback,
 * captions takeover, persona prompt leak, canon license fee/tx,
 * Safe threshold, and splits authorization.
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
import {
  receiptHasCanonLicensed,
  resolveCanonLicenseFeeWei,
  splitCanonLicenseFee,
} from '../lib/canon-license-fee';
import { vi } from 'vitest';
import { safeCallerMayAdmin, safeThresholdAllowsEoaAdmin } from '../lib/safe-threshold';
import {
  assertSplitsAuthorized,
  callerOwnsContent,
  requireNonEmptyUniverseId,
} from '../lib/splits-auth';
import { buildBuyContentIx, anchorDiscriminator } from '../lib/anchor-ix';
import { PublicKey } from '@solana/web3.js';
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

describe('6. marketplace.licenseCanon fee and tx trust', () => {
  it('uses the on-chain fee, never a client-supplied amount, and splits platform bps', () => {
    expect(resolveCanonLicenseFeeWei({ onchainFeeWei: 10n ** 16n, submissionFeeWei: '1' })).toBe(
      10n ** 16n
    );
    expect(resolveCanonLicenseFeeWei({ submissionFeeWei: '42' })).toBe(42n);
    expect(() => resolveCanonLicenseFeeWei({})).toThrow(/not configured/);
    expect(splitCanonLicenseFee(10_000n, 1500)).toEqual({
      platformFeeWei: 1500n,
      creatorReceivesWei: 8500n,
    });
  });

  it('accepts only a CanonLicensed receipt for the requested submission and licensee', async () => {
    const { encodeAbiParameters, encodeEventTopics, parseAbiItem } =
      await vi.importActual<typeof import('viem')>('viem');
    const contract = '0xDc5998C5e334345Ac3Aa9a9c6e141f471e929c81';
    const licensee = '0x1111111111111111111111111111111111111111';
    const event = parseAbiItem(
      'event CanonLicensed(uint256 indexed licenseId, uint256 submissionId, address licensee, uint256 fee)'
    );
    const topics = encodeEventTopics({
      abi: [event],
      eventName: 'CanonLicensed',
      args: { licenseId: 1n },
    });
    const data = encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }],
      [9n, licensee as `0x${string}`, 10n ** 16n]
    );
    const receipt = {
      logs: [{ address: contract, data, topics: topics as string[] }],
    };
    expect(receiptHasCanonLicensed(receipt, { contract, submissionId: 9n, licensee })).toBe(true);
    expect(receiptHasCanonLicensed(receipt, { contract, submissionId: 8n, licensee })).toBe(false);
    expect(receiptHasCanonLicensed({ logs: [] }, { contract, submissionId: 9n, licensee })).toBe(
      false
    );
  });
});

describe('7. Safe multisig threshold', () => {
  const safe = '0xSafeSafeSafeSafeSafeSafeSafeSafeSafeSafe';
  const owner = '0xOwnerOwnerOwnerOwnerOwnerOwnerOwnerOwner';

  it('grants EOA admin only for a 1-of-N Safe; N-of-M requires the Safe itself', () => {
    expect(safeThresholdAllowsEoaAdmin(1n)).toBe(true);
    expect(safeThresholdAllowsEoaAdmin(2n)).toBe(false);
    expect(
      safeCallerMayAdmin({
        caller: owner,
        safeAddress: safe,
        owners: [owner],
        threshold: 1n,
      })
    ).toBe(true);
    expect(
      safeCallerMayAdmin({
        caller: owner,
        safeAddress: safe,
        owners: [owner, '0xother'],
        threshold: 2n,
      })
    ).toBe(false);
    expect(
      safeCallerMayAdmin({
        caller: safe,
        safeAddress: safe,
        owners: [owner],
        threshold: 2n,
      })
    ).toBe(true);
  });
});

describe('8. splits prepare/confirm authorization', () => {
  it('requires a non-empty universeId and owner-or-admin authorization', () => {
    expect(requireNonEmptyUniverseId('0xabc')).toBe('0xabc');
    expect(() => requireNonEmptyUniverseId('')).toThrow(/universeId/);
    expect(() => requireNonEmptyUniverseId('   ')).toThrow(/universeId/);
    expect(() => requireNonEmptyUniverseId(undefined)).toThrow(/universeId/);

    expect(callerOwnsContent({ creatorUid: 'alice' }, { uid: 'alice' })).toBe(true);
    expect(callerOwnsContent({ creatorAddress: '0xAbC' }, { uid: 'other', address: '0xabc' })).toBe(
      true
    );
    expect(callerOwnsContent({ creatorUid: 'alice' }, { uid: 'mallory' })).toBe(false);

    expect(() => assertSplitsAuthorized({ isOwner: false, isAdmin: false })).toThrow(
      /owner or universe admin/
    );
    expect(() => assertSplitsAuthorized({ isOwner: true, isAdmin: false })).not.toThrow();
    expect(() => assertSplitsAuthorized({ isOwner: false, isAdmin: true })).not.toThrow();
  });
});

describe('9. Solana buy_content max_price encoding', () => {
  it('appends the u64 max_price argument after the buy_content discriminator', () => {
    const buyer = PublicKey.unique();
    const creator = PublicKey.unique();
    const programId = PublicKey.unique();
    const ix = buildBuyContentIx({
      programId,
      rightsProgramId: PublicKey.unique(),
      buyer,
      creator,
      contentHash: Buffer.alloc(32, 7),
      maxPrice: 123456789n,
    });
    const disc = anchorDiscriminator('buy_content');
    expect(ix.data.subarray(0, 8).equals(disc)).toBe(true);
    expect(ix.data.readBigUInt64LE(8)).toBe(123456789n);
    expect(ix.data.length).toBe(16);
  });
});
