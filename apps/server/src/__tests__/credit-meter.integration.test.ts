/**
 * Paying for NPC lines in fractions of a credit, against a REAL Firestore
 * emulator. Skips itself without it:
 * `firebase emulators:start --only firestore --project loar-db`.
 */
import './_real-firebase';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'net';

vi.mock('../services/provider-keys/dispatcher', async (original) => ({
  ...(await original<object>()),
  hasUsableByokKey: async (uid: string) => uid.startsWith('own-key'),
}));
vi.mock('../services/provider-keys', async (original) => ({
  ...(await original<object>()),
  serverPoolAvailable: () => true,
}));

import { db } from '../lib/firebase';
import {
  getPaidScope,
  isOutOfCredits,
  metered,
  meterCost,
  returnMeteredCredits,
  withReservation,
} from '../services/credits';

const emulatorUp = await new Promise<boolean>((resolve) => {
  const s = net.connect(8080, '127.0.0.1');
  s.once('connect', () => (s.destroy(), resolve(true)));
  s.once('error', () => resolve(false));
});

/** $0.002 plus 35% is 0.27 credits. */
const LINE_USD = 0.002;
const LINE = 0.27;
let uid = '';
const line = (usd = LINE_USD) =>
  metered(uid, 'npc', async () => {
    await new Promise((r) => setTimeout(r, 5));
    meterCost(usd);
    return 'Stew.';
  });
const give = (balance: number) => db!.collection('userCredits').doc(uid).set({ balance });
const balance = async () => (await db!.collection('userCredits').doc(uid).get()).data()!.balance;
/** Everything the account still owns, once this server has put back what it holds. */
async function worth() {
  await returnMeteredCredits();
  const tab = (await db!.collection('creditTabs').doc(uid).get()).data();
  return (await balance()) + (tab?.left ?? 0);
}
const rows = async () =>
  (await db!.collection('creditTransactions').where('uid', '==', uid).get()).docs.map((d) =>
    d.data()
  );

describe.skipIf(!emulatorUp)('credit meter', { timeout: 30_000 }, () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('CREDITS_ENABLED', 'true');
    // Shared by every account in the emulator, so other tests would use it up.
    vi.stubEnv('CREDITS_DAILY_FREE_CAP', '1000000000');
    vi.stubEnv('CREDITS_DAILY_PLATFORM_CAP', '1000000000');
    uid = `meter-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  });

  it('charges nothing while credits are off', async () => {
    vi.stubEnv('CREDITS_ENABLED', 'false');
    await give(0);
    expect(await line()).toBe('Stew.');
    expect(await worth()).toBe(0);
  });

  it('charges a fraction of a credit for a line', async () => {
    await give(100);
    for (let i = 0; i < 3; i++) await line();
    expect(await balance()).toBe(95); // five taken at once
    expect(await worth()).toBeCloseTo(100 - 3 * LINE, 6);
    // What was put back is used before more is taken.
    await line();
    expect(await balance()).toBe(95);
    expect(await worth()).toBeCloseTo(100 - 4 * LINE, 6);
    expect(await rows()).toMatchObject([{ type: 'spend', generationType: 'npc', credits: -5 }]);
  });

  it('charges a crowd exactly, in few writes', async () => {
    await give(1_000);
    await Promise.all(Array.from({ length: 200 }, () => line()));
    expect(await worth()).toBeCloseTo(1_000 - 200 * LINE, 6);
    expect((await rows()).length).toBeLessThan(5);
  });

  it('stops when the credits are gone', async () => {
    await give(2);
    const all = await Promise.allSettled(Array.from({ length: 30 }, () => line()));
    expect(all.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(all.filter((r) => r.status === 'fulfilled').length).toBeLessThan(8);
    let more = 0;
    while (more < 20 && (await line().catch(() => null))) more++;
    await expect(line()).rejects.toThrow(/Out of credits/);
    const left = await worth();
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left).toBeLessThan(0.5);
    await give(10);
    expect(await line()).toBe('Stew.');
  });

  it('collects what one costly line went over', async () => {
    await give(1);
    await line(0.05); // 6.75 credits
    await expect(line()).rejects.toThrow(/Out of credits/);
    expect(await worth()).toBeCloseTo(1 - 6.75, 6);
    await give(20);
    await line();
    expect(await worth()).toBeCloseTo(20 - 5.75 - LINE, 6);
  });

  it('gives failed work for free', async () => {
    await give(10);
    const failed = metered(uid, 'npc', async () => {
      meterCost(1);
      throw new Error('overloaded');
    });
    await expect(failed).rejects.toThrow('overloaded');
    expect(await worth()).toBe(10);
  });

  it('meters a voice on our key by what it cost, and leaves own keys alone', async () => {
    const speak = () =>
      metered(uid, 'npc', () =>
        withReservation(
          {
            userId: uid,
            modelId: 'v',
            provider: 'cartesia',
            estimatedCredits: 5,
            creditsPayable: true,
          },
          async () => {
            const paid = Boolean(getPaidScope());
            if (paid) meterCost(0.004);
            return { result: paid };
          }
        )
      );
    await give(10);
    expect(await speak()).toBe(true);
    expect(await worth()).toBeCloseTo(10 - 0.54, 6);
    uid = `own-key-${uid}`;
    await give(10);
    expect(await speak()).toBe(false);
    expect(await worth()).toBe(10);
  });

  const account = async () => (await db!.collection('userCredits').doc(uid).get()).data()!;

  it('uses free credits before bought ones', async () => {
    await db!.collection('userCredits').doc(uid).set({ balance: 10, paidBalance: 7 });
    await line();
    expect(await account()).toMatchObject({ balance: 5, paidBalance: 5, spendDayCredits: 5 });
  });

  it("leaves bought credits usable when today's free ones are gone", async () => {
    vi.stubEnv('CREDITS_DAILY_FREE_CAP', '0');
    await db!.collection('userCredits').doc(uid).set({ balance: 10, paidBalance: 7 });
    await line();
    expect(await account()).toMatchObject({ balance: 5, paidBalance: 2 });
    uid = `${uid}-free`;
    await give(10);
    await expect(line()).rejects.toThrow(/free credits are all used up/);
    expect(await worth()).toBe(10);
  });

  it("stops at the account's daily limit, after using up what it allows", async () => {
    vi.stubEnv('CREDITS_DAILY_NEW_BUYER_CAP', '7');
    await give(100);
    let lines = 0;
    let stopped: unknown;
    while (lines < 60 && !stopped)
      await line().then(
        () => lines++,
        (err) => (stopped = err)
      );
    expect(String(stopped)).toMatch(/Daily limit reached/);
    expect(isOutOfCredits(stopped)).toBe(true);
    expect(await balance()).toBe(93);
    expect(await worth()).toBeCloseTo(100 - lines * LINE, 6);
    expect(lines).toBeGreaterThanOrEqual(24); // 7 credits, less the last half
  });

  it('gives an account on hold nothing, not even what was put back', async () => {
    await give(100);
    await line();
    await returnMeteredCredits();
    await db!.collection('userCredits').doc(uid).update({ creditHold: true });
    const held = await line().catch((err) => err);
    expect(String(held)).toMatch(/on hold/);
    expect(isOutOfCredits(held)).toBe(false);
  });
});
