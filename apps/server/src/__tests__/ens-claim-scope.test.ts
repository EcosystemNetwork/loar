import { describe, expect, it } from 'vitest';
import { appRouter } from '../routers/index';

const TEST_CLIENT_IP = '127.0.0.1';
const OWNER = {
  uid: '0x1234567890abcdef1234567890abcdef12345678',
  address: '0x1234567890abcdef1234567890abcdef12345678',
};

function callerWithKey(permissions: string[]) {
  return appRouter.createCaller({
    user: {
      ...OWNER,
      apiKeyId: 'key-1',
      apiKeyPermissions: permissions,
    },
    clientIp: TEST_CLIENT_IP,
  });
}

describe('ens.claimAgentSubname authorization', () => {
  it('rejects a default hosted-style key without ens.claim', async () => {
    const caller = callerWithKey(['entities.read', 'entities.update', 'credits.read']);
    await expect(
      caller.ens.claimAgentSubname({
        label: 'showrunner',
        aiAgentId: 'agent-1',
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('ens.claim'),
    });
  });

  it('rejects a reserved label even when the caller holds ens.claim', async () => {
    const caller = callerWithKey(['ens.claim']);
    await expect(
      caller.ens.claimAgentSubname({
        label: 'www',
        aiAgentId: 'agent-1',
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('rejects an unsafe mcpEndpoint', async () => {
    const caller = callerWithKey(['ens.claim']);
    await expect(
      caller.ens.claimAgentSubname({
        label: 'showrunner',
        aiAgentId: 'agent-1',
        mcpEndpoint: 'https://127.0.0.1/mcp',
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('rejects claiming a subname for an agent the caller does not own', async () => {
    const caller = callerWithKey(['ens.claim']);
    // Global Firestore mock reports the agent doc as missing.
    await expect(
      caller.ens.claimAgentSubname({
        label: 'showrunner',
        aiAgentId: 'someone-elses-agent',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
