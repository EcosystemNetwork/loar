/** /activity shows the whole public history and nothing private. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, db } = vi.hoisted(() => {
  const store: Record<string, Record<string, any>> = {};
  const snap = (id: string, d: any) => ({ id, exists: !!d, data: () => d });
  const query = (name: string, f: any[] = [], max = Infinity): any => ({
    where: (k: string, _op: string, v: any) => query(name, [...f, [k, v]], max),
    orderBy: () => query(name, f, max),
    limit: (n: number) => query(name, f, n),
    select: () => query(name, f, max),
    get: async () => ({
      docs: Object.entries(store[name] ?? {})
        .filter(([, d]) => f.every(([k, v]) => d[k] === v))
        .slice(0, max)
        .map(([id, d]) => snap(id, d)),
    }),
    doc: (id: string) => ({ get: async () => snap(id, store[name]?.[id]) }),
  });
  const db = {
    collection: (name: string) => query(name),
    getAll: (...refs: any[]) => Promise.all(refs.map((r) => r.get())),
  };
  return { store, db };
});
vi.mock('../lib/firebase', () => ({ db, firebaseAvailable: true }));
vi.mock('../routers/universes/universes.handlers', async (original) => ({
  ...(await original<object>()),
  getExcludedUniverseIds: async () =>
    new Set(
      Object.entries(store.cinematicUniverses)
        .filter(([, u]) => u.isPrivate || u.isHidden)
        .map(([id]) => id)
    ),
}));

import { appRouter } from '../routers/index';
import { clearPublicActivityCache } from '../services/public-activity';
import { clearShowcaseCache } from '../services/showcase';

const day = (n: number) => new Date(Date.UTC(2026, 11, n));
const caller = (uid?: string) =>
  appRouter.createCaller({
    user: uid ? { uid, address: uid } : null,
    clientIp: '127.0.0.1',
  } as never);

beforeEach(() => {
  clearPublicActivityCache();
  clearShowcaseCache();
  Object.keys(store).forEach((k) => delete store[k]);
  Object.assign(store, {
    cinematicUniverses: {
      pub: { name: 'Pub', creator: 'ann', created_at: day(1) },
      priv: { name: 'Priv', creator: 'ann', created_at: day(1), isPrivate: true },
      hid: { name: 'Hid', creator: 'ann', created_at: day(1), isHidden: true },
    },
    content: {
      clip: {
        title: 'Clip',
        visibility: 'public',
        creatorUid: 'bob',
        universeId: 'pub',
        createdAt: day(2),
      },
      own: {
        title: 'Own',
        visibility: 'private',
        creatorUid: 'bob',
        universeId: 'pub',
        createdAt: day(2),
      },
      link: {
        title: 'Link',
        visibility: 'unlisted',
        creatorUid: 'bob',
        universeId: 'pub',
        createdAt: day(2),
      },
      flag: {
        title: 'Flag',
        visibility: 'public',
        contentStatus: 'flagged',
        creatorUid: 'bob',
        createdAt: day(2),
      },
      secret: {
        title: 'Secret',
        visibility: 'public',
        creatorUid: 'bob',
        universeId: 'priv',
        createdAt: day(2),
      },
    },
    episodes: {
      ep: {
        title: 'Ep',
        isCanon: true,
        creatorId: 'ann',
        universeId: 'pub',
        createdAt: day(1).toISOString(),
        canonizedAt: day(5).toISOString(),
      },
      draft: {
        title: 'Draft',
        isCanon: false,
        creatorId: 'ann',
        universeId: 'pub',
        createdAt: day(3).toISOString(),
      },
    },
    entities: {
      hero: {
        name: 'Hero',
        kind: 'person',
        creator: 'ann',
        universeAddress: 'pub',
        createdAt: day(3),
      },
      face: {
        name: 'Face',
        kind: 'likeness',
        creator: 'ann',
        universeAddress: null,
        createdAt: day(3),
      },
    },
    comments: {
      ok: {
        targetType: 'episode',
        targetId: 'ep',
        authorUid: 'bob',
        text: 'hi',
        createdAt: day(6),
      },
      leak: {
        targetType: 'universe',
        targetId: 'priv',
        authorUid: 'bob',
        text: 'x',
        createdAt: day(6),
      },
      onDraft: {
        targetType: 'episode',
        targetId: 'draft',
        authorUid: 'bob',
        text: 'x',
        createdAt: day(6),
      },
    },
    follows: { f: { followerUid: 'bob', followedUid: 'ann', createdAt: day(4) } },
    profiles: { ann: { displayName: 'Ann', username: 'ann_a', email: 'ann@example.com' } },
  });
});

const PUBLIC = [
  'commented:ok',
  'published_episode:ep',
  'followed_user:f',
  'created_character:hero',
  'created_content:clip',
  'created_universe:pub',
];

describe('public activity', () => {
  it('lists all public history newest first and leaves private work out', async () => {
    const { events, nextCursor } = await caller().social.getGlobalFeed({ limit: 50 });
    expect(events.map((e) => e.id)).toEqual(PUBLIC);
    expect(nextCursor).toBeUndefined();
    expect(JSON.stringify(events)).not.toMatch(/Priv|Hid|Secret|Draft|Own|example\.com/);
    expect(events[2]).toMatchObject({ targetTitle: 'Ann', targetId: 'ann_a' });
  });

  it('pages to the end without gaps or repeats', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await caller().social.getGlobalFeed({ limit: 2, cursor });
      seen.push(...page.events.map((e) => e.id));
      cursor = page.nextCursor;
    } while (cursor && seen.length < 20);
    expect(seen).toEqual(PUBLIC);
  });

  it('drops history as soon as its universe goes private', async () => {
    await caller().social.getGlobalFeed({});
    store.cinematicUniverses.pub.isPrivate = true;
    const { events } = await caller().social.getGlobalFeed({});
    expect(events.map((e) => e.id)).toEqual(['followed_user:f']);
  });

  it('narrows Following to followed accounts', async () => {
    const { events } = await caller('bob').social.getActivityFeed({});
    expect(events.map((e) => e.id)).toEqual([
      'published_episode:ep',
      'created_character:hero',
      'created_universe:pub',
    ]);
  });
});
