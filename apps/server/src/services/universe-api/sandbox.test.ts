import { describe, expect, it, vi } from 'vitest';

// Same in-memory Firestore as licensing.test.ts.
const store = vi.hoisted(() => new Map<string, Map<string, Record<string, unknown>>>());

vi.mock('../../lib/firebase', () => {
  let seq = 0;
  const col = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };
  const snap = (name: string, id: string) => {
    const data = col(name).get(id);
    return { id, exists: !!data, data: () => (data ? { ...data } : undefined) };
  };
  const docRef = (name: string, id: string): any => ({
    id,
    get: async () => snap(name, id),
    set: async (data: Record<string, unknown>) => void col(name).set(id, { ...data }),
    update: async (patch: Record<string, unknown>) =>
      void col(name).set(id, { ...col(name).get(id), ...patch }),
  });
  const query = (name: string, filters: Array<[string, unknown]>, max = Infinity): any => ({
    where: (field: string, _op: string, value: unknown) =>
      query(name, [...filters, [field, value]], max),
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
    },
  };
});

const { router } = await import('../../lib/trpc');
const { universeApiRouter } = await import('../../routers/universeApi/universeApi.routes');
const { routeEvent, WEBHOOK_EVENTS } = await import('./webhooks');
const { sandboxDecision, SANDBOX_PAYOUT } = await import('./sandbox');

const DEV = '0x3333333333333333333333333333333333333333';
const OTHER = '0x4444444444444444444444444444444444444444';
const api = router({ universeApi: universeApiRouter });
const as = (wallet: string, perms = ['universes.read', 'universes.submit', 'universes.license']) =>
  api.createCaller({ user: { uid: wallet, address: wallet, apiKeyPermissions: perms } } as never)
    .universeApi;
const universeId = 'sandbox';

describe('sandbox universe', () => {
  it('runs the whole flow for any key with no owner and no payment', async () => {
    const dev = as(DEV);

    // Every caller starts with a grant that can submit.
    const access = await dev.access({ universeId });
    expect(access).toMatchObject({ universeId, level: 'grant', canSubmit: true, canManage: false });
    expect(access.license.assetsWithheld).toBe(true);

    // Assets wait for the terms, as in a real universe.
    const before = await dev.manifest({ universeId });
    expect(before.entities.length).toBeGreaterThan(3);
    expect(before.entities.every((e) => e.assets === null)).toBe(true);

    await dev.acceptTerms({ universeId, termsId: access.license.termsId! });
    const after = await dev.manifest({ universeId });
    const ember = after.entities.find((e) => e.id === 'ent_sbx_ember')!;
    expect(ember.assets?.model).toMatchObject({
      rigged: true,
      glbUrl: expect.stringMatching(/^https:\/\/raw\.githubusercontent\.com\/.+\/Fox\.glb$/),
    });
    expect(after.relations.length).toBeGreaterThan(0);
    expect(after.version).not.toBe(before.version);

    // The ETag source is stable between calls.
    expect((await dev.manifest({ universeId })).version).toBe(after.version);
    expect(await dev.entity({ universeId, entityId: 'ent_sbx_lantern' })).toMatchObject({
      kind: 'thing',
    });

    // Submissions are reviewed at once and never touch canon.
    const ok = await dev.submit({
      universeId,
      kind: 'model',
      entityId: 'ent_sbx_courier',
      url: 'https://studio.example/ari.glb',
      title: 'Ari, low-poly',
      rights: 'original',
    });
    expect(ok).toMatchObject({ status: 'approved', review: { appliedTo: 'ent_sbx_courier' } });
    const no = await dev.submit({
      universeId,
      kind: 'image',
      entityId: 'ent_sbx_ember',
      dataBase64: Buffer.from('png').toString('base64'),
      filename: 'ember.png',
      title: 'Please reject me',
      rights: 'original',
    });
    expect(no).toMatchObject({ status: 'rejected', review: { appliedTo: null } });
    expect(no.url).toMatch(/^https:\/\/sandbox\.invalid\/uploads\/[0-9a-f]{64}\/ember\.png$/);
    expect(await dev.listSubmissions({ universeId })).toHaveLength(2);
    expect(await dev.listSubmissions({ universeId, status: 'rejected' })).toHaveLength(1);
    expect(await dev.getSubmission({ universeId, submissionId: no.id })).toEqual(no);
    await expect(
      as(OTHER).getSubmission({ universeId, submissionId: no.id })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(dev.withdrawSubmission({ universeId, submissionId: ok.id })).rejects.toMatchObject(
      { code: 'CONFLICT' }
    );
    expect(await dev.manifest({ universeId })).toMatchObject({ version: after.version });

    // A simulated paid license: any well-formed tx, never checked.
    const offers = await dev.listOffers({ universeId });
    const paid = offers.find((o) => o.priceWei !== '0')!;
    expect(paid.payoutAddress).toBe(SANDBOX_PAYOUT);
    await expect(dev.buyLicense({ universeId, offerId: paid.id })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    const license = await dev.buyLicense({
      universeId,
      offerId: paid.id,
      txHash: `0x${'ab'.repeat(32)}`,
    });
    expect(license).toMatchObject({ offerId: paid.id, buyer: DEV, status: 'ACTIVE' });
    expect(await dev.listLicenses({ universeId })).toHaveLength(1);

    // The license replaces the grant, with its own terms to accept.
    const licensed = await dev.access({ universeId });
    expect(licensed.level).toBe('license');
    expect(licensed.license.terms?.royaltyBps).toBe(500);
    expect(licensed.license.accepted).toBe(false);

    const report = await dev.reportRoyalty({
      universeId,
      periodStart: '2026-10-01T00:00:00Z',
      periodEnd: '2026-11-01T00:00:00Z',
      grossRevenue: '1200.00',
      currency: 'USD',
      amountWei: '1000',
      txHash: `0x${'cd'.repeat(32)}`,
    });
    expect(report).toMatchObject({ licensee: DEV, royaltyBps: 500 });
    expect(await dev.listRoyaltyReports({ universeId })).toHaveLength(1);
  });

  it('keeps each caller to their own records', async () => {
    const other = as(OTHER);
    expect(await other.listSubmissions({ universeId })).toEqual([]);
    expect(await other.listLicenses({ universeId })).toEqual([]);
    expect((await other.access({ universeId })).level).toBe('grant');
  });

  it('has no owner, so owner actions are refused', async () => {
    const owner = as(DEV, ['universes.read', 'universes.manage']);
    await expect(owner.listGrants({ universeId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      owner.updateSettings({ universeId, openSubmissions: false })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses entities that are not in the sandbox', async () => {
    await expect(
      as(DEV).submit({
        universeId,
        kind: 'model',
        entityId: 'ent_real_thing',
        url: 'https://studio.example/x.glb',
        title: 'x',
        rights: 'original',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('auto-approves access requests', async () => {
    const grant = await as(OTHER).requestAccess({ universeId, wantSubmit: true });
    expect(grant).toMatchObject({ status: 'active', permissions: ['read', 'submit'] });
  });

  it('reviews by title', () => {
    expect(sandboxDecision('Ari v2')).toBe('approved');
    expect(sandboxDecision('REJECT this')).toBe('rejected');
  });
});

describe('sandbox webhooks', () => {
  const subs = [
    {
      id: 'mine',
      data: { active: true, events: [...WEBHOOK_EVENTS], audience: 'self', subscriber: DEV },
    },
    {
      id: 'theirs',
      data: { active: true, events: [...WEBHOOK_EVENTS], audience: 'self', subscriber: OTHER },
    },
  ];

  it('send every event only to the caller it is about', () => {
    expect(routeEvent('license.purchased', DEV, subs, true).map((s) => s.id)).toEqual(['mine']);
    expect(routeEvent('submission.created', OTHER, subs, true).map((s) => s.id)).toEqual([
      'theirs',
    ]);
    // Outside the sandbox, owner events still go only to owner endpoints.
    expect(routeEvent('license.purchased', DEV, subs, false)).toEqual([]);
  });
});
