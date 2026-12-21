import { describe, expect, it } from 'vitest';
import { initialClipResults, listClipResults, pickSceneModel } from './script-scenes';

const auto = {
  routingMode: 'auto',
  durationSec: 10,
  resolution: '720p',
  qualityTarget: 'standard',
} as const;

describe('clip results', () => {
  it('lists scenes in numeric order', () => {
    const results = initialClipResults(12);
    results['10'].status = 'completed';
    const list = listClipResults(results, 12);
    expect(list.map((r) => r.index)).toEqual([...Array(12).keys()]);
    expect(list[10].status).toBe('completed');
  });

  it('reads old jobs: an array, or a map that lost scenes', () => {
    expect(listClipResults([{ index: 0, status: 'completed' }], 1)[0].status).toBe('completed');
    const damaged = listClipResults({ 1: { status: 'generating' } }, 3);
    expect(damaged.map((r) => r.status)).toEqual(['pending', 'generating', 'pending']);
    expect(listClipResults(undefined, 1)).toHaveLength(1);
  });
});

const noKeys = { providersWithKey: new Set<string>() };

describe('pickSceneModel', () => {
  it('looks past the top picks for a model the caller has a key for', () => {
    for (const provider of ['fal', 'google', 'pollo']) {
      const limits = { providersWithKey: new Set([provider]) };
      expect(pickSceneModel({ ...auto, durationSec: 5 }, true, limits)?.provider).toBe(provider);
    }
  });

  it("never leaves the universe's allowed models", () => {
    const only = (id: string) => ({ ...noKeys, isAllowed: (m: string) => m === id });
    expect(pickSceneModel(auto, false, only('seedance2-t2v'))?.id).toBe('seedance2-t2v');
    expect(pickSceneModel(auto, false, only('nope'))).toBeUndefined();
    const manual = { ...auto, routingMode: 'manual', selectedModelId: 'kling-i2v' } as const;
    expect(pickSceneModel(manual, false, only('nope'))).toBeUndefined();
  });

  it('picks a model with sound when asked, without giving up clip length', () => {
    const model = pickSceneModel({ ...auto, audio: true }, false, noKeys);
    expect(model?.supportsAudio).toBe(true);
    const long = pickSceneModel({ ...auto, audio: true, durationSec: 20 }, false, noKeys);
    expect(long?.maxDurationSec).toBeGreaterThanOrEqual(20);
  });

  it('picks a model that accepts an image when the scene starts from one', () => {
    const keys = { providersWithKey: new Set(['bytedance', 'fal']) };
    expect(pickSceneModel(auto, true, keys)?.mode).toContain('image_to_video');
    expect(pickSceneModel(auto, false, keys)?.mode).toContain('text_to_video');
  });

  it("returns the router's top pick when the caller has no usable key", () => {
    expect(pickSceneModel(auto, false, noKeys)).toBeDefined();
  });

  it('honours a manual choice', () => {
    const opts = { ...auto, routingMode: 'manual', selectedModelId: 'kling-i2v' } as const;
    expect(pickSceneModel(opts, false, noKeys)?.id).toBe('kling-i2v');
  });
});
