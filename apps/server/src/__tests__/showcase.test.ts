/**
 * Customer-facing lists show approved work only: nothing a user uploads or
 * generates may reach them by itself (services/showcase.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, db, OWNER, STRANGER, ADMIN } = vi.hoisted(() => {
  const OWNER = '0x' + 'aa'.repeat(20);
  const STRANGER = '0x' + 'cc'.repeat(20);
  const ADMIN = '0x' + 'dd'.repeat(20);
  process.env.ADMIN_ADDRESSES = ADMIN;
  const store: Record<string, Record<string, any>> = {};
  const snap = (id: string, d: any) => ({ id, exists: !!d, data: () => d });
  const ms = (v: any) => (v instanceof Date ? v.getTime() : v);
  const query = (name: string, f: any[] = [], order?: [string, string], max = Infinity): any => ({
    where: (k: string, op: string, v: any) => query(name, [...f, [k, op, v]], order, max),
    orderBy: (k: string, dir = 'asc') => query(name, f, order ?? [k, dir], max),
    limit: (n: number) => query(name, f, order, n),
    select: () => query(name, f, order, max),
    startAfter: () => query(name, f, order, max),
    get: async () => {
      const docs = Object.entries(store[name] ?? {})
        .filter(([, d]) => f.every(([k, op, v]) => (op === 'in' ? v.includes(d[k]) : d[k] === v)))
        .map(([id, d]) => snap(id, d));
      if (order) {
        const [k, dir] = order;
        docs.sort((a, b) => (ms(a.data()[k]) - ms(b.data()[k])) * (dir === 'desc' ? -1 : 1));
      }
      return { docs: docs.slice(0, max) };
    },
    doc: (id: string) => ({ id, name, get: async () => snap(id, store[name]?.[id]) }),
  });
  const db = {
    collection: (name: string) => query(name),
    getAll: (...refs: any[]) => Promise.all(refs.map((r) => r.get())),
  };
  return { store, db, OWNER, STRANGER, ADMIN };
});
vi.mock('../lib/firebase', () => ({ db, firebaseAvailable: true }));
vi.unmock('../lib/universe-admin');

import { appRouter } from '../routers/index';
import { getPublicFeatured } from '../services/platformConfig';
import { clearShowcaseCache } from '../services/showcase';

const NEW = new Date('2026-12-26T00:00:00Z');
const OLD = new Date('2026-09-11T00:00:00Z');
const caller = (address?: string) =>
  appRouter.createCaller({
    user: address ? { uid: address, address } : null,
    clientIp: '127.0.0.1',
  } as never);
const ids = (rows: any[]) => rows.map((r) => r.id).sort();

const content = (creatorUid: string, universeId: string | null, over = {}) => ({
  title: 'clip',
  description: '',
  visibility: 'public',
  mediaType: 'ai-video',
  mediaUrl: `https://example.com/${Math.random()}.mp4`,
  creatorUid,
  universeId,
  createdAt: NEW,
  views: 1,
  ...over,
});
const entity = (creator: string | null, universeAddress: string | null, over = {}) => ({
  name: 'hero',
  kind: 'person',
  creator,
  universeAddress,
  createdAt: NEW,
  ...over,
});

beforeEach(() => {
  clearShowcaseCache();
  vi.mocked(getPublicFeatured).mockResolvedValue({
    featuredUniverseIds: ['fun_featured', 'fun_secret'],
    featuredDiscoverContentIds: ['pinned'],
    featuredVideoContentIds: [],
  } as any);
  Object.keys(store).forEach((k) => delete store[k]);
  Object.assign(store, {
    cinematicUniverses: {
      fun_featured: { name: 'F', creator: OWNER, created_at: NEW },
      fun_admin: { name: 'A', creator: ADMIN, created_at: NEW },
      fun_user: { name: 'U', creator: STRANGER, created_at: NEW },
      fun_secret: { name: 'S', creator: OWNER, created_at: NEW, isPrivate: true },
    },
    content: {
      owned: content(OWNER, 'fun_featured'),
      seeded: content('old-wallet', 'fun_admin', { createdAt: OLD }),
      pinned: content(STRANGER, null),
      upload: content(STRANGER, null, { views: 9999 }),
      injected: content(STRANGER, 'fun_featured', { views: 9999 }),
      userUni: content(STRANGER, 'fun_user', { views: 9999 }),
      secret: content(OWNER, 'fun_secret'),
      flagged: content(OWNER, 'fun_featured', { contentStatus: 'flagged' }),
    },
    entities: {
      owned: entity(OWNER, 'fun_featured'),
      seeded: entity(null, 'fun_admin', { createdAt: OLD }),
      loose: entity(STRANGER, null),
      injected: entity(STRANGER, 'fun_featured'),
      anonymous: entity(null, 'fun_featured'),
      userUni: entity(STRANGER, 'fun_user'),
      userStyle: entity(STRANGER, 'fun_user', { kind: 'style_pack' }),
    },
    profiles: {
      [OWNER]: { displayName: 'O', username: 'o', visibility: 'public', createdAt: NEW },
      [STRANGER]: { displayName: 'S', username: 's', visibility: 'public', createdAt: NEW },
    },
    characters: {
      imported: { character_name: 'i' },
      made: { character_name: 'm', creator_uid: STRANGER, universe_id: null, created_at: NEW },
    },
    episodes: {
      ok: { id: 'ok', universeId: 'fun_admin', isCanon: true, creatorId: ADMIN, createdAt: '2' },
      bad: {
        id: 'bad',
        universeId: 'fun_user',
        isCanon: true,
        creatorId: STRANGER,
        createdAt: '3',
      },
    },
  });
});

const APPROVED = ['owned', 'pinned', 'seeded'];

describe.each([
  ['signed out', undefined],
  ['the uploader', STRANGER],
  ['an admin', ADMIN],
])('site-wide lists for %s', (_name, who) => {
  const api = () => caller(who);

  it('show approved media only', async () => {
    expect(ids((await api().content.feed({})).items)).toEqual(APPROVED);
    expect(
      ids((await api().content.feed({ mediaType: 'ai-video', search: 'clip' })).items)
    ).toEqual(APPROVED);
    expect(ids((await api().gallery.browse({})).items)).toEqual(APPROVED);
    expect(ids((await api().gallery.browse({ sortBy: 'trending' })).items)).toEqual(APPROVED);
    expect(ids(await api().gallery.trending({}))).toEqual(APPROVED);
    expect(ids((await api().feed.getGlobalTrending({})).items)).toEqual(APPROVED);
  });

  it('show approved universes, episodes, people and wiki entries only', async () => {
    expect(ids((await api().universes.discover({})).items)).toEqual(['fun_admin', 'fun_featured']);
    expect(ids(await api().episodes.feed({}))).toEqual(['ok']);
    expect((await api().episodes.topUniverses({})).map((u) => u.universeId)).toEqual(['fun_admin']);
    expect(ids((await api().profiles.discover({})).profiles)).toEqual([OWNER]);
    expect(ids((await api().entities.listByKind({ kind: 'person' })).entities)).toEqual([
      'owned',
      'seeded',
    ]);
    expect(ids((await api().entities.search({ query: 'hero' })).entities)).toEqual([
      'owned',
      'seeded',
    ]);
    expect(ids((await api().wiki.characters()).characters)).toEqual(['imported']);
  });
});

it('lists a user’s own universe to them alone', async () => {
  expect(ids((await caller().universes.getAll()).data)).toEqual(['fun_admin', 'fun_featured']);
  expect(ids((await caller(STRANGER).universes.getAll()).data)).toContain('fun_user');
});

it('keeps a creator’s own style packs in their picker', async () => {
  const kind = 'style_pack' as const;
  expect((await caller().entities.listByKind({ kind })).entities).toEqual([]);
  expect(ids((await caller(STRANGER).entities.listByKind({ kind })).entities)).toEqual([
    'userStyle',
  ]);
});

it('leaves universe pages and creator profiles alone', async () => {
  const api = caller();
  expect(ids((await api.gallery.browse({ universeId: 'fun_user' })).items)).toEqual(['userUni']);
  expect((await api.gallery.browse({ creatorUid: STRANGER })).items).toHaveLength(4);
});

it('lets only admins search unapproved work to pin', async () => {
  const input = { search: 'clip', includeUnapproved: true };
  expect(ids((await caller(STRANGER).content.feed(input)).items)).toEqual(APPROVED);
  expect(ids((await caller(ADMIN).content.feed(input)).items)).toContain('upload');
});

it('pages through without repeats or gaps', async () => {
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const r = await caller().content.feed({ limit: 1, cursor });
    seen.push(...r.items.map((i) => i.id));
    cursor = r.nextCursor ?? undefined;
  } while (cursor);
  expect(seen.sort()).toEqual(APPROVED);
});
