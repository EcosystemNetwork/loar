/** Shared rules for marketplace listings. */

/**
 * Display names. `EPISODE_NFT` and `CHARACTER_NFT` are the stored values of
 * older listings and stay as they are in the database; nobody should see them.
 */
const PRODUCT_TYPE_LABELS: Record<string, string> = {
  EPISODE_NFT: 'Episode',
  CHARACTER_NFT: 'Character',
  ARTIFACT: 'Artifact',
  SUBSCRIPTION_TIER: 'Subscription',
  CANON_LICENSE: 'Canon license',
  MERCH: 'Merch',
  SPONSORED_SLOT: 'Sponsored slot',
  IP_LICENSE: 'IP license',
};

export function productTypeLabel(type: string | null | undefined): string {
  if (!type) return '';
  return PRODUCT_TYPE_LABELS[type] ?? type.replace(/_/g, ' ').toLowerCase();
}

export interface ListingCost {
  kind: 'free' | 'credits' | 'unavailable';
  credits: number;
}

/**
 * What a buyer pays. Listings are free or priced in credits; one still priced
 * in a currency we no longer take can't be bought until its seller reprices it.
 */
export function listingCost(
  price: string | number | null | undefined,
  currency: string | null | undefined
): ListingCost {
  const amount = Number(price ?? 0);
  if (!Number.isFinite(amount)) return { kind: 'unavailable', credits: 0 };
  if (amount === 0) return { kind: 'free', credits: 0 };
  if (currency === 'CREDITS') return { kind: 'credits', credits: amount };
  return { kind: 'unavailable', credits: 0 };
}

export function formatListingPrice(
  price: string | number | null | undefined,
  currency: string | null | undefined
): string {
  const cost = listingCost(price, currency);
  if (cost.kind === 'free') return 'Free';
  if (cost.kind === 'unavailable') return 'Not for sale';
  return `${cost.credits.toLocaleString()} ${cost.credits === 1 ? 'credit' : 'credits'}`;
}

/** What was actually paid. Old orders keep the currency they were made in. */
export function formatOrderPrice(
  price: string | number | null | undefined,
  currency: string | null | undefined
): string {
  const cost = listingCost(price, currency);
  return cost.kind === 'unavailable'
    ? `${price} ${currency ?? ''}`.trim()
    : formatListingPrice(price, currency);
}
