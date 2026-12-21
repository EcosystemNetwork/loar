/** Clips cost fractions of a cent, so show up to four decimals. */
export const usd = (micros: number) =>
  (micros / 1e6).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 4,
  });
