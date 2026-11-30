import { describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { router } from '../../lib/trpc';
import { pipelineRouter } from './pipeline.routes';

function caller(user: Record<string, unknown> | null) {
  return router({ pipeline: pipelineRouter }).createCaller({ user, clientIp: '127.0.0.1' } as never)
    .pipeline;
}

const owner = { uid: 'test-uid', address: 'test-uid' };

describe('pipeline router', () => {
  it('rejects anonymous callers', async () => {
    await expect(
      caller(null).createUniverse({ name: 'Myths', description: 'Gods and monsters' })
    ).rejects.toBeInstanceOf(TRPCError);
  });

  it('rejects an API key that does not have pipeline.studio', async () => {
    const limited = caller({
      ...owner,
      apiKeyId: 'key-1',
      apiKeyPermissions: ['entities.read'],
    });
    await expect(
      limited.createUniverse({ name: 'Myths', description: 'Gods and monsters' })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('creates a private off-chain universe for a session caller', async () => {
    const created = await caller(owner).createUniverse({
      name: 'Ancient Mythology',
      description: 'Recurring gods for one channel.',
      channel: 'ancient-mythology',
      generationSeed: 7,
    });
    expect(created.id).toMatch(/^studio_[0-9a-f-]{36}$/);
    expect(created).toMatchObject({
      chainNamespace: 'offchain',
      universeType: 'fun',
      isPrivate: true,
      channel: 'ancient-mythology',
      generationSeed: 7,
      creator: 'test-uid',
    });
  });

  it('accepts an agent key scoped to pipeline.studio', async () => {
    const created = await caller({
      ...owner,
      apiKeyId: 'key-2',
      apiKeyPermissions: ['pipeline.studio'],
    }).createUniverse({ name: 'What-if History', description: 'One branch per episode.' });
    expect(created.chainNamespace).toBe('offchain');
    expect(created.isPrivate).toBe(true);
  });

  it('does not compile a universe the caller does not own', async () => {
    await expect(
      caller(owner).compileScene({
        universeId: 'studio_missing',
        sceneDescription: 'Zeus raises a storm',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('lists nothing when the caller has no universes', async () => {
    await expect(caller(owner).listUniverses()).resolves.toEqual([]);
  });
});
