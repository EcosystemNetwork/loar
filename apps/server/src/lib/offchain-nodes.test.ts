import { describe, expect, it } from 'vitest';
import { isMissingIndexError, offChainNodeDocId } from './offchain-nodes';

describe('off-chain node helpers', () => {
  it('builds a deterministic doc id so reads do not need a composite index', () => {
    expect(offChainNodeDocId('studio_abc', 3)).toBe('studio_abc__3');
  });

  it('recognizes a missing Firestore composite index', () => {
    expect(
      isMissingIndexError(Object.assign(new Error('9 FAILED_PRECONDITION'), { code: 9 }))
    ).toBe(true);
    expect(isMissingIndexError(new Error('The query requires an index'))).toBe(true);
    expect(isMissingIndexError(new Error('permission denied'))).toBe(false);
  });
});
