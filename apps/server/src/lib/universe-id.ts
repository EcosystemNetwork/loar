/**
 * Universe id / address canonicalisation.
 *
 * EVM universes are keyed by a lowercased `0x…` address (addresses are
 * case-insensitive). Solana universes are keyed by a case-sensitive base58
 * PDA, and Solana wallet addresses are likewise case-sensitive — lowercasing
 * either yields a value that matches no Firestore document and never equals
 * its stored form. Keep this dependency-free so it is safe to import anywhere.
 */

/** True for a canonical EVM address (`0x` + 40 hex). */
export function isEvmAddress(s: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(s);
}

/** Off-chain LOAR universes are stored as `fun_{uuid}` in lowercase. */
export function isFunUniverseId(s: string): boolean {
  return /^fun_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.trim());
}

/**
 * Canonicalise a universe id / address for a Firestore lookup or an identity
 * compare: lowercase EVM addresses and `fun_` ids, leave Solana base58
 * verbatim.
 */
export function normalizeUniverseId(id: string): string {
  const trimmed = id.trim();
  if (isEvmAddress(trimmed) || isFunUniverseId(trimmed)) return trimmed.toLowerCase();
  return trimmed;
}

/**
 * Membership test against an excluded-universe set (whose members are raw doc
 * ids: lowercased EVM, verbatim Solana base58). Lowercasing a Solana PDA before
 * `.has()` never matches, so hidden/private Solana universes leaked.
 */
export function isUniverseExcluded(excluded: Set<string>, id: string): boolean {
  const canonical = normalizeUniverseId(id);
  if (excluded.has(canonical) || excluded.has(id)) return true;
  if (isFunUniverseId(canonical) || isFunUniverseId(id.trim())) {
    const lower = canonical.toLowerCase();
    for (const member of excluded) {
      if (member.toLowerCase() === lower) return true;
    }
  }
  return false;
}
