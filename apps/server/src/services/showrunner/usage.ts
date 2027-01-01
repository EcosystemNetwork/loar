/** How much games use a universe's characters, by month, for its team. */
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';

/**
 * One document takes about one write a second, and a popular character gets far
 * more lines than that, so each count goes to one of these at random.
 */
const SHARDS = 20;

const month = () => new Date().toISOString().slice(0, 7);
const ref = (universeId: string, shard?: number) =>
  db
    .collection('npcUsage')
    .doc(`${normalizeUniverseId(universeId)}_${month()}${shard === undefined ? '' : `_${shard}`}`);

/** Never fails the call it counts. */
export async function countNpcCall(universeId: string, characterIds: string[], uid: string) {
  try {
    await ref(universeId, Math.floor(Math.random() * SHARDS)).set(
      {
        calls: Object.fromEntries(characterIds.map((id) => [id, FieldValue.increment(1)])),
        developers: { [uid]: true },
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[showrunner] NPC use not counted:', (err as Error).message);
  }
}

export async function npcUsageOf(universeId: string) {
  // The one without a number holds what was counted before there were shards.
  const docs = await db.getAll(
    ref(universeId),
    ...Array.from({ length: SHARDS }, (_, i) => ref(universeId, i))
  );
  const calls: Record<string, number> = {};
  const developers = new Set<string>();
  for (const doc of docs) {
    const data = doc.data() ?? {};
    for (const [id, n] of Object.entries((data.calls ?? {}) as Record<string, number>)) {
      calls[id] = (calls[id] ?? 0) + n;
    }
    Object.keys(data.developers ?? {}).forEach((d) => developers.add(d));
  }
  return {
    month: month(),
    /** Answered calls by character id. */
    calls,
    /** Only how many: who they are is on the access page. */
    developers: developers.size,
  };
}
