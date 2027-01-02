/**
 * Pay-per-use credits for work far cheaper than one credit, like a line of NPC
 * dialogue.
 *
 *   const line = await metered(uid, 'npc', () => talkTo(...));
 *
 * Every provider call inside reports what it cost (`meterCost`), and the
 * account pays that plus LOAR's 35%, in fractions of a credit. A balance takes
 * about one write a second, so credits aren't taken line by line: each server
 * takes a few at a time, uses them up from memory, and puts what is left in
 * `creditTabs/{uid}` for the next line, wherever that runs.
 *
 * Taking them goes through `planPlatformSpend`, so account holds and the daily
 * limits apply. Work that fails is free. Nothing is charged while credits are switched off.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { TRPCError } from '@trpc/server';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '../../lib/firebase';
import { assertGenerationAllowed } from '../../lib/generation-guards';
import { creditsEnabled } from './config';
import { assertNotHeld, DailyCreditLimitError } from './funds';
import { CREDIT_USD, PLATFORM_MARKUP } from './pricing';
import { planPlatformSpend } from './spend';
import { InsufficientCreditsError } from './types';

/** Taken from the balance at a time, at least. */
const TOP_UP = 5;
/** Set aside for each piece of work until its real price is known. */
const HOLD = 0.5;
/** Unused credits go back after this long. */
const IDLE_MS = 60_000;

interface Tab {
  uid: string;
  kind: string;
  /** Credits taken but not used yet. */
  left: number;
  running: number;
  waiting: number;
  topUp: Promise<number> | null;
  idle: ReturnType<typeof setTimeout> | null;
}

const tabs = new Map<string, Tab>();
const current = new AsyncLocalStorage<{ uid: string; usd: number }>();

/** The account whose meter is running here, if any. */
export const meteredUser = (): string | undefined => current.getStore()?.uid;

/** Adds what a call on LOAR's own key cost to the meter that is running, if any. */
export function meterCost(usd: number): void {
  const meter = current.getStore();
  if (meter && usd > 0) meter.usd += usd;
}

/** No credits left, or none that may be spent before tomorrow. */
export const isOutOfCredits = (err: unknown): boolean =>
  [err, (err as { cause?: unknown } | null)?.cause].some(
    (e) => e instanceof InsufficientCreditsError || e instanceof DailyCreditLimitError
  );

export const creditsForUsage = (usd: number) => (usd * PLATFORM_MARKUP) / CREDIT_USD;

/**
 * Moves whole credits from the balance to this server. Returns how many it got;
 * throws when the account has none it may spend now.
 */
async function takeCredits(tab: Tab): Promise<number> {
  const need = (tab.running + tab.waiting) * HOLD - tab.left;
  // The kill switch, and the account's own monthly limit.
  await assertGenerationAllowed(tab.uid, Math.ceil(Math.max(TOP_UP, need)));
  const balanceRef = db.collection('userCredits').doc(tab.uid);
  const tabRef = db.collection('creditTabs').doc(tab.uid);
  try {
    return await db.runTransaction(async (tx) => {
      const [account, saved] = await tx.getAll(balanceRef, tabRef);
      assertNotHeld(account.data());
      // Below zero when the last line cost more than was left.
      const before = (saved.data()?.left as number) ?? 0;
      const spend =
        before >= need
          ? null
          : await planPlatformSpend(tx, tab.uid, Math.ceil(Math.max(TOP_UP, need - before)), {
              orLess: true,
            }).catch((err) => {
              // Use up what was put back before saying no.
              if (before > 0 && isOutOfCredits(err)) return null;
              throw err;
            });
      if (before !== 0) tx.set(tabRef, { left: 0, updatedAt: new Date() }, { merge: true });
      if (!spend) return before;
      spend.commit();
      tx.set(db.collection('creditTransactions').doc(), {
        uid: tab.uid,
        type: 'spend',
        generationType: tab.kind,
        credits: -spend.credits,
        source: 'meter',
        createdAt: new Date(),
      });
      return before + spend.credits;
    });
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Out of credits. Add credits at /credits to keep going.',
        cause: err,
      });
    }
    if (err instanceof DailyCreditLimitError) {
      if (err.scope !== 'user') {
        console.error(`[credits] ${err.scope} daily limit of ${err.limit} credits reached`);
      }
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: err.message, cause: err });
    }
    throw err;
  }
}

/** Lets one piece of work start, once it is covered. */
async function enter(tab: Tab): Promise<void> {
  if (tab.idle) clearTimeout(tab.idle);
  tab.idle = null;
  tab.waiting++;
  try {
    while (tab.left < (tab.running + 1) * HOLD) {
      // Everyone waiting shares one top-up, sized for all of them.
      tab.topUp ??= takeCredits(tab)
        .then((got) => {
          tab.left += got;
          return got;
        })
        .finally(() => (tab.topUp = null));
      await tab.topUp;
    }
    tab.running++;
  } finally {
    tab.waiting--;
    restIfQuiet(tab);
  }
}

/** Puts unused credits back where every server can use them. */
async function putBack(tab: Tab): Promise<void> {
  const { left } = tab;
  if (left === 0) return;
  tab.left = 0;
  try {
    await db
      .collection('creditTabs')
      .doc(tab.uid)
      .set({ left: FieldValue.increment(left), updatedAt: new Date() }, { merge: true });
  } catch (err) {
    tab.left += left;
    console.error(`[credits] ${left} unused credits of ${tab.uid} not put back:`, err);
  }
}

function restIfQuiet(tab: Tab): void {
  if (tab.running > 0 || tab.waiting > 0) return;
  if (tab.idle) clearTimeout(tab.idle);
  tab.idle = setTimeout(() => {
    tab.idle = null;
    void putBack(tab).then(() => {
      if (tab.left === 0 && !tab.running && !tab.waiting && !tab.idle) tabs.delete(tab.uid);
    });
  }, IDLE_MS);
  tab.idle.unref();
}

/** Runs `fn` and charges the account for what it used. */
export async function metered<T>(uid: string, kind: string, fn: () => Promise<T>): Promise<T> {
  if (!creditsEnabled()) return fn();
  let tab = tabs.get(uid);
  if (!tab) {
    tab = { uid, kind, left: 0, running: 0, waiting: 0, topUp: null, idle: null };
    tabs.set(uid, tab);
  }
  await enter(tab);
  const meter = { uid, usd: 0 };
  let credits = 0; // work that fails is free
  try {
    const result = await current.run(meter, fn);
    credits = creditsForUsage(meter.usd);
    return result;
  } finally {
    tab.running--;
    tab.left -= credits;
    restIfQuiet(tab);
  }
}

/** Before the server stops: nobody loses credits to a restart. */
export async function returnMeteredCredits(): Promise<void> {
  await Promise.all([...tabs.values()].map(putBack));
}
