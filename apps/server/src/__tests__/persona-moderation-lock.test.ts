/**
 * Only the admin review path may approve a parody persona. Generic entity
 * writes cannot change moderation or other server-controlled persona fields.
 * Ordinary entity metadata edits still work.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const CREATOR = '0x1111111111111111111111111111111111111111';
const PERSONA = 'persona-parody-1';
const THING = 'thing-1';

const { db, store } = vi.hoisted(() => {
  const store: Record<string, Record<string, any>> = {};
  const snap = (id: string, data: any) => ({ id, exists: !!data, data: () => data });
  const query = (name: string, filters: Array<[string, any]> = []): any => ({
    where: (f: string, _op: string, v: any) => query(name, [...filters, [f, v]]),
    orderBy: () => query(name, filters),
    limit: () => query(name, filters),
    select: () => query(name, filters),
    get: async () => ({
      docs: Object.entries(store[name] ?? {})
        .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
        .map(([id, d]) => snap(id, d)),
    }),
    doc: (id: string) => ({
      id,
      get: async () => snap(id, store[name]?.[id]),
      set: async (data: any) => {
        store[name] ??= {};
        store[name][id] = data;
      },
      update: async (data: any) => {
        store[name] ??= {};
        store[name][id] = { ...(store[name][id] ?? {}), ...data };
      },
      collection: (sub: string) => query(`${name}/${id}/${sub}`),
    }),
  });
  return { store, db: { collection: (name: string) => query(name) } };
});
vi.mock('../lib/firebase', () => ({ db, firebaseAvailable: true }));
vi.mock('../lib/rehost-ephemeral', () => ({
  rehostEphemeralUrl: async (url: string) => ({ url }),
}));

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  store.entities = {
    [PERSONA]: {
      id: PERSONA,
      name: 'Parody',
      description: '',
      kind: 'persona',
      creator: CREATOR,
      universeAddress: null,
      metadata: {
        origin: 'parody',
        parodySubject: 'Someone',
        profile: { bio: 'x' },
        activeVersionId: 'v1',
        versionCount: 1,
        moderationStatus: 'pending_review',
      },
    },
    [THING]: {
      id: THING,
      name: 'Lantern',
      description: '',
      kind: 'thing',
      creator: CREATOR,
      universeAddress: null,
      metadata: { greenwood: false },
    },
  };
});

async function entitiesCaller() {
  const { router } = await import('../lib/trpc');
  const { entitiesRouter } = await import('../routers/entities/entities.routes');
  return router({ entities: entitiesRouter }).createCaller({
    user: { uid: CREATOR, address: CREATOR, email: 'c@example.com' },
    clientIp: '127.0.0.1',
  } as never);
}

async function collabCaller() {
  const { router } = await import('../lib/trpc');
  const { collaborationRouter } = await import('../routers/collaboration/collaboration.routes');
  return router({ collaboration: collaborationRouter }).createCaller({
    user: { uid: CREATOR, address: CREATOR, email: 'c@example.com' },
    clientIp: '127.0.0.1',
  } as never);
}

describe('persona moderation lock', () => {
  it('refuses entities.update that sets parody moderationStatus to approved', async () => {
    const caller = await entitiesCaller();
    await expect(
      caller.entities.update({
        entityId: PERSONA,
        metadata: {
          ...store.entities[PERSONA].metadata,
          moderationStatus: 'approved',
        },
      })
    ).rejects.toThrow(/moderation|persona|review/i);
    expect(store.entities[PERSONA].metadata.moderationStatus).toBe('pending_review');
  });

  it('refuses collaboration.updateField on moderationStatus', async () => {
    const caller = await collabCaller();
    await expect(
      caller.collaboration.updateField({
        entityId: PERSONA,
        sessionId: 's1',
        fieldPath: 'moderationStatus',
        value: 'approved',
      })
    ).rejects.toThrow(/moderation|persona|review/i);
    expect(store.entities[PERSONA].metadata.moderationStatus).toBe('pending_review');
  });

  it('still allows ordinary metadata edits on a thing entity', async () => {
    const caller = await entitiesCaller();
    await caller.entities.update({
      entityId: THING,
      metadata: { greenwood: true },
    });
    expect(store.entities[THING].metadata.greenwood).toBe(true);
  });
});
