import { describe, expect, it, vi } from 'vitest';

const listAgents = vi.hoisted(() => vi.fn());
vi.mock('../services/gpu-agent/store', async (original) => ({
  ...(await original<typeof import('../services/gpu-agent/store')>()),
  createGpuStore: () => ({ listAgents }),
}));

import { appRouter } from '../routers/index';
import { API_KEY_SCOPES } from '../lib/apiKeys';
import { gpuCapabilities } from '../services/gpu-agent/capabilities';

const agent = (over: Record<string, unknown> = {}) =>
  ({
    id: 'secret-agent-id',
    name: 'Studio PC',
    gpuName: 'RTX 3080',
    vramMb: 10_240,
    online: true,
    workflows: ['flux2-klein-4b', 'wan22-5b-fast-t2v', 'kokoro-82m'],
    lastSeenAt: null,
    completedJobs: 3,
    ...over,
  }) as any;
const ready = (r: ReturnType<typeof gpuCapabilities>) =>
  r.models.filter((m) => m.ready).map((m) => m.modelId);

describe('gpu capabilities', () => {
  it('lists what a small card can make, and why it cannot make the rest', () => {
    const r = gpuCapabilities([agent()]);
    expect(r.connected).toBe(true);
    expect(ready(r)).toEqual(['local-flux2-klein', 'comfy-wan-t2v', 'kokoro-82m']);
    const by = (id: string) => r.models.find((m) => m.modelId === id)!;
    expect(by('comfy-wan-t2v').maxResolution).toBe('480p');
    expect(by('comfy-wan-i2v').reason).toMatch(/16 GB/);
    expect(by('chatterbox').reason).toMatch(/voice install chatterbox/);
    expect(by('local-ace-step').reason).toBeTruthy();
  });

  it('has nothing ready while the machine is off or none is connected', () => {
    for (const agents of [[], [agent({ online: false })]]) {
      const r = gpuCapabilities(agents);
      expect(r.connected).toBe(false);
      expect(ready(r)).toEqual([]);
      expect(r.models.every((m) => m.reason?.includes('not connected'))).toBe(true);
    }
  });

  it('names procedures and scopes that exist', () => {
    const procedures = appRouter._def.procedures as Record<string, unknown>;
    for (const m of gpuCapabilities([]).models) {
      expect(procedures[m.procedure], m.procedure).toBeDefined();
      expect(API_KEY_SCOPES).toHaveProperty([m.scope]);
    }
  });

  it('answers an API key about its owner’s machines only, but will not let it connect one', async () => {
    listAgents.mockResolvedValue([agent()]);
    const caller = appRouter.createCaller({
      user: {
        uid: 'alice',
        address: 'alice',
        apiKeyId: 'k',
        apiKeyPermissions: ['entities.read', 'generation.image'],
      },
      clientIp: '127.0.0.1',
    } as any);
    const r = await caller.gpu.capabilities();
    expect(listAgents).toHaveBeenCalledWith('alice');
    expect(r.connected).toBe(true);
    expect(JSON.stringify(r)).not.toContain('secret-agent-id');
    await expect(
      caller.gpu.decideConnect({ code: 'ABCDE-FGHIJ', allow: true })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.voice.synthesizeLocal({ text: 'hi', modelId: 'kokoro-82m' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
