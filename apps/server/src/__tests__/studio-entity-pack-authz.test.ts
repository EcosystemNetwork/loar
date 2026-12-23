/**
 * studio.createEntityPack IDOR (Wave 2, High): the pack attaches media to the
 * entity and overwrites entities/{id}.loreCard, so it needs the
 * `entities.update` scope and canManageEntity, like entities.update itself.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({ store: new Map<string, any>() }));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);

import { appRouter } from '../routers/index';
import { createAuthCaller } from './helpers';

const OWNER = '0x' + 'aa'.repeat(20);
const STRANGER = '0x' + 'cc'.repeat(20);

const input = {
  entityId: 'e1',
  entityKind: 'person',
  entityName: 'Mo',
  entityDescription: 'A friar',
  capabilities: ['lore_card' as const],
};

beforeEach(() => {
  mem.store.clear();
  mem.store.set('entities/e1', {
    name: 'Mo',
    creator: OWNER,
    universeAddress: null,
    loreCard: 'original',
  });
});

describe('studio.createEntityPack authorization', () => {
  it('forbids a user who does not manage the entity', async () => {
    const caller = createAuthCaller({ uid: 'stranger', address: STRANGER });
    await expect(caller.studio.createEntityPack(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mem.store.get('entities/e1').loreCard).toBe('original');
    expect([...mem.store.keys()].filter((k) => k.startsWith('studioJobs/'))).toHaveLength(0);
  });

  it('forbids an API key without entities.update', async () => {
    const caller = appRouter.createCaller({
      user: {
        uid: 'owner',
        address: OWNER,
        apiKeyId: 'k1',
        apiKeyPermissions: ['generation.create'],
      } as any,
      clientIp: '127.0.0.1',
    });
    await expect(caller.studio.createEntityPack(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('entities.update'),
    });
  });

  it('lets the entity creator past the authorization gate', async () => {
    const caller = createAuthCaller({ uid: 'owner', address: OWNER });
    const err = await caller.studio.createEntityPack(input).then(
      () => null,
      (e) => e
    );
    expect(err?.code).not.toBe('FORBIDDEN');
  });

  it('returns NOT_FOUND for a missing entity', async () => {
    const caller = createAuthCaller({ uid: 'owner', address: OWNER });
    await expect(
      caller.studio.createEntityPack({ ...input, entityId: 'missing' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
