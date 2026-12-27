/** Episode lists must not expose a private universe's records. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = '0x' + '11'.repeat(20);
const STRANGER = '0x' + '22'.repeat(20);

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
    doc: (id: string) => ({ get: async () => snap(id, store[name]?.[id]) }),
  });
  return { store, db: { collection: (name: string) => query(name) } };
});
vi.mock('../lib/firebase', () => ({ db, firebaseAvailable: true }));

const { episodesRouter } = await import('../routers/episodes/episodes.routes');

const ctx = (address: string | null) =>
  ({ user: address && { uid: address, address }, clientIp: '127.0.0.1' }) as never;
const createdAt = new Date(0);

beforeEach(() => {
  Object.assign(store, {
    cinematicUniverses: {
      priv: { creator: OWNER, isPrivate: true },
      pub: { creator: OWNER, isPrivate: false },
    },
    episodes: {
      e1: { id: 'e1', universeId: 'priv', isCanon: true, createdAt },
      e2: { id: 'e2', universeId: 'pub', isCanon: true, createdAt },
    },
  });
});

const NOT_FOUND = { code: 'NOT_FOUND' };

describe.each([
  ['signed out', null],
  ['another user', STRANGER],
])('%s', (_name, who) => {
  const episodes = episodesRouter.createCaller(ctx(who));

  it('cannot read a private universe', async () => {
    await expect(episodes.list({ universeId: 'priv' })).rejects.toMatchObject(NOT_FOUND);
  });

  it('can still read a public universe', async () => {
    expect(await episodes.list({ universeId: 'pub' })).toHaveLength(1);
  });
});

it('keeps the owner’s access to their private universe', async () => {
  expect(await episodesRouter.createCaller(ctx(OWNER)).list({ universeId: 'priv' })).toHaveLength(
    1
  );
});
