import { describe, expect, it } from 'vitest';
import { IMAGE_MODELS } from '../services/image-models/registry';
import { VIDEO_MODELS } from '../services/video-models/registry';

describe('ByteDance provider costs', () => {
  const enabled = [
    ...IMAGE_MODELS.filter((m) => m.provider === 'bytedance' && m.isEnabled).map((m) => ({
      id: m.id,
      providerCostUsd: m.providerCostUsd,
      credits: m.creditCostPerImage,
    })),
    ...VIDEO_MODELS.filter((m) => m.provider === 'bytedance' && m.isEnabled).map((m) => ({
      id: m.id,
      providerCostUsd: m.providerCostUsd,
      credits: m.creditCost,
    })),
  ];

  it('finds the previously unpriced direct-API models', () => {
    const ids = enabled.map((m) => m.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'seedream-5-direct',
        'seedream-40-direct',
        'seedream-45-direct',
        'seedance2-t2v',
        'seedance2-i2v',
        'seedance2-fast-t2v',
        'seedance2-fast-i2v',
        'seedance2-ref',
        'seedance2-fast-ref',
      ])
    );
  });

  it('charges a non-zero provider cost and credit price for every enabled model', () => {
    for (const model of enabled) {
      expect(model.providerCostUsd, model.id).toBeGreaterThan(0);
      expect(model.credits, model.id).toBeGreaterThan(0);
    }
  });
});
