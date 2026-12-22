/**
 * LOAR takes 35%: every credit price must cover provider cost × 1.35 at
 * $0.01 a credit, and packages must sell credits at exactly $0.01.
 */
import { describe, expect, it } from 'vitest';
import {
  CREDIT_USD,
  PLATFORM_MARKUP,
  creditsForProviderCost,
  packagePriceUsd,
} from '../services/credits/pricing';
import { VIDEO_MODELS } from '../services/video-models/registry';
import { IMAGE_MODELS } from '../services/image-models/registry';
import { EDITING_MODELS } from '../services/editing-models/registry';
import { AUDIO_MODELS } from '../services/audio-models/registry';
import { TRANSCRIPTION_MODELS } from '../services/transcription-models/registry';
import { THREED_MODELS } from '../services/threed-models/registry';
import { TTS_MODELS } from '../services/tts-models/registry';
import { LLM_MODELS } from '../services/llm-models/registry';
import { DEFAULT_PACKAGES } from '../routers/credits/credits.routes';

/** Own GPU and shared GPU are never paid in credits (shared GPU has its own wallet). */
const GPU = new Set(['comfyui', 'gpu-community']);
const credited = <T extends { provider: string }>(ms: readonly T[]) =>
  ms.filter((m) => !GPU.has(m.provider));

/** Revenue in USD from `credits` must be at least provider cost × 1.35. */
function expectTake(name: string, credits: number, providerUsd: number) {
  if (providerUsd <= 0) return;
  const revenue = credits * CREDIT_USD;
  expect(revenue, `${name}: ${credits} credits for $${providerUsd}`).toBeGreaterThanOrEqual(
    providerUsd * PLATFORM_MARKUP - 1e-9
  );
}

describe('credit pricing', () => {
  it('is provider cost plus 35%, rounded up to whole $0.01 credits', () => {
    expect(PLATFORM_MARKUP).toBe(1.35);
    expect(creditsForProviderCost(1)).toBe(135);
    expect(creditsForProviderCost(0.1)).toBe(14);
    // 0.024 would round DOWN to 2 credits ($0.02, a 0% take) if priced via cents.
    expect(creditsForProviderCost(0.02)).toBe(3);
    expect(creditsForProviderCost(0)).toBe(0);
  });

  it('sells packages at exactly $0.01 a credit with no bonus', () => {
    expect(packagePriceUsd(100)).toBe(1);
    for (const p of DEFAULT_PACKAGES) {
      expect(p.fiatPriceUsd).toBe(p.credits * CREDIT_USD);
      expect(p.bonusCredits).toBe(0);
    }
  });

  it('leaves LOAR at least 35% on every model in every registry', () => {
    for (const m of credited(VIDEO_MODELS)) expectTake(m.id, m.creditCost, m.providerCostUsd);
    for (const m of credited(IMAGE_MODELS))
      expectTake(m.id, m.creditCostPerImage, m.providerCostUsd);
    for (const m of credited(EDITING_MODELS)) expectTake(m.id, m.creditCost, m.providerCostUsd);
    for (const m of credited(AUDIO_MODELS)) expectTake(m.id, m.creditCost, m.providerCostUsd);
    for (const m of credited(THREED_MODELS)) expectTake(m.id, m.creditCost, m.providerCostUsd);
    for (const m of credited(TRANSCRIPTION_MODELS)) {
      expectTake(m.id, m.creditCostPerMinute, m.providerCostUsdPerMinute);
    }
    for (const m of credited(TTS_MODELS)) {
      expectTake(m.id, m.creditCostPer1kChars, m.providerCostUsdPerMillionChars / 1000);
    }
    for (const m of credited(LLM_MODELS)) {
      expectTake(m.id, m.creditCostPer1kInputTokens, m.providerInputUsdPerMtok / 1000);
      expectTake(m.id, m.creditCostPer1kOutputTokens, m.providerOutputUsdPerMtok / 1000);
    }
  });
});
