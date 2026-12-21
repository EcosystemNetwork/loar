import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory Firestore that, like the Admin SDK, rejects a read after a write
// inside one transaction.
const store = new Map<string, Record<string, any>>();

function docRef(path: string) {
  return {
    path,
    async get() {
      const data = store.get(path);
      return { exists: !!data, data: () => data };
    },
    async update(patch: Record<string, any>) {
      store.set(path, { ...(store.get(path) ?? {}), ...patch });
    },
  };
}

const fakeDb = {
  collection: (name: string) => ({ doc: (id: string) => docRef(`${name}/${id}`) }),
  async runTransaction(fn: (tx: any) => Promise<void>) {
    let wrote = false;
    const pending: Array<() => void> = [];
    const tx = {
      async get(ref: { path: string }) {
        if (wrote) throw new Error('Firestore transactions require all reads before writes');
        const data = store.get(ref.path);
        return { exists: !!data, data: () => data };
      },
      set(ref: { path: string }, data: Record<string, any>, opts?: { merge?: boolean }) {
        wrote = true;
        pending.push(() =>
          store.set(ref.path, opts?.merge ? { ...(store.get(ref.path) ?? {}), ...data } : data)
        );
      },
    };
    await fn(tx);
    pending.forEach((apply) => apply());
  },
};

vi.mock('../lib/firebase', () => ({ db: fakeDb }));

const { fulfillStripeSubscriptionCheckout, syncStripeSubscription, tierForStripePrice } =
  await import('../routers/platformSubscriptions/platformSubscriptions.routes');
const { invoiceSubscriptionId, quotedPackage } = await import('../routes/stripe-webhook');

const session = {
  id: 'cs_1',
  mode: 'subscription',
  payment_status: 'paid',
  customer: 'cus_1',
  subscription: 'sub_1',
  metadata: { userId: 'User1', tierId: 'starter', billing: 'monthly' },
};

beforeEach(() => store.clear());

describe('fulfillStripeSubscriptionCheckout', () => {
  it('records the subscription and grants credits once', async () => {
    expect(await fulfillStripeSubscriptionCheckout(session)).toBe('fulfilled');
    expect(await fulfillStripeSubscriptionCheckout(session)).toBe('duplicate');
    const credits = store.get('userCredits/user1');
    expect(credits?.balance).toBeGreaterThan(0);
    const granted = credits?.balance;
    expect(store.get('platformSubscriptions/user1')).toMatchObject({
      status: 'active',
      stripeSubscriptionId: 'sub_1',
      cancelAtPeriodEnd: false,
    });
    expect(store.get('userCredits/user1')?.balance).toBe(granted);
  });

  it('waits for async payment before granting', async () => {
    expect(await fulfillStripeSubscriptionCheckout({ ...session, payment_status: 'unpaid' })).toBe(
      'pending'
    );
    expect(store.size).toBe(0);
  });

  it('keeps cancel-at-period-end and createdAt on renewal', async () => {
    await fulfillStripeSubscriptionCheckout(session);
    const createdAt = store.get('platformSubscriptions/user1')?.createdAt;
    store.set('platformSubscriptions/user1', {
      ...store.get('platformSubscriptions/user1'),
      cancelAtPeriodEnd: true,
    });
    await fulfillStripeSubscriptionCheckout({
      ...session,
      id: 'inv-in_2',
      payment_status: undefined,
      periodEnd: 1_900_000_000,
    });
    const sub = store.get('platformSubscriptions/user1');
    expect(sub?.cancelAtPeriodEnd).toBe(true);
    expect(sub?.createdAt).toBe(createdAt);
    expect(sub?.currentPeriodEnd).toEqual(new Date(1_900_000_000 * 1000));
  });
});

describe('syncStripeSubscription', () => {
  it('marks a deleted subscription canceled', async () => {
    await fulfillStripeSubscriptionCheckout(session);
    const res = await syncStripeSubscription(
      { id: 'sub_1', status: 'canceled', metadata: session.metadata },
      true
    );
    expect(res).toBe('synced');
    expect(store.get('platformSubscriptions/user1')?.status).toBe('canceled');
  });

  it('ignores events for a subscription the record no longer points at', async () => {
    await fulfillStripeSubscriptionCheckout(session);
    const res = await syncStripeSubscription(
      { id: 'sub_old', status: 'canceled', metadata: session.metadata },
      true
    );
    expect(res).toBe('ignored');
    expect(store.get('platformSubscriptions/user1')?.status).toBe('active');
  });

  it('maps a portal plan change through the configured price ids', () => {
    process.env.STRIPE_PRICE_PLUS = 'price_plus';
    expect(tierForStripePrice('price_plus')).toEqual({ tierId: 'plus', billing: 'monthly' });
    expect(tierForStripePrice('price_unknown')).toBeNull();
  });
});

describe('webhook helpers', () => {
  it('reads the invoice subscription from new and legacy payloads', () => {
    expect(
      invoiceSubscriptionId({ parent: { subscription_details: { subscription: 'sub_new' } } })
    ).toBe('sub_new');
    expect(invoiceSubscriptionId({ subscription: 'sub_old' })).toBe('sub_old');
    expect(invoiceSubscriptionId({ subscription: { id: 'sub_obj' } })).toBe('sub_obj');
    expect(invoiceSubscriptionId({})).toBeNull();
  });

  it('grants the quote recorded on the intent, falling back to the static package', () => {
    const base = { id: 'p', credits: 100, bonusCredits: 10, fiatPriceUsd: 10 };
    expect(
      quotedPackage(base, { expectedAmountCents: '1250', credits: '100', bonusCredits: '20' })
    ).toMatchObject({ fiatPriceUsd: 12.5, credits: 100, bonusCredits: 20 });
    expect(quotedPackage(base, {})).toBe(base);
    expect(quotedPackage(base, { expectedAmountCents: 'x', credits: '5' })).toBe(base);
  });
});
