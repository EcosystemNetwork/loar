import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./firebase', () => ({
  db: null,
  firebaseAvailable: false,
}));

const {
  registerAgentSubname,
  listAgentSubnamesByOwner,
  isValidLabel,
  isReservedLabel,
  resetAgentSubnameRegistryForTests,
  resetAgentSubnameClaimWindowsForTests,
  MAX_AGENT_SUBNAMES_PER_OWNER,
  MAX_AGENT_SUBNAME_CLAIMS_PER_WINDOW,
} = await import('./ens-agent-registry');

const OWNER = '0xAbCdEf0000000000000000000000000000000001';
const OTHER = '0x1111111111111111111111111111111111111111';

describe('ens agent subname registry', () => {
  beforeEach(() => {
    resetAgentSubnameRegistryForTests();
  });

  it('rejects reserved labels', async () => {
    expect(isReservedLabel('www')).toBe(true);
    expect(isValidLabel('www')).toBe(false);
    await expect(
      registerAgentSubname({
        label: 'Admin',
        address: OWNER,
        aiAgentId: 'agent-1',
        ownerUid: OWNER,
      })
    ).rejects.toThrow(/reserved/);
  });

  it('normalizes ownerUid so mixed-case claims list under the lowercase owner', async () => {
    await registerAgentSubname({
      label: 'showrunner',
      address: OWNER,
      aiAgentId: 'agent-1',
      ownerUid: OWNER,
    });

    const listed = await listAgentSubnamesByOwner(OWNER.toLowerCase());
    expect(listed).toHaveLength(1);
    expect(listed[0].ownerUid).toBe(OWNER.toLowerCase());
    expect(listed[0].label).toBe('showrunner');
  });

  it('caps the number of subnames per owner', async () => {
    for (let i = 0; i < MAX_AGENT_SUBNAMES_PER_OWNER; i++) {
      resetAgentSubnameClaimWindowsForTests();
      await registerAgentSubname({
        label: `agent-${i}`,
        address: OWNER,
        aiAgentId: `agent-${i}`,
        ownerUid: OWNER,
      });
    }

    await expect(
      registerAgentSubname({
        label: 'one-too-many',
        address: OWNER,
        aiAgentId: 'agent-extra',
        ownerUid: OWNER,
      })
    ).rejects.toThrow(/maximum/);
  });

  it('rate-limits new claims per owner', async () => {
    for (let i = 0; i < MAX_AGENT_SUBNAME_CLAIMS_PER_WINDOW; i++) {
      await registerAgentSubname({
        label: `rate-${i}`,
        address: OWNER,
        aiAgentId: `agent-${i}`,
        ownerUid: OWNER,
      });
    }

    await expect(
      registerAgentSubname({
        label: 'rate-overflow',
        address: OWNER,
        aiAgentId: 'agent-overflow',
        ownerUid: OWNER,
      })
    ).rejects.toThrow(/rate limit/);
  });

  it('lets the same owner update an existing label without consuming a new slot', async () => {
    await registerAgentSubname({
      label: 'showrunner',
      address: OWNER,
      aiAgentId: 'agent-1',
      ownerUid: OWNER,
      texts: { description: 'first' },
    });
    const updated = await registerAgentSubname({
      label: 'showrunner',
      address: OWNER,
      aiAgentId: 'agent-1',
      ownerUid: OWNER.toLowerCase(),
      texts: { description: 'second' },
    });
    expect(updated.texts.description).toBe('second');
    expect(await listAgentSubnamesByOwner(OWNER)).toHaveLength(1);
  });

  it('refuses a different owner hijacking a claimed label', async () => {
    await registerAgentSubname({
      label: 'showrunner',
      address: OWNER,
      aiAgentId: 'agent-1',
      ownerUid: OWNER,
    });
    await expect(
      registerAgentSubname({
        label: 'showrunner',
        address: OTHER,
        aiAgentId: 'agent-2',
        ownerUid: OTHER,
      })
    ).rejects.toThrow(/already claimed/);
  });
});
