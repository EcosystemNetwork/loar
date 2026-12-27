/** How much games use a universe's characters, by month, for its team. */
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';

const month = () => new Date().toISOString().slice(0, 7);
const ref = (universeId: string) =>
  db.collection('npcUsage').doc(`${normalizeUniverseId(universeId)}_${month()}`);

/** Never fails the call it counts. */
export async function countNpcCall(universeId: string, characterIds: string[], uid: string) {
  try {
    await ref(universeId).set(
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
  const data = (await ref(universeId).get()).data() ?? {};
  return {
    month: month(),
    /** Answered calls by character id. */
    calls: (data.calls ?? {}) as Record<string, number>,
    /** Only how many: who they are is on the access page. */
    developers: Object.keys(data.developers ?? {}).length,
  };
}
