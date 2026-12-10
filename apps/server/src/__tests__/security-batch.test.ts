import { afterEach, describe, expect, it } from 'vitest';
import { solanaSignatureState, assertSolanaExecuted } from '../lib/circle-solana';
import {
  allowedPaymentChainIds,
  canonicalOnchainRef,
  resolvePaymentChainId,
} from '../lib/payment-chains';
import { txClaimDocId } from '../services/tx-verify';
import { platformSubscriptionLoarQuote } from '../routers/platformSubscriptions/platformSubscriptions.routes';
import { assertSubscriptionPayment, tierPriceToWei } from '../lib/subscription-payment';
import { assertSameIdempotencyPayload, IdempotencyPayloadMismatch } from '../lib/tx-idempotency';

const env = { ...process.env };

afterEach(() => {
  process.env = { ...env };
});

describe('solana confirmation', () => {
  it('treats a confirmed transaction with an instruction error as failed', () => {
    const err = { InstructionError: [0, 'Custom'] };
    expect(solanaSignatureState('confirmed', err)).toBe('FAILED');
    expect(solanaSignatureState('finalized', err)).toBe('FAILED');
    expect(solanaSignatureState('confirmed', null)).toBe('COMPLETE');
    expect(solanaSignatureState(undefined, null)).toBe('PENDING');
    expect(() => assertSolanaExecuted('sig', err)).toThrow(/failed on-chain/);
    expect(() => assertSolanaExecuted('sig', null)).not.toThrow();
  });
});

describe('payment chains', () => {
  it('rejects Sepolia on a production deployment', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.PAYMENT_ALLOW_SEPOLIA;
    delete process.env.PAYMENT_CHAIN_IDS;
    expect(allowedPaymentChainIds()).toEqual(new Set([1]));
    expect(() => resolvePaymentChainId(11155111)).toThrow(/not accepted for payment/);
    expect(resolvePaymentChainId(1)).toBe(1);
    expect(resolvePaymentChainId()).toBe(1);
  });

  it('keeps Sepolia when the deployment opts in', () => {
    process.env.NODE_ENV = 'production';
    process.env.PAYMENT_ALLOW_SEPOLIA = 'true';
    delete process.env.PAYMENT_CHAIN_IDS;
    expect(resolvePaymentChainId(11155111)).toBe(11155111);
  });
});

describe('payment claim identity', () => {
  const hash = '0x' + 'ab'.repeat(32);
  const upper = '0x' + 'AB'.repeat(32);

  it('records an omitted production chain id on mainnet, and ignores hash case', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.PAYMENT_ALLOW_SEPOLIA;
    delete process.env.PAYMENT_CHAIN_IDS;
    expect(canonicalOnchainRef(upper)).toBe(hash);
    expect(canonicalOnchainRef('pi_ABC')).toBe('pi_ABC');
    expect(txClaimDocId(undefined, upper)).toBe(`1:${hash}`);
    expect(txClaimDocId(1, hash)).toBe(`1:${hash}`);
    expect(() => txClaimDocId(11155111, hash)).toThrow(/not accepted for payment/);
  });
});

describe('platform LOAR subscription price', () => {
  it('charges twelve discounted months for an annual Business plan', () => {
    const quote = platformSubscriptionLoarQuote(
      { monthlyPriceUsd: 150, annualPriceUsd: 120, monthlyCredits: 8000 },
      'annual'
    );
    expect(quote.periodMonths).toBe(12);
    expect(quote.priceUsd).toBe(1440);
    expect(quote.expectedLoarTokens).toBe(576_000);
    expect(quote.credits).toBe(96_000);
  });

  it('charges a single month at the monthly rate', () => {
    const quote = platformSubscriptionLoarQuote(
      { monthlyPriceUsd: 150, annualPriceUsd: 120, monthlyCredits: 8000 },
      'monthly'
    );
    expect(quote.priceUsd).toBe(150);
    expect(quote.expectedLoarTokens).toBe(60_000);
    expect(quote.credits).toBe(8000);
  });
});

describe('quest credit grants', () => {
  it('rejects self-reported progress and api-key reward claims', async () => {
    const { router } = await import('../lib/trpc');
    const { questsRouter } = await import('../routers/quests/quests.routes');
    const app = router({ quests: questsRouter });
    const human = app.createCaller({
      user: {
        uid: 'human',
        email: 'h@example.com',
        address: '0x1111111111111111111111111111111111111111',
      },
      clientIp: '127.0.0.1',
    } as never);
    await expect(
      human.quests.trackProgress({ questId: 'invite_friend', increment: 1 })
    ).rejects.toThrow(/Admin access required/);

    const agent = app.createCaller({
      user: {
        uid: 'agent',
        email: 'a@example.com',
        address: '0x1111111111111111111111111111111111111111',
        apiKeyId: 'key-1',
      },
      clientIp: '127.0.0.1',
    } as never);
    await expect(agent.quests.claimReward({ questId: 'invite_friend' })).rejects.toThrow(/session/);
    await expect(agent.quests.recordReferral({ referralCode: 'LOAR-TEST' })).rejects.toThrow(
      /session/
    );
    await expect(agent.quests.getAffiliateCode()).rejects.toThrow(/session/);
    await expect(agent.quests.dailyCheckin()).rejects.toThrow(/session/);
  });
});

describe('subscription payment', () => {
  const treasury = '0x1111111111111111111111111111111111111111';
  const payer = '0x2222222222222222222222222222222222222222';
  const txHash = '0x' + 'ab'.repeat(32);

  it('rejects a paid tier backed only by a caller-supplied hash and amount', () => {
    expect(() =>
      assertSubscriptionPayment({
        tier: 'VIP',
        months: 12,
        pricePerMonthWei: 10n ** 16n,
        txHash,
        amount: '0',
        receiptStatus: null,
        treasury,
        payer,
      })
    ).toThrow(/not confirmed/);
  });

  it('accepts a receipt that paid the treasury the tier price', () => {
    const gross = assertSubscriptionPayment({
      tier: 'VIP',
      months: 2,
      pricePerMonthWei: 5n,
      txHash,
      amount: '999',
      receiptStatus: 'success',
      txTo: treasury,
      txFrom: payer,
      txValueWei: 10n,
      treasury,
      payer,
    });
    expect(gross.grossWei).toBe(10n);
  });

  it('reads the tier editor ETH price as wei', () => {
    expect(tierPriceToWei('0.005')).toBe(5_000_000_000_000_000n);
    expect(tierPriceToWei('5')).toBe(5_000_000_000_000_000_000n);
    expect(tierPriceToWei('5000000000000000')).toBe(5_000_000_000_000_000n);
    expect(() => tierPriceToWei('not-a-number')).toThrow(/not a valid ETH amount/);
  });

  it('does not let a free tier carry a fabricated amount', () => {
    expect(() =>
      assertSubscriptionPayment({
        tier: 'FREE',
        months: 1,
        pricePerMonthWei: 0n,
        txHash: 'free',
        amount: '100',
        treasury,
      })
    ).toThrow(/cannot declare a payment amount/);
  });
});

describe('idempotency payload binding', () => {
  it('rejects reuse of a key for a different payload', () => {
    expect(() => assertSameIdempotencyPayload('hash-a', 'hash-b')).toThrow(
      IdempotencyPayloadMismatch
    );
    expect(() => assertSameIdempotencyPayload('hash-a', 'hash-a')).not.toThrow();
  });
});
