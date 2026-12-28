/**
 * mcp.resources.read leaks (Wave 2, Medium): entity reads ignored their
 * universe's privacy, universe reads skipped the collaborator/privacy gate,
 * and creations without a userId were readable by anyone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({
  store: new Map<string, any>(),
  readable: new Set<string>(),
  universes: new Map<string, any>(),
  entities: new Map<string, any>(),
}));

vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);
vi.mock('../lib/universe-access', async (orig) => ({
  ...(await orig<typeof import('../lib/universe-access')>()),
  canReadUniverse: vi.fn(async (id: string) => mem.readable.has(id.toLowerCase())),
}));
vi.mock('../routers/universes/universes.handlers', async (orig) => ({
  ...(await orig<typeof import('../routers/universes/universes.handlers')>()),
  getUniverse: vi.fn(async (id: string) => mem.universes.get(id) ?? null),
}));
vi.mock('../routers/entities/entities.handlers', async (orig) => ({
  ...(await orig<typeof import('../routers/entities/entities.handlers')>()),
  getEntity: vi.fn(async (id: string) => mem.entities.get(id) ?? null),
}));

import { createAuthCaller } from './helpers';

const PRIVATE_U = '0x' + '11'.repeat(20);
const PUBLIC_U = '0x' + '22'.repeat(20);
const STRANGER = { uid: 'stranger', address: '0x' + 'cc'.repeat(20) };
const CREATOR = { uid: 'creator', address: '0x' + 'aa'.repeat(20) };

const read = (who: typeof STRANGER, uri: string) =>
  createAuthCaller(who).mcp['resources.read']({ uri });

beforeEach(() => {
  mem.store.clear();
  mem.readable = new Set([PUBLIC_U]);
  mem.universes = new Map([
    [PRIVATE_U, { data: { address: PRIVATE_U, isPrivate: true, creator: CREATOR.address } }],
    [PUBLIC_U, { data: { address: PUBLIC_U } }],
  ]);
  mem.entities = new Map([
    ['e-private', { id: 'e-private', universeAddress: PRIVATE_U, creator: CREATOR.address }],
    ['e-public', { id: 'e-public', universeAddress: PUBLIC_U, creator: CREATOR.address }],
  ]);
});

describe('mcp.resources.read authorization', () => {
  it('hides an entity that lives in a private universe', async () => {
    await expect(read(STRANGER, 'loar://entity/e-private')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('still serves the entity to its creator and to readers of a public universe', async () => {
    await expect(read(CREATOR, 'loar://entity/e-private')).resolves.toBeTruthy();
    await expect(read(STRANGER, 'loar://entity/e-public')).resolves.toBeTruthy();
  });

  it('hides a private universe from a non-collaborator', async () => {
    await expect(read(STRANGER, `loar://universe/${PRIVATE_U}`)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(read(STRANGER, `loar://universe/${PUBLIC_U}`)).resolves.toBeTruthy();
  });

  it('refuses an ownerless creation', async () => {
    mem.store.set('videoGenerations/orphan', { prompt: 'secret prompt' });
    await expect(read(STRANGER, 'loar://creation/orphan')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it("refuses someone else's creation and serves the owner's", async () => {
    mem.store.set('videoGenerations/c1', { userId: 'creator', prompt: 'p' });
    await expect(read(STRANGER, 'loar://creation/c1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const res = await read(CREATOR, 'loar://creation/c1');
    expect(JSON.parse(res.text ?? '{}').prompt).toBe('p');
  });
});
