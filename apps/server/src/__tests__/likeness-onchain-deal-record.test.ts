/**
 * recordOnChainDeal must bind the tx event, refuse a spoofed dealType,
 * refuse inactive/expired deals, and reject tx/deal replay.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listing = {
  id: 'listing-1',
  entityId: 'entity-1',
  entityKind: 'voice',
  consentId: 'consent-1',
  sellerUid: '0xseller',
  sellerAddress: '0xseller',
  active: true,
  onChainContentHash: '0x' + '11'.repeat(32),
  onChainChainId: 11155111,
  totalSales: 0,
  totalRevenueWei: '0',
};

const buyer = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const txHash = '0x' + 'ab'.repeat(32);

const state = vi.hoisted(() => ({
  event: null as null | {
    dealId: bigint;
    contentHash: string;
    buyer: string;
    dealType: 0 | 1 | 2;
    eventName: string;
  },
  deal: null as null | {
    dealId: bigint;
    dealType: 0 | 1 | 2;
    pricePaid: bigint;
    startTime: bigint;
    endTime: bigint;
    status: number;
    buyer: string;
    contentHash: string;
  },
  claims: new Map<string, unknown>(),
  deals: new Map<string, unknown>(),
  listingTotals: { totalSales: 0, totalRevenueWei: '0' },
}));

vi.mock('../services/likeness-onchain', async (orig) => ({
  ...(await orig<typeof import('../services/likeness-onchain')>()),
  readLicensingDealFromTx: async () => ({
    receiptOk: !!state.event,
    event: state.event,
  }),
  readDealById: async () => state.deal,
}));

vi.mock('../services/revenue-recorder', () => ({
  recordRevenueEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/firebase', () => {
  const listings = new Map<string, unknown>([['listing-1', listing]]);
  const consents = new Map<string, unknown>([
    ['consent-1', { status: 'active', allowedUseCases: ['gaming'] }],
  ]);
  return {
    firebaseAvailable: true,
    db: {
      collection: (name: string) => ({
        doc: (id: string) => ({
          id,
          collectionName: name,
          get: async () => {
            if (name === 'likenessListings') {
              const data = listings.get(id);
              return { exists: !!data, data: () => data };
            }
            if (name === 'usedTransactionHashes' || name === 'likenessOnChainDealClaims') {
              const data = state.claims.get(`${name}:${id}`);
              return { exists: !!data, data: () => data };
            }
            return { exists: false, data: () => null };
          },
          set: async (data: unknown) => {
            if (name === 'likenessDeals') state.deals.set(id, data);
          },
          collection: () => ({
            doc: (rev: string) => ({
              get: async () => {
                const data = consents.get(rev);
                return { exists: !!data, data: () => data };
              },
            }),
          }),
        }),
      }),
      runTransaction: async (fn: (tx: any) => Promise<void>) => {
        const tx = {
          get: async (ref: { id: string; collectionName: string }) => {
            const data = state.claims.get(`${ref.collectionName}:${ref.id}`);
            if (ref.collectionName === 'likenessListings') {
              return { exists: true, data: () => ({ ...listing, ...state.listingTotals }) };
            }
            return { exists: !!data, data: () => data };
          },
          set: (ref: { id: string; collectionName: string }, data: unknown) => {
            if (ref.collectionName === 'likenessDeals') state.deals.set(ref.id, data);
            else state.claims.set(`${ref.collectionName}:${ref.id}`, data);
          },
          update: (_ref: unknown, patch: { totalSales: number; totalRevenueWei: string }) => {
            state.listingTotals = {
              totalSales: patch.totalSales,
              totalRevenueWei: patch.totalRevenueWei,
            };
          },
        };
        await fn(tx);
      },
    },
  };
});

async function caller() {
  const { router } = await import('../lib/trpc');
  const { likenessMarketplaceRouter } =
    await import('../routers/likenessMarketplace/likenessMarketplace.routes');
  return router({ likenessMarketplace: likenessMarketplaceRouter }).createCaller({
    user: { uid: buyer, address: buyer, email: 'b@example.com' },
    clientIp: '127.0.0.1',
  } as never);
}

beforeEach(() => {
  state.event = {
    dealId: 7n,
    contentHash: listing.onChainContentHash,
    buyer,
    dealType: 1,
    eventName: 'ContentRented',
  };
  state.deal = {
    dealId: 7n,
    dealType: 1,
    pricePaid: 100n,
    startTime: 1n,
    endTime: BigInt(Math.floor(Date.now() / 1000) + 86400),
    status: 0,
    buyer,
    contentHash: listing.onChainContentHash,
  };
  state.claims = new Map();
  state.deals = new Map();
  state.listingTotals = { totalSales: 0, totalRevenueWei: '0' };
});

describe('recordOnChainDeal binding and replay', () => {
  it('rejects recording a rental as a perpetual BUY', async () => {
    const c = await caller();
    await expect(
      c.likenessMarketplace.recordOnChainDeal({
        listingId: 'listing-1',
        dealType: 'BUY',
        declaredUseCase: 'gaming',
        txHash,
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(state.deals.size).toBe(0);
  });

  it('rejects an inactive or expired on-chain deal', async () => {
    state.deal = { ...state.deal!, status: 1 };
    const c = await caller();
    await expect(
      c.likenessMarketplace.recordOnChainDeal({
        listingId: 'listing-1',
        dealType: 'LEASE',
        declaredUseCase: 'gaming',
        txHash,
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    state.deal = {
      ...state.deal!,
      status: 0,
      endTime: 1n,
    };
    await expect(
      c.likenessMarketplace.recordOnChainDeal({
        listingId: 'listing-1',
        dealType: 'LEASE',
        declaredUseCase: 'gaming',
        txHash,
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('records a matching rental once and rejects replay of the same tx or deal', async () => {
    const c = await caller();
    const first = await c.likenessMarketplace.recordOnChainDeal({
      listingId: 'listing-1',
      dealType: 'LEASE',
      declaredUseCase: 'gaming',
      txHash,
    });
    expect(first.dealType).toBe('LEASE');
    expect(state.listingTotals.totalSales).toBe(1);

    await expect(
      c.likenessMarketplace.recordOnChainDeal({
        listingId: 'listing-1',
        dealType: 'LEASE',
        declaredUseCase: 'gaming',
        txHash,
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(state.listingTotals.totalSales).toBe(1);
  });
});
