/**
 * Revenue-critical module integration tests.
 * These routers handle money flows and must be tested thoroughly:
 * marketplace, subscriptions, credits, licensing, analytics, ads,
 * universeTreasury, and admin-only authorization enforcement.
 */
import { describe, it, expect } from 'vitest';
import { TRPCError } from '@trpc/server';
import { createPublicCaller, createAuthCaller, createAdminCaller } from './helpers';

// ---------------------------------------------------------------------------
// marketplace (canon submissions & voting)
// ---------------------------------------------------------------------------
describe('marketplace router', () => {
  it('getByUniverse is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.marketplace.getByUniverse({
      universeId: 'test-universe',
      status: 'ALL',
    });
    expect(result).toBeDefined();
  });

  it('getCanon is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.marketplace.getCanon({ universeId: 'test-universe' });
    expect(Array.isArray(result)).toBe(true);
  });

  it('submit rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.marketplace.submit({
        universeId: 'u1',
        submissionType: 'CHARACTER',
        title: 'New character',
        description: 'A test character submission for canon voting',
        contentHash: 'hash123',
        metadataURI: 'ipfs://meta',
      })
    ).rejects.toThrow(TRPCError);
  });

  it('vote rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.marketplace.vote({
        submissionId: 'sub1',
        support: true,
      })
    ).rejects.toThrow(TRPCError);
  });

  it('mySubmissions rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.marketplace.mySubmissions()).rejects.toThrow(TRPCError);
  });

  it('submit validates input schema', async () => {
    const caller = createAuthCaller();
    await expect(
      caller.marketplace.submit({
        universeId: 'u1',
        submissionType: 'CHARACTER',
        title: '',
        description: 'short',
        contentHash: 'hash',
        metadataURI: 'ipfs://meta',
      })
    ).rejects.toThrow(); // title too short / description too short
  });
});

// ---------------------------------------------------------------------------
// subscriptions
// ---------------------------------------------------------------------------
describe('subscriptions router', () => {
  it('getTiers is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.subscriptions.getTiers({ universeId: 'test-universe' });
    expect(Array.isArray(result)).toBe(true);
  });

  it('hasAccess is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.subscriptions.hasAccess({
      uid: 'user1',
      universeId: 'test-universe',
    });
    expect(result).toHaveProperty('hasAccess');
  });

  it('getUniverseStats is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.subscriptions.getUniverseStats({ universeId: 'test-universe' });
    expect(result).toBeDefined();
  });

  it('subscribe rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.subscriptions.subscribe({
        universeId: 'u1',
        tier: 'BASIC',
        months: 1,
      })
    ).rejects.toThrow(TRPCError);
  });

  it('configureTier rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.subscriptions.configureTier({
        universeId: 'u1',
        tier: 'BASIC',
        pricePerMonth: '0',
      })
    ).rejects.toThrow(TRPCError);
  });

  it('mySubscriptions rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.subscriptions.mySubscriptions()).rejects.toThrow(TRPCError);
  });
});

// ---------------------------------------------------------------------------
// credits
// ---------------------------------------------------------------------------
describe('credits router', () => {
  it('getPackages is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.credits.getPackages();
    expect(Array.isArray(result)).toBe(true);
  });

  it('getCosts is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.credits.getCosts();
    expect(result).toBeDefined();
  });

  it('getBalance rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.credits.getBalance()).rejects.toThrow(TRPCError);
  });

  it('spend rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.credits.spend({
        generationType: 'image',
      })
    ).rejects.toThrow(TRPCError);
  });

  it('grant rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.credits.grant({
        targetUid: 'user2',
        credits: 100,
        reason: 'beta reward',
      })
    ).rejects.toThrow(TRPCError);
  });
});

// ---------------------------------------------------------------------------
// analytics
// ---------------------------------------------------------------------------
describe('analytics router', () => {
  it('recordView is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.analytics.recordView({
      universeId: 'u1',
      episodeId: 'ep1',
    });
    expect(result).toHaveProperty('ok', true);
  });

  it('recordEngagement is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.analytics.recordEngagement({
      universeId: 'u1',
      episodeId: 'ep1',
      type: 'like',
    });
    expect(result).toHaveProperty('ok', true);
  });

  it('getTrending is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.analytics.getTrending({ limit: 5 });
    expect(Array.isArray(result)).toBe(true);
  });

  it('getPlatformStats is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.analytics.getPlatformStats();
    expect(result).toBeDefined();
  });

  it('exportUniverseData rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.analytics.exportUniverseData({ universeId: 'u1' })).rejects.toThrow(
      TRPCError
    );
  });
});

// ---------------------------------------------------------------------------
// ads
// ---------------------------------------------------------------------------
// credits — admin-only route enforcement
// ---------------------------------------------------------------------------
describe('credits admin authorization', () => {
  it('grant rejects authenticated non-admin callers with FORBIDDEN', async () => {
    const caller = createAuthCaller(); // non-admin address
    await expect(
      caller.credits.grant({
        targetUid: 'user2',
        credits: 100,
        reason: 'should not work',
      })
    ).rejects.toThrow(TRPCError);

    try {
      await caller.credits.grant({
        targetUid: 'user2',
        credits: 100,
        reason: 'should not work',
      });
    } catch (e: any) {
      expect(e.code).toBe('FORBIDDEN');
    }
  });

  it('grant succeeds for admin callers', async () => {
    const caller = createAdminCaller();
    const result = await caller.credits.grant({
      targetUid: 'user2',
      credits: 50,
      reason: 'admin grant test',
    });
    expect(result).toHaveProperty('ok', true);
  });
});

// ---------------------------------------------------------------------------
// universeTreasury — authorization enforcement
// ---------------------------------------------------------------------------
describe('universeTreasury router', () => {
  it('getPoolBalance is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.universeTreasury.getPoolBalance({
      universeId: 'test-universe',
    });
    expect(result).toHaveProperty('balance');
  });

  it('spendFromPool rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.universeTreasury.spendFromPool({
        universeId: 'u1',
        generationType: 'image',
        cost: 3,
      })
    ).rejects.toThrow(TRPCError);
  });

  it('spendFromPool rejects non-team-member callers', async () => {
    const caller = createAuthCaller(); // isUniverseAdmin=false, getMembership=null
    await expect(
      caller.universeTreasury.spendFromPool({
        universeId: 'u1',
        generationType: 'image',
        cost: 3,
      })
    ).rejects.toThrow('not an active team member');
  });

  it('allocateToMember rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.universeTreasury.allocateToMember({
        universeId: 'u1',
        memberUid: 'member1',
        credits: 50,
      })
    ).rejects.toThrow(TRPCError);
  });

  it('allocateToMember rejects authenticated non-admin callers', async () => {
    const caller = createAuthCaller();
    await expect(
      caller.universeTreasury.allocateToMember({
        universeId: 'u1',
        memberUid: 'member1',
        credits: 50,
      })
    ).rejects.toThrow('Only the universe admin can allocate');
  });

  it('getPoolHistory rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.universeTreasury.getPoolHistory({
        universeId: 'u1',
      })
    ).rejects.toThrow(TRPCError);
  });

  it('getPoolHistory rejects non-team-member callers', async () => {
    const caller = createAuthCaller(); // isUniverseAdmin=false, getMembership=null
    await expect(
      caller.universeTreasury.getPoolHistory({
        universeId: 'u1',
      })
    ).rejects.toThrow('Only universe admins and team members');
  });
});
