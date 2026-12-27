import { formatListingPrice } from '@/lib/listings';

/** The price of a marketplace listing: free, or a number of credits. */
export function ListingPrice({
  amount,
  currency,
  className,
}: {
  amount: string | number | null | undefined;
  currency: string | null | undefined;
  className?: string;
}) {
  return <span className={className}>{formatListingPrice(amount, currency)}</span>;
}
