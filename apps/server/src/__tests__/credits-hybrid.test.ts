/**
 * Hybrid credits end to end against the Firestore emulator: who is charged,
 * the balance gate, reconcile/refund, and the paid scope that is the only way
 * to get LOAR's server key.
 *
 * Prereq: firebase emulators:start --only firestore --project loar-db
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import './_real-firebase';

// Which users hold their own key for which provider.
const byok = vi.hoisted(() => new Set<string>());
vi.mock('../services/provider-keys/store', async (orig) => ({
  ...(await orig<typeof import('../services/provider-keys/store')>()),
  exists: async (uid: string, provider: string) => byok.has(`${uid}:${provider}`),
  loadPlaintext: async (uid: string, provider: string) => `own-${provider}-${uid}`,
}));
// Kill switch / spend caps are covered elsewhere.
vi.mock('../lib/generation-guards', () => ({ assertGenerationAllowed: async () => {} }));

const { db } = await import('../lib/firebase');
const credits = await import('../services/credits');
const { resolveProviderKey } = await import('../services/provider-keys');
const { finalizeGenerationFailure } = await import('../lib/refund-audit');

const fs = db!;
let uid: string;

async function balance(u = uid): Promise<number> {
  return ((await fs.collection('userCredits').doc(u).get()).data()?.balance as number) ?? 0;
}
async function reservation(id: string) {
  return (await fs.collection('creditReservations').doc(id).get()).data();
}
const job = (over: Partial<Parameters<typeof credits.reserve>[0]> = {}) => ({
  userId: uid,
  modelId: 'flux-test',
  provider: 'fal',
  estimatedCredits: 30,
  creditsPayable: true,
  ...over,
});

beforeEach(async () => {
  uid = `u-${randomUUID()}`;
  byok.clear();
  process.env.CREDITS_ENABLED = 'true';
  process.env.FAL_KEY = 'loar-fal-server-key';
  await fs
    .collection('userCredits')
    .doc(uid)
    .set({ balance: 100, paidBalance: 100, totalSpent: 0 });
});
afterEach(() => {
  delete process.env.CREDITS_ENABLED;
  delete process.env.FAL_KEY;
});

describe('who is charged', () => {
  it('charges a user without their own key and records the spend', async () => {
    const r = await credits.reserve(job());
    expect(r).toMatchObject({ paid: true, charged: 30, balanceAfter: 70 });
    expect(await balance()).toBe(70);
    expect(await reservation(r.reservationId)).toMatchObject({ status: 'pending', byok: false });
    const spend = await fs
      .collection('creditTransactions')
      .where('reservationId', '==', r.reservationId)
      .get();
    expect(spend.docs.map((d) => d.data())).toEqual([
      expect.objectContaining({ uid, type: 'spend', credits: -30 }),
    ]);
  });

  it('never charges a user who brings their own key', async () => {
    byok.add(`${uid}:fal`);
    const r = await credits.reserve(job());
    expect(r).toMatchObject({ paid: false, charged: 0, balanceAfter: null });
    expect(r.reservationId.startsWith(credits.BYOK_RESERVATION_PREFIX)).toBe(true);
    expect(await balance()).toBe(100);
  });

  it('charges nothing when credits are off, the route did not opt in, or LOAR has no key', async () => {
    delete process.env.CREDITS_ENABLED;
    expect((await credits.reserve(job())).paid).toBe(false);
    process.env.CREDITS_ENABLED = 'true';
    expect((await credits.reserve(job({ creditsPayable: false }))).paid).toBe(false);
    expect((await credits.reserve(job({ provider: 'gpu-community' }))).paid).toBe(false);
    delete process.env.FAL_KEY;
    expect((await credits.reserve(job())).paid).toBe(false);
    expect(await balance()).toBe(100);
  });

  it('refuses when the balance is short, with a message the MCP client maps to INSUFFICIENT_CREDITS', async () => {
    const err = await credits.reserve(job({ estimatedCredits: 101 })).catch((e) => e);
    expect(err).toBeInstanceOf(TRPCError);
    expect(err.code).toBe('FORBIDDEN');
    expect(err.message.toLowerCase()).toContain('credits');
    expect(err.cause).toBeInstanceOf(credits.InsufficientCreditsError);
    expect(await balance()).toBe(100);
  });
});

describe('server key only inside the paid scope', () => {
  it('hands out the server key during paid work, never outside it', async () => {
    await expect(resolveProviderKey(uid, 'fal')).rejects.toThrow(/No fal API key/);
    const key = await credits.withReservation(job(), async () => ({
      result: await resolveProviderKey(uid, 'fal'),
    }));
    expect(key).toMatchObject({ source: 'server', apiKey: 'loar-fal-server-key' });
    await expect(resolveProviderKey(uid, 'fal')).rejects.toThrow(/No fal API key/);
  });

  it("never lends one user's paid scope to another user", async () => {
    const r = await credits.reserve(job());
    await credits.runInPaidScope({ userId: uid, reservationId: r.reservationId }, async () => {
      await expect(resolveProviderKey('someone-else', 'fal')).rejects.toThrow(/No fal API key/);
    });
  });

  it('prefers the user key and does not charge when they have one', async () => {
    byok.add(`${uid}:fal`);
    const key = await credits.withReservation(job(), async () => ({
      result: await resolveProviderKey(uid, 'fal'),
    }));
    expect(key).toMatchObject({ source: 'byok', apiKey: `own-fal-${uid}` });
    expect(await balance()).toBe(100);
  });

  it('resumes the scope for queued work only for a live paid reservation', async () => {
    const r = await credits.reserve(job());
    const viaResume = () =>
      credits.resumePaidScope(r.reservationId, uid, () => resolveProviderKey(uid, 'fal'));
    await expect(viaResume()).resolves.toMatchObject({ source: 'server' });
    await expect(
      credits.resumePaidScope(r.reservationId, 'someone-else', () =>
        resolveProviderKey('someone-else', 'fal')
      )
    ).rejects.toThrow(/No fal API key/);
    await credits.cancel(r.reservationId, 'test');
    await expect(viaResume()).rejects.toThrow(/No fal API key/);
  });

  it('does not resume the scope of a reservation that was already charged', async () => {
    const r = await credits.reserve(job());
    await credits.reconcile({ reservationId: r.reservationId, actualCredits: 30 });
    await expect(
      credits.resumePaidScope(r.reservationId, uid, () => resolveProviderKey(uid, 'fal'))
    ).rejects.toThrow(/No fal API key/);
  });
});

describe('settling', () => {
  it('refunds the difference when the job cost less than reserved', async () => {
    await credits.withReservation(job(), async () => ({ result: 'ok', actualCredits: 20 }));
    expect(await balance()).toBe(80);
  });

  it('refunds in full when the work throws, and only once', async () => {
    const r = await credits.reserve(job());
    const boom = credits.withReservation(job(), async () => {
      throw new Error('provider exploded');
    });
    await expect(boom).rejects.toThrow('provider exploded');
    expect(await balance()).toBe(70); // the failed job refunded; only `r` is still held
    await credits.cancel(r.reservationId, 'x');
    await credits.cancel(r.reservationId, 'x');
    expect(await balance()).toBe(100);
    expect(await reservation(r.reservationId)).toMatchObject({ status: 'cancelled' });
  });

  it('charges an overrun the balance covers, else marks it blocked', async () => {
    const a = await credits.reserve(job());
    expect(
      await credits.reconcile({ reservationId: a.reservationId, actualCredits: 40 })
    ).toMatchObject({ status: 'reconciled', charged: 10, balanceAfter: 60 });
    const b = await credits.reserve(job({ estimatedCredits: 50 }));
    expect(
      await credits.reconcile({ reservationId: b.reservationId, actualCredits: 500 })
    ).toMatchObject({ status: 'overrun_blocked', charged: 0, balanceAfter: 10 });
    expect(
      await credits.reconcile({ reservationId: b.reservationId, actualCredits: 1 })
    ).toMatchObject({ status: 'already_reconciled' });
  });

  it('refunds a failed paid video generation once', async () => {
    const r = await credits.reserve(job());
    const genId = `g-${randomUUID()}`;
    await fs.collection('videoGenerations').doc(genId).set({
      userId: uid,
      status: 'running',
      creditsCharged: 30,
      creditReservationId: r.reservationId,
      creditsPaid: true,
    });
    const input = {
      userId: uid,
      generationId: genId,
      creditsCharged: 30,
      failureReason: 'x',
      latencyMs: 1,
    };
    expect(await finalizeGenerationFailure(fs, input)).toBe('refunded');
    expect(await finalizeGenerationFailure(fs, input)).toBe('already_refunded');
    expect(await balance()).toBe(100);
  });

  it('marks a BYOK video failure without touching any balance', async () => {
    const genId = `g-${randomUUID()}`;
    await fs
      .collection('videoGenerations')
      .doc(genId)
      .set({
        userId: uid,
        status: 'running',
        creditsCharged: 0,
        creditReservationId: `${credits.BYOK_RESERVATION_PREFIX}x`,
        creditsPaid: false,
      });
    expect(
      await finalizeGenerationFailure(fs, {
        userId: uid,
        generationId: genId,
        creditsCharged: 0,
        failureReason: 'x',
        latencyMs: 1,
      })
    ).toBe('not_charged');
    expect(await balance()).toBe(100);
  });
});

describe('cancelling never creates credits', () => {
  async function jobsCaller() {
    const { router } = await import('../lib/trpc');
    const { jobsRouter } = await import('../routers/jobs/jobs.routes');
    return router({ jobs: jobsRouter }).createCaller({
      user: { uid, address: uid, email: 'credits@test.com' },
      clientIp: '127.0.0.1',
    } as any);
  }

  it('refunds nothing for a BYOK job that only recorded a creditsCharged estimate', async () => {
    const jobId = `t-${randomUUID()}`;
    await fs.collection('threeDGenerations').doc(jobId).set({
      userId: uid,
      status: 'queued',
      creditsCharged: 50,
      createdAt: new Date(),
    });
    const out = await (await jobsCaller()).jobs.cancel({ jobId, kind: '3d' });
    expect(out).toMatchObject({ refunded: 0 });
    expect(await balance()).toBe(100);
  });

  it('keeps the charge when the user cancels a credit-paid job', async () => {
    const r = await credits.reserve(job());
    const jobId = `i-${randomUUID()}`;
    await fs.collection('imageGenerations').doc(jobId).set({
      userId: uid,
      status: 'running',
      creditsCharged: 30,
      creditReservationId: r.reservationId,
      creditsPaid: true,
      createdAt: new Date(),
    });
    const c = await jobsCaller();
    expect(await c.jobs.cancel({ jobId, kind: 'image' })).toMatchObject({ refunded: 0 });
    expect(await balance()).toBe(70);
    expect(await reservation(r.reservationId)).toMatchObject({ status: 'reconciled' });
    // Settled, so a later failure sweep cannot hand the credits back.
    await credits.cancel(r.reservationId, 'late failure');
    expect(await balance()).toBe(70);
  });
});

describe('raid limits', () => {
  const user = () => fs.collection('userCredits').doc(uid);
  const day = () => fs.collection('creditDailySpend').doc(credits.spendDay());

  const freeUser = () => user().set({ balance: 100, paidBalance: 0, totalSpent: 0 });

  it('lets a new account spend its free credits, up to the shared daily allowance', async () => {
    await freeUser();
    const r = await credits.reserve(job());
    expect(r).toMatchObject({ paid: true, balanceAfter: 70 });
    await credits.cancel(r.reservationId, 'test');
    expect((await user().get()).data()).toMatchObject({ balance: 100, paidBalance: 0 });

    process.env.CREDITS_DAILY_FREE_CAP = '0';
    try {
      await expect(credits.reserve(job())).rejects.toThrow(/free credits are all used up/);
      // Paid credits still work when the free allowance is gone.
      await user().set({ balance: 200, paidBalance: 100 }, { merge: true });
      await credits.reserve(job());
      expect((await user().get()).data()).toMatchObject({ balance: 170, paidBalance: 70 });
    } finally {
      delete process.env.CREDITS_DAILY_FREE_CAP;
    }
  });

  it('refunds a mixed job without turning free credits into paid ones', async () => {
    await user().set({ balance: 50, paidBalance: 30, totalSpent: 0 });
    const r = await credits.reserve(job({ estimatedCredits: 40 })); // 20 free + 20 paid
    expect((await user().get()).data()).toMatchObject({ balance: 10, paidBalance: 10 });
    await credits.reconcile({ reservationId: r.reservationId, actualCredits: 10 });
    expect((await user().get()).data()).toMatchObject({ balance: 40, paidBalance: 30 });
  });

  it('refuses an account on hold', async () => {
    await user().set({ creditHold: true }, { merge: true });
    await expect(credits.reserve(job())).rejects.toThrow(/on hold/);
    expect(await balance()).toBe(100);
  });

  it('holds the daily limit against parallel requests', async () => {
    await user().set({ balance: 9000, paidBalance: 9000, totalSpent: 0 });
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => credits.reserve(job({ estimatedCredits: 1000 })))
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2); // 2,500 a day
    expect(await balance()).toBe(7000);
    for (const r of results) {
      if (r.status === 'fulfilled') await credits.cancel(r.value.reservationId, 'test');
    }
  });

  it('stops every account at the platform limit', async () => {
    process.env.CREDITS_DAILY_PLATFORM_CAP = '0';
    try {
      await expect(credits.reserve(job())).rejects.toThrow(/LOAR has reached/);
    } finally {
      delete process.env.CREDITS_DAILY_PLATFORM_CAP;
    }
    expect(await balance()).toBe(100);
  });

  it('a failed job returns paid credits and frees the daily limits', async () => {
    const r = await credits.reserve(job());
    const during = (await day().get()).data()?.credits as number;
    await credits.cancel(r.reservationId, 'provider error');
    expect((await user().get()).data()).toMatchObject({
      balance: 100,
      paidBalance: 100,
      spendDayCredits: 0,
    });
    expect((await day().get()).data()?.credits).toBeLessThanOrEqual(during - 30);
  });
});
