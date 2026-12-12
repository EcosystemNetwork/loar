/**
 * Regression: recordDeal used to verify the payment tx against the buyer's own
 * `pricePaid` and let the buyer pick `durationDays`, so a 1-wei transfer
 * bought any license, for as long as the buyer liked. The price and length
 * now come from the listing or an approved license request.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, Map<string, Record<string, unknown>>>());

vi.mock('../../lib/firebase', () => {
  let seq = 0;
  const col = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };
  const docRef = (name: string, id: string): any => ({
    id,
    get: async () => {
      const data = col(name).get(id);
      return { id, exists: !!data, data: () => (data ? { ...data } : undefined) };
    },
    set: async (data: Record<string, unknown>) => void col(name).set(id, { ...data }),
    update: async (patch: Record<string, unknown>) =>
      void col(name).set(id, { ...(col(name).get(id) ?? {}), ...patch }),
  });
  return {
    firebaseAvailable: true,
    db: {
      collection: (name: string) => ({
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

const verifyAndClaimTx = vi.hoisted(() => vi.fn());
vi.mock('../../services/tx-verify', () => ({ verifyAndClaimTx }));
vi.mock('../../services/revenue-recorder', () => ({
  recordRevenueEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../lib/content-status', () => ({ assertContentOperable: vi.fn() }));

const SELLER = '0x1111111111111111111111111111111111111111';
const BUYER = '0x2222222222222222222222222222222222222222';
const TX = `0x${'b'.repeat(64)}`;

const { router } = await import('../../lib/trpc');
const { contentLicensingRouter, quoteDeal } = await import('./contentLicensing.routes');

const buyer = () =>
  router({ contentLicensing: contentLicensingRouter }).createCaller({
    user: { uid: BUYER, address: BUYER },
    clientIp: '127.0.0.1',
  } as never).contentLicensing;

const registration = {
  contentHash: 'hash-1',
  contentId: 'content-1',
  universeId: 'u1',
  creatorUid: SELLER,
  creatorAddress: SELLER,
  buyPrice: '1000',
  rentPricePerDay: '10',
  licenseFee: '500',
  licenseDurationDays: 30,
  active: true,
  totalSales: 0,
  totalRevenue: '0',
};

const deals = () => [...(store.get('contentDeals')?.values() ?? [])];

beforeEach(() => {
  store.clear();
  store.set('contentRegistrations', new Map([['reg-1', { ...registration }]]));
  verifyAndClaimTx.mockReset();
  verifyAndClaimTx.mockResolvedValue({ receipt: {}, tx: {} });
});

const base = { contentHash: 'hash-1', registrationId: 'reg-1', txHash: TX };

describe('recordDeal pricing', () => {
  it('verifies the tx against the list price, not the buyer claim', async () => {
    await expect(
      buyer().recordDeal({ ...base, dealType: 'LICENSE', pricePaid: '1' })
    ).rejects.toThrow(/costs 500 wei/);
    expect(verifyAndClaimTx).not.toHaveBeenCalled();

    const deal = await buyer().recordDeal({ ...base, dealType: 'LICENSE', pricePaid: '500' });
    expect(verifyAndClaimTx.mock.calls[0][3]).toMatchObject({ minValueWei: '500' });
    expect(deal.pricePaid).toBe('500');
  });

  it('records the verified price even if the buyer claims more', async () => {
    const deal = await buyer().recordDeal({ ...base, dealType: 'BUY', pricePaid: '999999999' });
    expect(deal.pricePaid).toBe('1000');
    expect(store.get('contentRegistrations')!.get('reg-1')!.totalRevenue).toBe('1000');
  });

  it('the seller sets the license length; the buyer cannot extend it', async () => {
    const deal = await buyer().recordDeal({
      ...base,
      dealType: 'LICENSE',
      pricePaid: '500',
      durationDays: 100000,
    });
    const days = (deal.endTime!.getTime() - deal.startTime.getTime()) / 86_400_000;
    expect(days).toBe(30);
  });

  it('rent is priced per day', async () => {
    await expect(
      buyer().recordDeal({ ...base, dealType: 'RENT', pricePaid: '10', durationDays: 7 })
    ).rejects.toThrow(/costs 70 wei/);
    const deal = await buyer().recordDeal({
      ...base,
      dealType: 'RENT',
      pricePaid: '70',
      durationDays: 7,
    });
    expect(deal.durationDays).toBe(7);
    await expect(
      buyer().recordDeal({ ...base, dealType: 'RENT', pricePaid: '70' })
    ).rejects.toThrow(/durationDays/);
  });

  it('refuses deal types the seller does not offer, and inactive listings', async () => {
    store.get('contentRegistrations')!.set('reg-1', { ...registration, buyPrice: '0' });
    await expect(buyer().recordDeal({ ...base, dealType: 'BUY', pricePaid: '0' })).rejects.toThrow(
      /not for sale/
    );
    store.get('contentRegistrations')!.set('reg-1', { ...registration, active: false });
    await expect(
      buyer().recordDeal({ ...base, dealType: 'LICENSE', pricePaid: '500' })
    ).rejects.toThrow(/no longer available/);
    expect(deals()).toHaveLength(0);
  });

  it('rejects a contentHash that does not match the registration', async () => {
    await expect(
      buyer().recordDeal({ ...base, contentHash: 'other', dealType: 'BUY', pricePaid: '1000' })
    ).rejects.toThrow(/contentHash/);
  });

  it('an approved request sets the price and length, and is used once', async () => {
    store.set(
      'licenseRequests',
      new Map([
        [
          'req-1',
          {
            registrationId: 'reg-1',
            dealType: 'LICENSE',
            buyerUid: BUYER,
            proposedPrice: '200',
            counterPrice: '300',
            durationDays: 90,
            status: 'APPROVED',
          },
        ],
      ])
    );
    await expect(
      buyer().recordDeal({ ...base, dealType: 'LICENSE', pricePaid: '200', requestId: 'req-1' })
    ).rejects.toThrow(/costs 300 wei/);
    const deal = await buyer().recordDeal({
      ...base,
      dealType: 'LICENSE',
      pricePaid: '300',
      requestId: 'req-1',
    });
    expect(deal).toMatchObject({ pricePaid: '300', durationDays: 90, requestId: 'req-1' });
    expect(store.get('licenseRequests')!.get('req-1')!.status).toBe('COMPLETED');
    await expect(
      buyer().recordDeal({ ...base, dealType: 'LICENSE', pricePaid: '300', requestId: 'req-1' })
    ).rejects.toThrow(/completed, not approved/);
  });

  it('someone else’s or a pending request does not apply', async () => {
    store.set(
      'licenseRequests',
      new Map([
        [
          'theirs',
          {
            registrationId: 'reg-1',
            dealType: 'LICENSE',
            buyerUid: SELLER,
            proposedPrice: '1',
            status: 'APPROVED',
          },
        ],
        [
          'pending',
          {
            registrationId: 'reg-1',
            dealType: 'LICENSE',
            buyerUid: BUYER,
            proposedPrice: '1',
            status: 'PENDING',
          },
        ],
      ])
    );
    await expect(
      buyer().recordDeal({ ...base, dealType: 'LICENSE', pricePaid: '1', requestId: 'theirs' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      buyer().recordDeal({ ...base, dealType: 'LICENSE', pricePaid: '1', requestId: 'pending' })
    ).rejects.toThrow(/not approved/);
  });
});

describe('quoteDeal', () => {
  it('treats junk prices as not offered', () => {
    expect(() => quoteDeal({ registration: { buyPrice: 'abc' }, dealType: 'BUY' })).toThrow(
      /not for sale/
    );
    expect(() => quoteDeal({ registration: { buyPrice: '-5' }, dealType: 'BUY' })).toThrow(
      /not for sale/
    );
  });

  it('a license with no seller length has no end date', () => {
    expect(quoteDeal({ registration: { licenseFee: '5' }, dealType: 'LICENSE' })).toEqual({
      priceWei: 5n,
      durationDays: null,
    });
  });
});
