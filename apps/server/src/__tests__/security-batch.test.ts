import { describe, expect, it } from 'vitest';
import { platformSubscriptionQuote } from '../routers/platformSubscriptions/platformSubscriptions.routes';

describe('platform subscription price', () => {
  const plan = { monthlyPriceUsd: 150, annualPriceUsd: 120, monthlyCredits: 8000 };

  it('charges twelve discounted months for an annual Business plan', () => {
    expect(platformSubscriptionQuote(plan, 'annual')).toMatchObject({
      periodMonths: 12,
      priceUsd: 1440,
      credits: 96_000,
    });
  });

  it('charges a single month at the monthly rate', () => {
    expect(platformSubscriptionQuote(plan, 'monthly')).toMatchObject({
      priceUsd: 150,
      credits: 8000,
    });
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
