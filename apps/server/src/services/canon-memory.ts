/**
 * Canon memory: ranks a universe's canon by how relevant it is to a prompt.
 *
 * Vectors are kept in `canonEmbeddings` (server-only) and refreshed on demand:
 * new or edited canon is embedded the first time it's needed, so nothing has to
 * be back-filled and an edit can never be ranked by its old text.
 */
import { createHash } from 'crypto';
import { db } from '../lib/firebase';
import { MONGO_EMBED_ID, mongoEmbed } from './mongodb-embeddings';

export interface CanonItem {
  /** Stable, unique document id for this piece of canon. */
  id: string;
  text: string;
}

const EMBED_BATCH = 128;
/** Firestore's per-batch write limit is 500. */
const WRITE_BATCH = 400;

const hashText = (text: string) =>
  createHash('sha256').update(`${MONGO_EMBED_ID}\n${text}`).digest('hex');

// Raw float32 bytes: half the size of a Firestore number array, and one index
// entry instead of one per dimension.
const encode = (v: number[]) => Buffer.from(Float32Array.from(v).buffer);
function decode(bytes: Uint8Array): Float32Array {
  const copy = Uint8Array.from(bytes);
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

/** Voyage vectors are unit length, so the dot product is the cosine similarity. */
function similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Similarity of each item to `query`, keyed by item id. Throws when the
 * embedding API or Firestore fails; callers fall back to unranked context.
 *
 * Callers must check that the viewer may read the universe first.
 */
export async function scoreCanon(
  universeId: string,
  items: CanonItem[],
  query: string
): Promise<Map<string, number>> {
  if (items.length === 0) return new Map();
  const col = db.collection('canonEmbeddings');
  const vectors = new Map<string, ArrayLike<number>>();

  const snaps = await db.getAll(...items.map((item) => col.doc(item.id)));
  const stale: Array<CanonItem & { hash: string }> = [];
  items.forEach((item, i) => {
    const hash = hashText(item.text);
    const saved = snaps[i].data();
    if (saved?.hash === hash && saved.vector) vectors.set(item.id, decode(saved.vector));
    else stale.push({ ...item, hash });
  });

  const [[queryVector], ...embedded] = await Promise.all([
    mongoEmbed([query], 'query'),
    ...chunk(stale, EMBED_BATCH).map((part) =>
      mongoEmbed(
        part.map((item) => item.text),
        'document'
      )
    ),
  ]);
  const fresh = embedded.flat();
  stale.forEach((item, i) => vectors.set(item.id, fresh[i]));

  try {
    for (const part of chunk(
      stale.map((item, i) => ({ item, vector: fresh[i] })),
      WRITE_BATCH
    )) {
      const batch = db.batch();
      for (const { item, vector } of part) {
        batch.set(col.doc(item.id), {
          universeId,
          hash: item.hash,
          vector: encode(vector),
          updatedAt: new Date(),
        });
      }
      await batch.commit();
    }
  } catch (err) {
    // The scores are still good; the vectors just get rebuilt next time.
    console.warn('[canon-memory] saving vectors failed:', err);
  }

  return new Map(items.map((item) => [item.id, similarity(queryVector, vectors.get(item.id)!)]));
}
