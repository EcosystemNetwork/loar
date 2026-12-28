import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Minimal in-memory Firestore: enough for doc get/set/update, add, and
// equality where() chains. Replaces the empty stub from setup.ts here.
const store = vi.hoisted(() => new Map<string, Map<string, Record<string, unknown>>>());

vi.mock('../../lib/firebase', () => {
  let seq = 0;
  const col = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };
  const snap = (name: string, id: string) => {
    const data = col(name).get(id);
    return {
      id,
      exists: !!data,
      data: () => (data ? { ...data } : undefined),
      ref: docRef(name, id),
    };
  };
  const docRef = (name: string, id: string): any => ({
    id,
    get: async () => snap(name, id),
    set: async (data: Record<string, unknown>) => void col(name).set(id, { ...data }),
    update: async (patch: Record<string, unknown>) => {
      const cur = col(name).get(id);
      if (!cur) throw new Error('not found');
      col(name).set(id, { ...cur, ...patch });
    },
  });
  const query = (name: string, filters: Array<[string, unknown]>, max = Infinity): any => ({
    where: (field: string, _op: string, value: unknown) =>
      query(name, [...filters, [field, value]], max),
    orderBy: () => query(name, filters, max),
    limit: (n: number) => query(name, filters, n),
    get: async () => {
      const docs = [...col(name).entries()]
        .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
        .slice(0, max)
        .map(([id]) => snap(name, id));
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });
  return {
    firebaseAvailable: true,
    db: {
      collection: (name: string) => ({
        ...query(name, []),
        doc: (id?: string) => docRef(name, id ?? `auto-${++seq}`),
        add: async (data: Record<string, unknown>) => {
          const id = `auto-${++seq}`;
          col(name).set(id, { ...data });
          return docRef(name, id);
        },
      }),
      runTransaction: async (fn: any) =>
        fn({
          get: (ref: any) => ref.get(),
          update: (ref: any, patch: any) => ref.update(patch),
          set: (ref: any, data: any) => ref.set(data),
        }),
    },
  };
});

// setup.ts stubs isUniverseAdmin to false; here it compares with the creator.
vi.mock('../../lib/universe-admin', () => ({
  isUniverseAdmin: async (id: string, caller: string) =>
    store.get('cinematicUniverses')?.get(id)?.creator === caller.toLowerCase(),
}));

const OWNER = '0x1111111111111111111111111111111111111111';
const DEV = '0x2222222222222222222222222222222222222222';

const { router } = await import('../../lib/trpc');
const { universeApiRouter } = await import('../../routers/universeApi/universeApi.routes');
const { payoutAddressFor } = await import('./licensing');

const call = (address: string, perms?: string[]) =>
  router({ universeApi: universeApiRouter }).createCaller({
    user: { uid: address, address, ...(perms ? { apiKeyId: 'k', apiKeyPermissions: perms } : {}) },
    clientIp: '127.0.0.1',
  } as never).universeApi;

function seedUniverse(over: Record<string, unknown> = {}) {
  store.set(
    'cinematicUniverses',
    new Map([['u1', { name: 'Brassport', creator: OWNER, ...over }]])
  );
  store.set(
    'entities',
    new Map([
      [
        'hero',
        {
          name: 'Ari',
          kind: 'person',
          description: '',
          universeAddress: 'u1',
          metadata: { model3d: { glbUrl: 'https://cdn/ari.glb' } },
        },
      ],
    ])
  );
}

beforeEach(() => {
  store.clear();
  seedUniverse();
});

describe('universe licenses', () => {
  async function createOffer(over: Record<string, unknown> = {}) {
    return call(OWNER).createOffer({
      universeId: 'u1',
      title: 'Indie game license',
      dealType: 'LICENSE',
      priceWei: '0',
      durationDays: 365,
      terms: { royaltyBps: 500 },
      ...over,
    });
  }

  it('owner creates an offer that is granted by the owner', async () => {
    const offer = await createOffer();
    expect(offer).toMatchObject({
      payoutAddress: OWNER,
      active: true,
      terms: { commercial: true, royaltyBps: 500 },
    });
    await expect(
      call(DEV).createOffer({ universeId: 'u1', title: 'x', dealType: 'BUY', priceWei: '0' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('taking an offer starts a timed license, once per person', async () => {
    const offer = await createOffer();
    const deal = await call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id });
    expect(deal).toMatchObject({ buyer: DEV, pricePaid: '0', txHash: null, status: 'ACTIVE' });
    const days = (Date.parse(deal.endTime!) - Date.parse(deal.startTime!)) / 86_400_000;
    expect(Math.round(days)).toBe(365);
    const again = await call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id });
    expect(again.id).toBe(deal.id);
  });

  it('refuses a price on new offers', async () => {
    await expect(createOffer({ priceWei: '1' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('an older priced offer cannot be taken up, but its owner can switch it off', async () => {
    const offer = await createOffer();
    const row = store.get('universeApiOffers')!.get(offer.id)!;
    store.get('universeApiOffers')!.set(offer.id, { ...row, priceWei: '5000000000000000' });
    await expect(
      call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id })
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect([...(store.get('contentDeals')?.values() ?? [])]).toHaveLength(0);
    const off = await call(OWNER).updateOffer({
      universeId: 'u1',
      offerId: offer.id,
      active: false,
    });
    expect(off.active).toBe(false);
  });

  it('a bought license gives license access, its frozen terms, and assets after acceptance', async () => {
    const offer = await createOffer();
    await call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id });
    // Owner edits the offer afterwards; the dev keeps what they bought.
    await call(OWNER).updateOffer({
      universeId: 'u1',
      offerId: offer.id,
      terms: { royaltyBps: 2000 },
    });

    const before = await call(DEV).manifest({ universeId: 'u1' });
    expect(before.access.level).toBe('license');
    expect(before.license).toMatchObject({ terms: { royaltyBps: 500 }, assetsWithheld: true });
    expect(before.entities[0].assets).toBeNull();

    await call(DEV).acceptTerms({ universeId: 'u1', termsId: before.license!.termsId! });
    const after = await call(DEV).manifest({ universeId: 'u1' });
    expect(after.entities[0].assets?.model?.glbUrl).toBe('https://cdn/ari.glb');
  });

  it('a contentLicensing deal for one clip does not license the universe', async () => {
    store.set(
      'contentDeals',
      new Map([
        [
          'clip-deal',
          {
            universeId: 'u1',
            buyerUid: DEV,
            status: 'ACTIVE',
            dealType: 'LICENSE',
            endTime: null,
            registrationId: 'reg-1',
          },
        ],
      ])
    );
    const m = await call(DEV).manifest({ universeId: 'u1' });
    expect(m.access.level).toBe('public');
    expect(m.license?.terms?.commercial).toBe(false);
  });

  it('inactive offers cannot be bought and are hidden from devs', async () => {
    const offer = await createOffer();
    await call(OWNER).updateOffer({ universeId: 'u1', offerId: offer.id, active: false });
    expect(await call(DEV).listOffers({ universeId: 'u1' })).toHaveLength(0);
    expect(await call(OWNER).listOffers({ universeId: 'u1' })).toHaveLength(1);
    await expect(
      call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id })
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('buyLicense needs the universes.license scope', async () => {
    const offer = await createOffer();
    await expect(
      call(DEV, ['universes.read', 'universes.submit']).buyLicense({
        universeId: 'u1',
        offerId: offer.id,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('payoutAddressFor', () => {
  it('is the universe owner, whatever the shape of their id', () => {
    expect(payoutAddressFor({ creator: OWNER })).toBe(OWNER);
  });
});
