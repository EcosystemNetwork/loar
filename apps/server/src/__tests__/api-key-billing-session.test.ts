/**
 * Billing and account-management procedures must reject API keys.
 * Sibling routers require an explicit scope or a session.
 */
import { describe, expect, it } from 'vitest';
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
      apiKeyId: 'key-low',
      apiKeyPermissions: permissions,
    },
    clientIp: TEST_CLIENT_IP,
  });
}

describe('API keys cannot reach billing or account management', () => {
  const low = ['entities.read', 'credits.read'];

  it('rejects team, treasury, and agent mutations from an API key', async () => {
    const caller = callerWithKey([...low, 'universes.read', 'generation.create']);
    await expect(
      caller.universeTeam.addMember({
        universeId: 'u1',
        memberUid: OWNER.uid,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.universeTreasury.spendFromPool({
        universeId: 'u1',
        generationType: 'image',
        cost: 1,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.aiAgents.create({
        name: 'bot',
        type: 'content_creator',
        description: 'test agent',
        permissions: ['generate_assets'],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects storage, jobs, and mcp reads when the key lacks the required scope', async () => {
    const caller = callerWithKey(['credits.read']);
    await expect(
      caller.storage.uploadDirect({
        data: Buffer.from('hello').toString('base64'),
        filename: 'a.txt',
        mimeType: 'text/plain',
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('generation.create'),
    });
    await expect(caller.jobs.status({ jobId: 'job-1' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('generation.create'),
    });
    await expect(caller.mcp['resources.list']({})).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('entities.read'),
    });
  });
});
