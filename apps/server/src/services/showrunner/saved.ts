import { createHash } from 'crypto';
import { db } from '../../lib/firebase';

/**
 * The line numbers `work` picks for one batch, worked out once. A long canon
 * takes dozens of paid calls side by side. Each keeps its own answer, so when
 * one fails the next try repeats only that one.
 */
export async function savedPicks(
  collection: 'characterKnowledge' | 'characterSecrets',
  /** Everything the answer depends on. */
  input: unknown[],
  work: () => Promise<number[]>
): Promise<number[]> {
  const key = createHash('sha256')
    .update(JSON.stringify(['batch', ...input]))
    .digest('hex');
  const ref = db.collection(collection).doc(key);
  const picks = (await ref.get()).data()?.picks as number[] | undefined;
  if (picks) return picks;
  const fresh = await work();
  try {
    await ref.set({ picks: fresh, createdAt: new Date().toISOString() });
  } catch (err) {
    // Already paid for, so use it even if it can't be kept.
    console.warn('[showrunner] sorted lines not saved:', (err as Error).message);
  }
  return fresh;
}

/**
 * `Promise.all`, but a failure waits for the rest. Otherwise a quick second try
 * would pay again for calls that are still running.
 */
export async function allFinished<T>(work: Array<Promise<T>>): Promise<T[]> {
  await Promise.allSettled(work);
  return Promise.all(work);
}
