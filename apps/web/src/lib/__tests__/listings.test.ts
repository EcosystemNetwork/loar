import { describe, expect, it } from 'vitest';
import { formatListingPrice, listingCost, productTypeLabel } from '../listings';

describe('listing prices', () => {
  it('shows free and credit prices', () => {
    expect(formatListingPrice('0', 'ETH')).toBe('Free');
    expect(formatListingPrice(null, null)).toBe('Free');
    expect(formatListingPrice('1', 'CREDITS')).toBe('1 credit');
    expect(formatListingPrice('1500', 'CREDITS')).toBe('1,500 credits');
  });

  it('never offers a listing priced in a retired currency', () => {
    for (const currency of ['ETH', 'LOAR', 'USDC', 'USD', undefined]) {
      expect(listingCost('0.5', currency).kind).toBe('unavailable');
    }
    expect(listingCost('abc', 'CREDITS').kind).toBe('unavailable');
  });
});

describe('productTypeLabel', () => {
  it('hides the stored names', () => {
    expect(productTypeLabel('EPISODE_NFT')).toBe('Episode');
    expect(productTypeLabel('CHARACTER_NFT')).toBe('Character');
    expect(productTypeLabel('SOMETHING_NEW')).toBe('something new');
    expect(productTypeLabel(undefined)).toBe('');
  });
});
