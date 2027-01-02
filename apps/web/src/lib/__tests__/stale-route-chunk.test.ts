import { describe, expect, it } from 'vitest';
import { isStaleRouteChunkError } from '../stale-route-chunk';

describe('stale route chunk errors', () => {
  it('recognises the TanStack lazy component load failure', () => {
    expect(
      isStaleRouteChunkError(
        new TypeError("Cannot read properties of undefined (reading 'component')")
      )
    ).toBe(true);
    expect(isStaleRouteChunkError(new Error('network down'))).toBe(false);
  });
});
