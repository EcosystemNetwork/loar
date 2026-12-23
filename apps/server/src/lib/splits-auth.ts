/**
 * Authorization for content split writes. `prepareSplits` used to persist
 * `contentSplits/{contentId}` after only a moderation check, and
 * `confirmSplits` skipped the admin gate when `universeId` was an empty string.
 */

export function requireNonEmptyUniverseId(universeId: unknown): string {
  if (typeof universeId !== 'string' || universeId.trim() === '') {
    throw new Error('universeId is required');
  }
  return universeId.trim();
}

export function callerOwnsContent(
  content: { creatorUid?: unknown; userId?: unknown; uid?: unknown; creatorAddress?: unknown },
  caller: { uid: string; address?: string | null }
): boolean {
  const ownerUid = content.creatorUid ?? content.userId ?? content.uid ?? null;
  if (typeof ownerUid === 'string' && ownerUid === caller.uid) return true;
  const ownerAddr = typeof content.creatorAddress === 'string' ? content.creatorAddress : null;
  if (ownerAddr && caller.address && ownerAddr.toLowerCase() === caller.address.toLowerCase()) {
    return true;
  }
  return false;
}

export function assertSplitsAuthorized(params: { isOwner: boolean; isAdmin: boolean }): void {
  if (!params.isOwner && !params.isAdmin) {
    const err = new Error('Only the content owner or universe admin can configure splits');
    (err as Error & { code: string }).code = 'FORBIDDEN';
    throw err;
  }
}
