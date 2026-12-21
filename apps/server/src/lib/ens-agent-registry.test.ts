import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerAgentSubname,
  resetAgentSubnameMemory,
  MAX_AGENT_SUBNAMES_PER_OWNER,
} from './ens-agent-registry';

vi.mock('./firebase', () => ({
  db: null,
  firebaseAvailable: false,
}));

describe('ens agent subname registry', () => {
  beforeEach(() => {
    resetAgentSubnameMemory();
  });

  it('rejects reserved labels', async () => {
    await expect(
      registerAgentSubname({
        label: 'admin',
        address: '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
        aiAgentId: 'agent-1',
        ownerUid: 'user-1',
      })
    ).rejects.toThrow(/reserved/);
  });

  it('caps claims per owner', async () => {
    for (let i = 0; i < MAX_AGENT_SUBNAMES_PER_OWNER; i++) {
      await registerAgentSubname({
        label: `agent-${i}`,
        address: '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
        aiAgentId: `id-${i}`,
        ownerUid: 'user-1',
      });
    }
    await expect(
      registerAgentSubname({
        label: 'one-too-many',
        address: '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
        aiAgentId: 'id-x',
        ownerUid: 'user-1',
      })
    ).rejects.toThrow(/at most/);
  });

  it('lets the same owner update an existing label without counting as a new claim', async () => {
    await registerAgentSubname({
      label: 'showrunner',
      address: '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
      aiAgentId: 'id-1',
      ownerUid: 'user-1',
    });
    const updated = await registerAgentSubname({
      label: 'showrunner',
      address: '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
      aiAgentId: 'id-1',
      ownerUid: 'user-1',
      texts: { description: 'updated' },
    });
    expect(updated.texts.description).toBe('updated');
  });
});
