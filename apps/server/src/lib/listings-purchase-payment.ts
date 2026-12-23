/**
 * Payment gates for `listings.purchase`.
 *
 * ETH already required a verified tx hash. CREDITS must debit the buyer
 * atomically, and paid USD listings must not complete without a verified
 * checkout — otherwise the order is marked COMPLETED for free.
 */

export function isPaidListingPrice(price: unknown): boolean {
  const listedPrice = Number.parseFloat(String(price ?? '0'));
  return Number.isFinite(listedPrice) && listedPrice > 0;
}

export function assertUsdPurchaseVerifiable(currency: unknown, price: unknown): void {
  if (currency === 'USD' && isPaidListingPrice(price)) {
    throw new Error(
      'USD purchases require a verified checkout session and cannot be completed directly.'
    );
  }
}

export function parseCreditsListingCost(price: unknown, quantity: number): number {
  const unitPrice = String(price ?? '');
  if (!/^\d+$/.test(unitPrice)) {
    throw new Error('CREDITS listing price must be a whole number of credits');
  }
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new Error('Quantity must be a positive integer');
  }
  return Number(unitPrice) * quantity;
}

export function assertSufficientCredits(balance: number, cost: number): void {
  if (balance < cost) {
    throw new Error(`Insufficient credits. You have ${balance} but need ${cost}.`);
  }
}
