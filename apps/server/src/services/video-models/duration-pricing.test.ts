import { describe, expect, it } from 'vitest';
import { durationPriceFactor, priceForDuration } from './duration-pricing';
import { getModelById, VIDEO_MODELS } from './registry';
import { routeModel } from './router';

const perSecond = {
  creditCost: 95,
  providerCostUsd: 0.7,
  fiatPriceUsd: 0.95,
  loarPriceUsd: 0.88,
  pricedDurationSec: 5,
};

describe('priceForDuration', () => {
  it('scales a per-second model linearly above its priced duration', () => {
    expect(priceForDuration(perSecond, 15)).toEqual({
      creditCost: 285,
      providerCostUsd: 2.1,
      fiatPriceUsd: 2.85,
      loarPriceUsd: 2.64,
    });
    expect(priceForDuration(perSecond, 8).creditCost).toBe(152);
  });

  it('keeps the base price at or below the priced duration', () => {
    expect(priceForDuration(perSecond, 5).creditCost).toBe(95);
    expect(priceForDuration(perSecond, 4).creditCost).toBe(95);
    expect(priceForDuration(perSecond, undefined).creditCost).toBe(95);
  });

  it('leaves per-generation models flat', () => {
    const flat = { ...perSecond, pricedDurationSec: undefined };
    expect(durationPriceFactor(flat, 20)).toBe(1);
    expect(priceForDuration(flat, 20).creditCost).toBe(95);
  });

  it('never prices a per-second model below its provider cost', () => {
    for (const m of VIDEO_MODELS.filter((v) => v.pricedDurationSec)) {
      for (const d of m.supportedDurations) {
        const p = priceForDuration(m, d);
        expect(p.fiatPriceUsd).toBeGreaterThanOrEqual(p.providerCostUsd);
        expect(p.providerCostUsd).toBeGreaterThanOrEqual(
          (m.providerCostUsd * d) / m.pricedDurationSec! - 1e-6
        );
      }
    }
  });
});

describe('Seedance registry', () => {
  it('marks every ByteDance/FAL Seedance entry as priced per 5s', () => {
    const seedance = VIDEO_MODELS.filter(
      (m) => /seedance/i.test(m.id) && (m.provider === 'bytedance' || m.provider === 'fal')
    );
    expect(seedance.length).toBeGreaterThanOrEqual(12);
    for (const m of seedance) expect(m.pricedDurationSec, m.id).toBe(5);
  });

  it('charges a 15s Seedance clip three times the 5s rate', () => {
    const m = getModelById('seedance-2-0-std-t2v')!;
    expect(priceForDuration(m, 15).creditCost).toBe(Math.ceil(m.creditCost * 3));
  });
});

describe('routeModel', () => {
  it('returns a duration-scaled cost for the model it picks', () => {
    const input = { mode: 'text_to_video' as const, resolution: '720p', audio: false };
    const short = routeModel({ ...input, durationSec: 5 });
    const long = routeModel({ ...input, durationSec: 15 });
    const model = getModelById(long.chosenModelId)!;
    expect(long.creditCost).toBe(priceForDuration(model, 15).creditCost);
    if (short.chosenModelId === long.chosenModelId && model.pricedDurationSec) {
      expect(long.creditCost).toBeGreaterThan(short.creditCost);
    }
  });
});
