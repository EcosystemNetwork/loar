/**
 * Offer prices on the Universe API owner page: opening the edit form and saving
 * without touching the price must keep the exact wei amount.
 */
import { describe, expect, it } from 'vitest';
import { ethToWei, weiToEthInput } from '@/components/universe-api/shared';

describe('offer price round trip', () => {
  it.each(['0', '1', '100000000000', '50000000000000000', '1234567890123456789'])(
    'keeps %s wei unchanged',
    (wei) => {
      expect(ethToWei(weiToEthInput(wei))).toBe(wei);
    }
  );

  it('rejects text that is not an ETH amount', () => {
    expect(ethToWei('abc')).toBeNull();
    expect(ethToWei('-1')).toBeNull();
    expect(ethToWei('')).toBeNull();
  });
});
