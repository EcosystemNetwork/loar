import { describe, expect, it } from 'vitest';
import { assertSufficientCredits, parseCreditsListingCost } from './listings-purchase-payment';

describe('listings purchase payment gates', () => {
  it('computes an integer CREDITS cost', () => {
    expect(parseCreditsListingCost('25', 2)).toBe(50);
  });

  it('rejects a non-integer CREDITS price', () => {
    expect(() => parseCreditsListingCost('10.5', 1)).toThrow(/whole number/);
  });

  it('fails closed when the buyer cannot cover the CREDITS cost', () => {
    expect(() => assertSufficientCredits(10, 25)).toThrow(/Insufficient credits/);
  });
});
