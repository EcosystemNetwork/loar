/**
 * Canon for lines spoken in games. Reading it takes one database read per wiki
 * entry and episode, so a busy character would otherwise read the whole
 * universe again for every line. Only the text is kept: who may use it is
 * checked on every call. An edit reaches games within `TTL_MS`.
 */
import { loadCanon, type Canon } from './canon';

const TTL_MS = 30_000;
/** A canon holds at most 160,000 characters. */
const MAX_KEPT = 200;

const kept = new Map<string, { canon: Promise<Canon>; until: number }>();

export function canonForGames(universeId: string): Promise<Canon> {
  const hit = kept.get(universeId);
  if (hit && hit.until > Date.now()) return hit.canon;

  // The promise is kept, so players arriving together share one read.
  const entry = { canon: loadCanon(universeId), until: Date.now() + TTL_MS };
  kept.delete(universeId);
  kept.set(universeId, entry);
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  entry.canon.catch(() => {
    if (kept.get(universeId) === entry) kept.delete(universeId);
  });
  return entry.canon;
}

export const forgetCanonForGames = () => kept.clear();
