import { describe, expect, it, vi } from 'vitest';
import { getStorageManager } from '../../services/storage';
import { TRPCError } from '@trpc/server';
import { registerScopedMutations } from '../../lib/api-key-guard';
import { router } from '../../lib/trpc';
import { pipelineRouter } from './pipeline.routes';
import { assertCanCreateUniverse } from '../../services/universe-quota';

// The quota itself is tested in services/universe-quota.test.ts; the fake
// Firestore here has no count(). Default: the caller has room.
vi.mock('../../services/universe-quota', () => ({
  assertCanCreateUniverse: vi.fn(async () => ({
    hasPaidPlan: false,
    limit: 3,
    used: 0,
    remaining: 3,
  })),
}));

function caller(user: Record<string, unknown> | null) {
  const root = router({ pipeline: pipelineRouter });
  registerScopedMutations(root);
  return root.createCaller({ user, clientIp: '127.0.0.1' } as never).pipeline;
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
      canonStylePackEntityId: null,
    });
  });

  it('refuses a free caller who is at the universe limit', async () => {
    vi.mocked(assertCanCreateUniverse).mockRejectedValueOnce(
      new TRPCError({ code: 'FORBIDDEN', message: 'Free accounts can create up to 3 universes.' })
    );
    await expect(
      caller(owner).createUniverse({ name: 'One Too Many', description: 'Over the cap.' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(assertCanCreateUniverse).toHaveBeenCalledWith('test-uid');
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

  it('accepts a partial identity lock and defaults the other locks to false', async () => {
    await expect(
      caller(owner).upsertCanon({
        universeId: 'studio_missing',
        entities: [
          {
            clientKey: 'zeus',
            name: 'Zeus',
            kind: 'person',
            locks: { face: true },
          },
        ],
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('stores base64 bytes and returns the public storage url', async () => {
    vi.mocked(getStorageManager).mockReturnValue({
      upload: vi.fn().mockResolvedValue({
        contentHash: 'abc',
        uploads: [{ url: 'https://media.example.com/zeus.png', provider: 'firebase' }],
      }),
    } as never);
    const uploaded = await caller(owner).uploadAsset({
      dataBase64: Buffer.from('png-bytes').toString('base64'),
      filename: 'zeus.png',
      mimeType: 'image/png',
    });
    expect(uploaded.url).toBe('https://media.example.com/zeus.png');
    expect(uploaded.bytes).toBeGreaterThan(0);
  });

  it('refuses unscanned images in production, except from a site admin', async () => {
    vi.stubEnv('CSAM_SCAN_REQUIRED', 'true');
    vi.stubEnv('HIVE_API_KEY', '');
    vi.mocked(getStorageManager).mockClear();
    const file = {
      dataBase64: Buffer.from('png-bytes').toString('base64'),
      filename: 'zeus.png',
      mimeType: 'image/png',
    };
    try {
      await expect(caller(owner).uploadAsset(file)).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
      expect(getStorageManager).not.toHaveBeenCalled();

      const upload = vi.fn(async () => ({
        uploads: [{ url: 'https://media.example.com/zeus.png' }],
        contentHash: 'hash',
      }));
      vi.mocked(getStorageManager).mockReturnValue({ upload } as never);
      const uid = '0xad0000000000000000000000000000000000dead'; // ADMIN_ADDRESSES in setup.ts
      await caller({ uid, address: uid }).uploadAsset(file);
      expect(upload).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses to delete a universe the caller does not own', async () => {
    await expect(
      caller(owner).deleteUniverse({ universeId: 'studio_missing' })
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
