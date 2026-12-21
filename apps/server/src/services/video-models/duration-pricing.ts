/**
 * Per-second providers (Seedance on Volces and FAL) bill by clip length, but
 * the registry stores one price per model. `pricedDurationSec` says how many
 * seconds that price covers; anything longer scales linearly. Shorter clips
 * keep the base price, so a quote never drops below the listed rate.
 */
import type { VideoModelConfig } from './types';

export interface VideoPrice {
  creditCost: number;
  providerCostUsd: number;
  fiatPriceUsd: number;
  loarPriceUsd: number;
}

type Priced = Pick<
  VideoModelConfig,
  'creditCost' | 'providerCostUsd' | 'fiatPriceUsd' | 'loarPriceUsd' | 'pricedDurationSec'
>;

const usd = (n: number) => Math.round(n * 10_000) / 10_000;

export function durationPriceFactor(model: Priced, durationSec: number | undefined): number {
  const unit = model.pricedDurationSec;
  if (!unit || unit <= 0 || !durationSec || !Number.isFinite(durationSec)) return 1;
  return Math.max(1, durationSec / unit);
}

export function priceForDuration(model: Priced, durationSec: number | undefined): VideoPrice {
  const factor = durationPriceFactor(model, durationSec);
  if (factor === 1) {
    return {
      creditCost: model.creditCost,
      providerCostUsd: model.providerCostUsd,
      fiatPriceUsd: model.fiatPriceUsd,
      loarPriceUsd: model.loarPriceUsd,
    };
  }
  return {
    creditCost: Math.ceil(model.creditCost * factor),
    providerCostUsd: usd(model.providerCostUsd * factor),
    fiatPriceUsd: usd(model.fiatPriceUsd * factor),
    loarPriceUsd: usd(model.loarPriceUsd * factor),
  };
}
