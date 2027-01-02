/**
 * Lineage routes must not reveal private content, or content in private or
 * hidden universes, to someone who cannot see it. Owners still can.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = '0x' + 'aa'.repeat(20);
const STRANGER = '0x' + 'bb'.repeat(20);
const UNIVERSE = 'fun_private-lineage-universe';
const TEASER = 'teaser-public';
const PRIVATE = 'child-private';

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
    }),
  });
  return {
    store,
    db: {
      collection: (name: string) => query(name),
      getAll: async (...refs: Array<{ get: () => Promise<any> }>) =>
        Promise.all(refs.map((r) => r.get())),
    },
  };
});
vi.mock('../lib/firebase', () => ({ db, firebaseAvailable: true }));

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  store.cinematicUniverses = {
    [UNIVERSE]: { creator: OWNER, isPrivate: true, isHidden: false },
  };
  store.content = {
    [TEASER]: {
      creatorUid: OWNER,
      visibility: 'public',
      universeId: UNIVERSE,
      contentStatus: 'active',
      description: 'teaser',
    },
    [PRIVATE]: {
      creatorUid: OWNER,
      visibility: 'private',
      universeId: UNIVERSE,
      contentStatus: 'active',
      description: 'secret cut',
      mediaUrl: 'https://cdn.example/secret.mp4',
    },
  };
  store.assetEvents = {
    [TEASER]: {
      assetId: TEASER,
      universeId: UNIVERSE,
      parentAssetId: null,
      rootAssetId: TEASER,
      description: 'teaser',
      createdAt: new Date('2026-01-01'),
    },
    [PRIVATE]: {
      assetId: PRIVATE,
      universeId: UNIVERSE,
      parentAssetId: TEASER,
      rootAssetId: TEASER,
      description: 'secret cut',
      mediaUrl: 'https://cdn.example/secret.mp4',
      createdAt: new Date('2026-01-02'),
    },
  };
});

async function lineage(user: { uid: string; address: string } | null) {
  const { lineageRouter } = await import('../routers/lineage/lineage.routes');
  return lineageRouter.createCaller({
    user: user && { ...user, email: 'x@example.com' },
    clientIp: '127.0.0.1',
  } as never);
}

describe('lineage privacy', () => {
  it('hides private descendants from a signed-out visitor', async () => {
    const api = await lineage(null);
    const kids = await api.descendants({ assetId: TEASER });
    expect(kids.map((k) => k.id)).not.toContain(PRIVATE);
    const tree = await api.tree({ rootAssetId: TEASER });
    expect(tree.map((k) => k.id)).not.toContain(PRIVATE);
    expect(await api.getEvent({ assetId: PRIVATE })).toBeNull();
  });

  it('hides private-universe lineage from strangers, including byUniverse', async () => {
    const api = await lineage({ uid: STRANGER, address: STRANGER });
    expect(await api.byUniverse({ universeId: UNIVERSE, range: 'all' })).toEqual([]);
    expect(await api.getEvent({ assetId: TEASER })).toBeNull();
  });

  it('lets the owner see their private child', async () => {
    const api = await lineage({ uid: OWNER, address: OWNER });
    const kids = await api.descendants({ assetId: TEASER });
    expect(kids.map((k) => k.id)).toContain(PRIVATE);
    const event = await api.getEvent({ assetId: PRIVATE });
    expect(event).toMatchObject({ description: 'secret cut' });
  });
});
