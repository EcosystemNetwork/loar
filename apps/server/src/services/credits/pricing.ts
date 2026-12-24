/**
 * Credit pricing: LOAR takes 35%.
 *
 * One credit sells for exactly `CREDIT_USD` ($0.01) in every package. A job
 * that runs on LOAR's provider key costs its provider price plus 35%:
 *
 *   credits = ceil(providerCostUsd × 1.35 / $0.01)
 *
 * So for every $1.00 of provider spend the user pays $1.35 and LOAR keeps
 * $0.35. The margin lives only in model prices, never again in package
 * prices, and packages carry no bonus credits (a bonus is a discount that
 * would eat the 35%).
 *
 * Every registry's FIAT/LOAR margin and the platformConfig defaults derive
 * from here. Pure module: no imports, safe to use anywhere.
 */

/** LOAR's take on provider cost (0.35 = 35%). */
export const PLATFORM_TAKE = 0.35;

/** Provider cost multiplier users pay (1.35). */
export const PLATFORM_MARKUP = 1 + PLATFORM_TAKE;

/** Sale price of one credit in USD, in every package. Also 1 $LOAR = $0.01. */
export const CREDIT_USD = 0.01;

/** Strips float noise (0.02 × 1.2 / 0.01 = 2.4000000000000004) before ceil. */
function clean(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** What the user pays in USD for a given provider cost. */
export function userPriceUsd(providerCostUsd: number): number {
  return Math.round(clean(providerCostUsd * PLATFORM_MARKUP) * 100) / 100;
}

/** Credits for a provider cost at a given multiplier, rounded up (never down). */
export function creditsAtMarkup(providerCostUsd: number, markup: number): number {
  if (providerCostUsd <= 0) return 0;
  return Math.ceil(clean((providerCostUsd * markup) / CREDIT_USD));
}

/** Credits for a given provider cost: provider × 1.35, in $0.01 credits, rounded up. */
export function creditsForProviderCost(providerCostUsd: number): number {
  return creditsAtMarkup(providerCostUsd, PLATFORM_MARKUP);
}

/** USD price of a credit package (no margin: it's already in the model prices). */
export function packagePriceUsd(credits: number): number {
  return Math.round(clean(credits * CREDIT_USD) * 100) / 100;
}
