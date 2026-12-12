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
vi.mock('../../lib/safe-admin', () => ({
  isUniverseAdmin: async (id: string, caller: string) =>
    store.get('cinematicUniverses')?.get(id)?.creator === caller.toLowerCase(),
}));

const verifyAndClaimTx = vi.hoisted(() => vi.fn());
vi.mock('../tx-verify', () => ({ verifyAndClaimTx }));
vi.mock('../revenue-recorder', () => ({
  recordRevenueEvent: vi.fn().mockResolvedValue(undefined),
}));

const OWNER = '0x1111111111111111111111111111111111111111';
const DEV = '0x2222222222222222222222222222222222222222';
const TX = `0x${'a'.repeat(64)}`;

const { router } = await import('../../lib/trpc');
const { universeApiRouter } = await import('../../routers/universeApi/universeApi.routes');
const { payoutAddressFor, validateRoyaltyReport } = await import('./licensing');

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
  verifyAndClaimTx.mockReset();
  verifyAndClaimTx.mockResolvedValue({ receipt: {}, tx: {} });
  seedUniverse();
});

describe('paid universe licenses', () => {
  async function createOffer(over: Record<string, unknown> = {}) {
    return call(OWNER).createOffer({
      universeId: 'u1',
      title: 'Indie game license',
      dealType: 'LICENSE',
      priceWei: '5000000000000000',
      durationDays: 365,
      terms: { royaltyBps: 500 },
      ...over,
    });
  }

  it('owner creates an offer that pays out to the owner wallet', async () => {
    const offer = await createOffer();
    expect(offer).toMatchObject({
      payoutAddress: OWNER,
      active: true,
      terms: { commercial: true, royaltyBps: 500 },
    });
    await expect(
      call(DEV).createOffer({ universeId: 'u1', title: 'x', dealType: 'BUY', priceWei: '1' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('verifies payment against the offer price and payout, not the client', async () => {
    const offer = await createOffer();
    const deal = await call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id, txHash: TX });
    expect(verifyAndClaimTx).toHaveBeenCalledWith(TX, `universe-license:${offer.id}`, DEV, {
      expectedFrom: DEV,
      expectedTo: OWNER,
      minValueWei: '5000000000000000',
    });
    expect(deal).toMatchObject({ buyer: DEV, pricePaid: '5000000000000000', status: 'ACTIVE' });
    const days = (Date.parse(deal.endTime!) - Date.parse(deal.startTime!)) / 86_400_000;
    expect(Math.round(days)).toBe(365);
  });

  it('a failed payment check buys nothing', async () => {
    const offer = await createOffer();
    verifyAndClaimTx.mockRejectedValueOnce(new Error('tx value below minimum'));
    await expect(
      call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id, txHash: TX })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'tx value below minimum' });
    expect([...(store.get('contentDeals')?.values() ?? [])]).toHaveLength(0);
  });

  it('a priced offer needs a txHash; a free one does not, and is idempotent', async () => {
    const paid = await createOffer();
    await expect(call(DEV).buyLicense({ universeId: 'u1', offerId: paid.id })).rejects.toThrow(
      /txHash/
    );
    const free = await createOffer({ priceWei: '0', title: 'Jam license' });
    const a = await call(DEV).buyLicense({ universeId: 'u1', offerId: free.id });
    const b = await call(DEV).buyLicense({ universeId: 'u1', offerId: free.id });
    expect(a.id).toBe(b.id);
    expect(verifyAndClaimTx).not.toHaveBeenCalled();
  });

  it('a bought license gives license access, its frozen terms, and assets after acceptance', async () => {
    const offer = await createOffer();
    await call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id, txHash: TX });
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
      call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id, txHash: TX })
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('buyLicense needs the universes.license scope', async () => {
    const offer = await createOffer();
    await expect(
      call(DEV, ['universes.read', 'universes.submit']).buyLicense({
        universeId: 'u1',
        offerId: offer.id,
        txHash: TX,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('royalties', () => {
  const report = {
    universeId: 'u1',
    periodStart: '2026-10-01T00:00:00.000Z',
    periodEnd: '2026-11-01T00:00:00.000Z',
    grossRevenue: '12000.00',
    currency: 'usd',
    amountWei: '200000000000000000',
    txHash: TX,
  };

  it('a licensee with a royalty reports a verified payment to the owner', async () => {
    const offer = await call(OWNER).createOffer({
      universeId: 'u1',
      title: 'Commercial',
      dealType: 'BUY',
      priceWei: '0',
      terms: { royaltyBps: 500 },
    });
    await call(DEV).buyLicense({ universeId: 'u1', offerId: offer.id });
    const saved = await call(DEV).reportRoyalty(report);
    expect(verifyAndClaimTx).toHaveBeenCalledWith(TX, 'universe-royalty:u1', DEV, {
      expectedFrom: DEV,
      expectedTo: OWNER,
      minValueWei: '200000000000000000',
    });
    expect(saved).toMatchObject({ licensee: DEV, royaltyBps: 500, currency: 'USD' });
    expect(await call(OWNER).listRoyaltyReports({ universeId: 'u1' })).toHaveLength(1);
  });

  it('refuses callers whose terms have no royalty', async () => {
    await expect(call(DEV).reportRoyalty(report)).rejects.toThrow(/no royalty/);
  });

  it('validates the period and amounts', () => {
    expect(() => validateRoyaltyReport({ ...report, periodEnd: report.periodStart })).toThrow();
    expect(() => validateRoyaltyReport({ ...report, amountWei: '0' })).toThrow();
    expect(() => validateRoyaltyReport({ ...report, grossRevenue: '12,000' })).toThrow();
  });
});

describe('payoutAddressFor', () => {
  it('pays the Safe for a multi-sig universe and refuses non-EVM owners', () => {
    const safe = '0x3333333333333333333333333333333333333333';
    expect(payoutAddressFor({ creator: OWNER, isMultiSig: true, multiSigAddress: safe })).toBe(
      safe
    );
    expect(() => payoutAddressFor({ creator: 'So1anaBase58Address' })).toThrow(/EVM/);
  });
});
