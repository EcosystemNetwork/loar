import { describe, expect, it } from 'vitest';
import { isMissingIndexError, offChainNodeDocId, reserveNodeIdRange } from './offchain-nodes';

describe('off-chain node helpers', () => {
  it('builds a deterministic doc id so reads do not need a composite index', () => {
    expect(offChainNodeDocId('studio_abc', 3)).toBe('studio_abc__3');
  });

  it('reserves a contiguous block after the higher of the counter and existing nodes', () => {
    expect(reserveNodeIdRange(0, 0, 3)).toEqual({ first: 1, latest: 3 });
    expect(reserveNodeIdRange(4, 10, 2)).toEqual({ first: 11, latest: 12 });
    expect(reserveNodeIdRange(20, 5, 1)).toEqual({ first: 21, latest: 21 });
  });

  it('recognizes a missing Firestore composite index', () => {
    expect(
      isMissingIndexError(Object.assign(new Error('9 FAILED_PRECONDITION'), { code: 9 }))
    ).toBe(true);
    expect(isMissingIndexError(new Error('The query requires an index'))).toBe(true);
    expect(isMissingIndexError(new Error('permission denied'))).toBe(false);
  });
});
