/**
 * Firestore stores `universeId` exactly as it was written. On-chain universes
 * keep a lowercased doc id and a checksummed `address`, and episode writers
 * have used both. `episodes.list` is an equality filter, so a checksummed
 * query misses lowercased docs (and the reverse). Home feed lowercases after
 * a collection scan, which is why the same episodes show on `/` and not on
 * Watch.
 */
import { checksumAccountId } from './account-id';
import { isEvmAddress } from './universe-id';

export function universeIdQueryKeys(id: string): string[] {
  const trimmed = id.trim();
  const keys = new Set<string>();
  if (!trimmed) return [];
  keys.add(trimmed);
  if (isEvmAddress(trimmed)) {
    keys.add(trimmed.toLowerCase());
    try {
      keys.add(checksumAccountId(trimmed));
    } catch {
      /* not a checksummable address */
    }
  }
  return [...keys];
}
