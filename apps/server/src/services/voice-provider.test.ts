import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/byok', () => ({
  resolveProviderKey: vi.fn(),
}));

import { resolveProviderKey } from '../lib/byok';
import { runInPaidScope } from './credits';
import {
  assertPaidFor,
  quoteVoiceSttCredits,
  quoteVoiceTtsCredits,
  resolveVoiceRoute,
  synthesizeWithRoute,
  ttsCreditSavingsPer1k,
} from './voice-provider';

const resolveMock = vi.mocked(resolveProviderKey);
const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  resolveMock.mockReset();
});

describe('voice credit routing', () => {
  it('charges fewer credits for Standard Deepgram than Pro ElevenLabs', () => {
    const chars = 1000;
    const standard = quoteVoiceTtsCredits('standard', chars);
    const pro = quoteVoiceTtsCredits('pro', chars);
    expect(standard).toBeGreaterThan(0);
    expect(pro).toBeGreaterThan(standard);
    const savings = ttsCreditSavingsPer1k();
    expect(savings.standard).toBe(standard);
    expect(savings.saved).toBeGreaterThan(0);
  });

  it('quotes Nova-3 STT from the transcription registry', () => {
    expect(quoteVoiceSttCredits(1, false)).toBeGreaterThan(0);
    expect(quoteVoiceSttCredits(1, true)).toBe(1);
  });
});

describe('resolveVoiceRoute', () => {
  it('defaults to Deepgram Standard when the platform key is set', async () => {
    resolveMock.mockResolvedValue(undefined);
    process.env.CREDITS_ENABLED = 'true';
    process.env.DEEPGRAM_API_KEY = 'dg-platform';
    const route = await resolveVoiceRoute('user-1', 'standard');
    expect(route.provider).toBe('deepgram');
    expect(route.tier).toBe('standard');
    expect(route.apiKey).toBe('dg-platform');
    expect(route.fallback).toBe(false);
  });

  it('keeps ElevenLabs selectable as Pro Voice', async () => {
    resolveMock.mockImplementation(async (_uid, provider) =>
      provider === 'elevenlabs' ? 'el-byok' : undefined
    );
    process.env.CREDITS_ENABLED = 'true';
    process.env.DEEPGRAM_API_KEY = 'dg-platform';
    const route = await resolveVoiceRoute('user-1', 'pro');
    expect(route.provider).toBe('elevenlabs');
    expect(route.tier).toBe('pro');
    expect(route.apiKey).toBe('el-byok');
  });

  it('falls back to ElevenLabs when Deepgram is unconfigured', async () => {
    delete process.env.DEEPGRAM_API_KEY;
    delete process.env.DEEPGRAM_SERVER_API_KEY;
    resolveMock.mockImplementation(async (_uid, provider) =>
      provider === 'elevenlabs' ? 'el-byok' : undefined
    );
    const route = await resolveVoiceRoute('user-1', 'standard');
    expect(route.provider).toBe('elevenlabs');
    expect(route.tier).toBe('pro');
    expect(route.fallback).toBe(true);
    expect(quoteVoiceTtsCredits(route.tier, 1000)).toBeGreaterThan(
      quoteVoiceTtsCredits('standard', 1000)
    );
  });

  it('falls back to Deepgram when Pro Voice has no ElevenLabs key', async () => {
    resolveMock.mockResolvedValue(undefined);
    process.env.CREDITS_ENABLED = 'true';
    process.env.DEEPGRAM_API_KEY = 'dg-platform';
    const route = await resolveVoiceRoute('user-1', 'pro');
    expect(route.provider).toBe('deepgram');
    expect(route.fallback).toBe(true);
  });

  it('throws when neither provider is configured', async () => {
    delete process.env.DEEPGRAM_API_KEY;
    delete process.env.DEEPGRAM_SERVER_API_KEY;
    resolveMock.mockResolvedValue(undefined);
    await expect(resolveVoiceRoute('user-1', 'standard')).rejects.toThrow(/No voice provider/);
  });

  it('never offers the platform key while credits are off', async () => {
    resolveMock.mockResolvedValue(undefined);
    process.env.CREDITS_ENABLED = 'false';
    process.env.DEEPGRAM_API_KEY = 'dg-platform';
    await expect(resolveVoiceRoute('user-1', 'standard')).rejects.toThrow(/No voice provider/);
  });
});

describe('platform key spend', () => {
  it('refuses unpaid work, allows paid or BYOK work', async () => {
    expect(() => assertPaidFor(false)).toThrow(/needs credits/);
    expect(() => assertPaidFor(true)).not.toThrow();
    await runInPaidScope({ userId: 'user-1', reservationId: 'r1' }, async () => {
      expect(() => assertPaidFor(false)).not.toThrow();
    });
  });

  it('will not synthesize on the platform key outside a reservation', async () => {
    const route = {
      tier: 'standard' as const,
      provider: 'deepgram' as const,
      modelId: 'aura-2-deepgram',
      apiKey: 'dg-platform',
      byok: false,
      fallback: false,
    };
    await expect(synthesizeWithRoute({ route, text: 'hi' })).rejects.toThrow(/needs credits/);
  });
});
