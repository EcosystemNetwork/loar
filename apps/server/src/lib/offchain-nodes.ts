/**
 * Lookups for Firestore `offChainNodes`.
 *
 * A query that filters on `universeId` and orders or filters on `nodeId`
 * needs a composite index. Production was missing that index, so episode
 * creation returned FAILED_PRECONDITION. These helpers use the automatic
 * single-field index on `universeId` and finish the nodeId match in memory.
 * Pipeline-created nodes are also addressable by a deterministic doc id, so
 * the common read is a point get.
 */
import { db } from './firebase';

export function offChainNodeDocId(universeId: string, nodeId: number): string {
  return `${universeId}__${nodeId}`;
}

/**
 * Reserve `count` ids after the higher of the stored counter and the highest
 * node already written. One scan plus one counter write covers a whole episode.
 */
export function reserveNodeIdRange(
  counter: number,
  highestExisting: number,
  count: number
): { first: number; latest: number } {
  const first = Math.max(counter, highestExisting) + 1;
  return { first, latest: first + count - 1 };
}

export function isMissingIndexError(err: unknown): boolean {
  const code = (err as { code?: number | string } | null)?.code;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return (
    code === 9 ||
    code === 'failed-precondition' ||
    /FAILED_PRECONDITION/i.test(message) ||
    /requires an index/i.test(message)
  );
}

function nodesCol() {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('offChainNodes');
}

/** Highest nodeId in a universe. 0 when the universe has no nodes. */
export async function highestOffChainNodeId(universeId: string): Promise<number> {
  const snap = await nodesCol().where('universeId', '==', universeId).get();
  let highest = 0;
  for (const doc of snap.docs) {
    const nodeId = doc.data()?.nodeId;
    if (typeof nodeId === 'number' && nodeId > highest) highest = nodeId;
  }
  return highest;
}

type NodeSnap = FirebaseFirestore.QueryDocumentSnapshot | FirebaseFirestore.DocumentSnapshot;

/** Find one node. Null when it does not exist. Never requires a composite index. */
export async function findOffChainNode(
  universeId: string,
  nodeId: number
): Promise<NodeSnap | null> {
  const direct = await nodesCol().doc(offChainNodeDocId(universeId, nodeId)).get();
  if (direct.exists) return direct;

  try {
    const snap = await nodesCol()
      .where('universeId', '==', universeId)
      .where('nodeId', '==', nodeId)
      .limit(1)
      .get();
    if (!snap.empty) return snap.docs[0];
    return null;
  } catch (err) {
    if (!isMissingIndexError(err)) throw err;
    const snap = await nodesCol().where('universeId', '==', universeId).get();
    return snap.docs.find((doc) => doc.data()?.nodeId === nodeId) ?? null;
  }
}
