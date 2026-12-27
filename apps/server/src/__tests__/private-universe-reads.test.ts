/** Bounties, ads and episode lists must not expose a private universe's records. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = '0x' + '11'.repeat(20);
const STRANGER = '0x' + '22'.repeat(20);
const TEAMMATE = '0x' + '33'.repeat(20);
const SIGNER = '0x' + '44'.repeat(20);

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
// setup.ts stubs this globally; these tests are about the real access rules.
vi.unmock('../lib/safe-admin');

const { bountiesRouter } = await import('../routers/bounties/bounties.routes');
const { adsRouter } = await import('../routers/ads/ads.routes');
const { episodesRouter } = await import('../routers/episodes/episodes.routes');
const { universesRouter } = await import('../routers/universes/universes.routes');

const ctx = (address: string | null) =>
  ({ user: address && { uid: address, address }, clientIp: '127.0.0.1' }) as never;
const createdAt = new Date(0);

beforeEach(() => {
  Object.assign(store, {
    cinematicUniverses: {
      priv: { creator: OWNER, isPrivate: true, multiSigOwners: [SIGNER] },
      pub: { creator: OWNER, isPrivate: false },
      hidden: { creator: OWNER, isPrivate: true, isHidden: true },
    },
    universeTeamMembers: {
      [`priv-${TEAMMATE}`]: { status: 'active' },
      [`hidden-${TEAMMATE}`]: { status: 'active' },
      [`priv-${STRANGER}`]: { status: 'removed' },
    },
    bounties: {
      b1: { universeId: 'priv', status: 'open', createdAt },
      b2: { universeId: 'pub', status: 'open', createdAt },
      b3: { universeId: null, status: 'open', createdAt },
    },
    bountySubmissions: { s1: { bountyId: 'b1', createdAt }, s2: { bountyId: 'b2', createdAt } },
    adSlots: {
      a1: { universeId: 'priv', active: true, createdAt },
      a2: { universeId: 'pub', active: true, createdAt },
    },
    adBids: { x1: { slotId: 'a1', createdAt }, x2: { slotId: 'a2', createdAt } },
    sponsorships: {
      p1: { universeId: 'priv', active: true },
      p2: { universeId: 'pub', active: true },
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
  const bounties = bountiesRouter.createCaller(ctx(who));
  const ads = adsRouter.createCaller(ctx(who));
  const episodes = episodesRouter.createCaller(ctx(who));

  it('cannot read a private universe', async () => {
    expect(await bounties.list({ universeId: 'priv' })).toEqual([]);
    expect((await bounties.list({})).map((b) => b.id)).toEqual(['b2', 'b3']);
    expect(await bounties.get({ bountyId: 'b1' })).toBeNull();
    expect(await bounties.submissions({ bountyId: 'b1' })).toEqual([]);
    await expect(ads.getSlot({ slotId: 'a1' })).rejects.toMatchObject(NOT_FOUND);
    await expect(ads.getBids({ slotId: 'a1' })).rejects.toMatchObject(NOT_FOUND);
    await expect(ads.getSlotsByUniverse({ universeId: 'priv' })).rejects.toMatchObject(NOT_FOUND);
    await expect(ads.getSponsorships({ universeId: 'priv' })).rejects.toMatchObject(NOT_FOUND);
    await expect(episodes.list({ universeId: 'priv' })).rejects.toMatchObject(NOT_FOUND);
  });

  it('can still read a public universe', async () => {
    expect(await bounties.list({ universeId: 'pub' })).toHaveLength(1);
    expect(await bounties.get({ bountyId: 'b2' })).toMatchObject({ id: 'b2' });
    expect(await bounties.submissions({ bountyId: 'b2' })).toHaveLength(1);
    expect(await ads.getSlot({ slotId: 'a2' })).toMatchObject({ id: 'a2' });
    expect(await ads.getBids({ slotId: 'a2' })).toHaveLength(1);
    expect(await ads.getSlotsByUniverse({ universeId: 'pub' })).toHaveLength(1);
    expect(await ads.getSponsorships({ universeId: 'pub' })).toHaveLength(1);
    expect(await episodes.list({ universeId: 'pub' })).toHaveLength(1);
  });
});

it('keeps the owner’s access to their private universe', async () => {
  const bounties = bountiesRouter.createCaller(ctx(OWNER));
  const ads = adsRouter.createCaller(ctx(OWNER));
  expect(await bounties.list({})).toHaveLength(3);
  expect(await bounties.submissions({ bountyId: 'b1' })).toHaveLength(1);
  expect(await ads.getBids({ slotId: 'a1' })).toHaveLength(1);
  expect(await episodesRouter.createCaller(ctx(OWNER)).list({ universeId: 'priv' })).toHaveLength(
    1
  );
});

describe('universes.get', () => {
  const get = (who: string | null, id: string) =>
    universesRouter.createCaller(ctx(who)).get({ id });

  it('opens a private universe for its owner, Safe signers and active team members', async () => {
    await expect(get(OWNER, 'priv')).resolves.toBeTruthy();
    await expect(get(SIGNER, 'priv')).resolves.toBeTruthy();
    await expect(get(TEAMMATE, 'priv')).resolves.toBeTruthy();
  });

  it('hides it from signed-out visitors, strangers and removed members', async () => {
    await expect(get(null, 'priv')).rejects.toMatchObject(NOT_FOUND);
    await expect(get(STRANGER, 'priv')).rejects.toMatchObject(NOT_FOUND);
  });

  it('keeps admin-hidden universes closed to team members', async () => {
    await expect(get(TEAMMATE, 'hidden')).rejects.toMatchObject(NOT_FOUND);
  });
});
