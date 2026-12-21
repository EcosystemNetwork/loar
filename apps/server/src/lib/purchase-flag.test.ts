import { describe, expect, it } from 'vitest';
import { resolvePurchaseEnabled } from './purchase-flag';

describe('resolvePurchaseEnabled', () => {
  it('turns checkout on when Stripe is configured even if the stored flag is the BYOK default', () => {
    expect(resolvePurchaseEnabled({ stored: false, stripeConfigured: true })).toBe(true);
  });

  it('honors an explicit env kill switch over a configured Stripe account', () => {
    expect(
      resolvePurchaseEnabled({ stored: true, stripeConfigured: true, envOverride: 'false' })
    ).toBe(false);
  });

  it('stays off when nothing has enabled purchasing', () => {
    expect(resolvePurchaseEnabled({ stored: false, stripeConfigured: false })).toBe(false);
  });
});
