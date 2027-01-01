/**
 * Changing the letter case of a universe id must not skip the private-universe
 * check. Owners still read their own private universes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = '0x' + '11'.repeat(20);
const STRANGER = '0x' + '22'.repeat(20);
const UNIVERSE = 'fun_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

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
  return { store, db: { collection: (name: string) => query(name) } };
});
vi.mock('../lib/firebase', () => ({ db, firebaseAvailable: true }));

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  store.cinematicUniverses = {
    [UNIVERSE]: { creator: OWNER, isPrivate: true, isHidden: false },
  };
  store.universeEvents = {
    [UNIVERSE]: { events: { s1: { title: 'Secret scene', prompt: 'hidden prompt' } } },
  };
  store.universeStyles = {
    [UNIVERSE]: { stylePrompt: 'private style' },
  };
  store.universeTeamMembers = {};
});

const ctx = (address: string | null) =>
  ({ user: address && { uid: address, address }, clientIp: '127.0.0.1' }) as never;

describe('private universe id spelling', () => {
  it('treats a mixed-case fun_ id as the same private universe', async () => {
    const { isUniverseExcluded } = await import('../lib/universe-id');
    expect(isUniverseExcluded(new Set([UNIVERSE]), UNIVERSE.toUpperCase())).toBe(true);
    expect(isUniverseExcluded(new Set([UNIVERSE]), ` ${UNIVERSE} `)).toBe(true);
  });

  it('refuses mixed-case reads of private scenes, style and team for strangers', async () => {
    const { universeEventsRouter } =
      await import('../routers/universeEvents/universeEvents.routes');
    const { universeStyleRouter } = await import('../routers/universeStyle/universeStyle.routes');
    const { universeTeamRouter } = await import('../routers/universeTeam/universeTeam.routes');
    const mixed = UNIVERSE.toUpperCase();
    await expect(
      universeEventsRouter.createCaller(ctx(null)).get({ universeId: mixed })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      universeStyleRouter.createCaller(ctx(STRANGER)).get({ universeAddress: mixed })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      universeTeamRouter.createCaller(ctx(null)).getMembers({ universeId: mixed })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('still lets the owner read the private universe with the canonical id', async () => {
    const { universeEventsRouter } =
      await import('../routers/universeEvents/universeEvents.routes');
    const got = await universeEventsRouter.createCaller(ctx(OWNER)).get({ universeId: UNIVERSE });
    expect(got.events.s1).toMatchObject({ title: 'Secret scene' });
  });
});
