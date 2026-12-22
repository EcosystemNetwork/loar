/**
 * Regression: API-key callers must present the matching scope for key
 * management and credit spends. A read-only key must not mint keys, revoke
 * sibling keys, or spend credits.
 */
import { describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { appRouter } from '../routers/index';

const TEST_CLIENT_IP = '127.0.0.1';
const OWNER = {
  uid: '0x1234567890abcdef1234567890abcdef12345678',
  address: '0x1234567890abcdef1234567890abcdef12345678',
  email: 'owner@example.com',
};

function callerWithKey(permissions: string[]) {
  return appRouter.createCaller({
    user: {
      ...OWNER,
      apiKeyId: 'key-readonly',
      apiKeyPermissions: permissions,
    },
    clientIp: TEST_CLIENT_IP,
  });
}

function sessionCaller() {
  return appRouter.createCaller({
    user: OWNER,
    clientIp: TEST_CLIENT_IP,
  });
}

describe('API key scope enforcement', () => {
  it('rejects a read-only key creating a new API key', async () => {
    const caller = callerWithKey(['entities.read', 'credits.read']);
    await expect(
      caller.apiKeys.create({
        name: 'escalated',
        permissions: ['entities.read'],
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('apiKeys.manage'),
    });
  });

  it('rejects a read-only key revoking another key', async () => {
    const caller = callerWithKey(['entities.read']);
    await expect(caller.apiKeys.revoke({ keyId: 'other-key' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('apiKeys.manage'),
    });
  });

  it('rejects a read-only key listing or deleting keys', async () => {
    const caller = callerWithKey(['entities.read', 'credits.read']);
    await expect(caller.apiKeys.list()).rejects.toBeInstanceOf(TRPCError);
    await expect(caller.apiKeys.deleteRevoked({})).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('rejects a read-only key spending credits', async () => {
    const caller = callerWithKey(['entities.read', 'credits.read']);
    await expect(caller.credits.spend({ generationType: 'image' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('credits.spend'),
    });
  });

  it('allows a session user to reach key management and credit spend', async () => {
    const caller = sessionCaller();
    // Session callers have no apiKeyPermissions, so hasScope lets them through.
    // The mutation may still fail later on the Firestore mock, but not with
    // a missing-scope FORBIDDEN.
    await expect(
      caller.apiKeys.create({
        name: 'session-key',
        permissions: ['entities.read'],
      })
    ).resolves.toMatchObject({ name: 'session-key' });

    await expect(caller.credits.spend({ generationType: 'image' })).resolves.toMatchObject({
      ok: true,
    });
  });

  it('allows a key that holds apiKeys.manage and credits.spend', async () => {
    const caller = callerWithKey(['apiKeys.manage', 'credits.spend', 'entities.read']);
    await expect(
      caller.apiKeys.create({
        name: 'managed',
        permissions: ['entities.read'],
      })
    ).resolves.toMatchObject({ name: 'managed' });
    await expect(caller.credits.spend({ generationType: 'image' })).resolves.toMatchObject({
      ok: true,
    });
  });

  it('rejects a read-only key on remaining sensitive mutations', async () => {
    const caller = callerWithKey(['entities.read', 'credits.read']);
    await expect(
      caller.credits.purchaseWithBalance({ packageId: 'starter' })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('credits.spend'),
    });
    await expect(
      caller.universeTreasury.spendFromPool({
        universeId: 'uni-1',
        generationType: 'image',
        cost: 1,
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('credits.spend'),
    });
    await expect(
      caller.universeTreasury.allocateToMember({
        universeId: 'uni-1',
        memberUid: OWNER.uid,
        credits: 1,
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('session'),
    });
    await expect(
      caller.splits.setConfig({ universeId: 'uni-1', universeCreatorBps: 1000 })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('session'),
    });
    await expect(
      caller.subscriptions.configureTier({
        universeId: 'uni-1',
        tier: 'BASIC',
        pricePerMonth: '0',
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('session'),
    });
    await expect(caller.providers.listKeys()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('session'),
    });
    await expect(caller.providers.testKey({ provider: 'openai' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('session'),
    });
    await expect(
      caller.royaltySplits.setPolicy({
        universeId: 'uni-1',
        config: {
          byRightsClass: { fan: 'decay_7030', original: 'current_only', licensed: 'equal_share' },
          maxDepth: 4,
          minShareBps: 500,
        },
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('still refuses privilege escalation when the key can manage keys', async () => {
    const caller = callerWithKey(['apiKeys.manage', 'entities.read']);
    await expect(
      caller.apiKeys.create({
        name: 'too-wide',
        permissions: ['entities.read', 'generation.video'],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
