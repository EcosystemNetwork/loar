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

describe('pickSceneModel', () => {
  it('picks a model that accepts an image when the scene starts from one', () => {
    const keys = new Set(['bytedance', 'fal']);
    expect(pickSceneModel(auto, true, keys)?.mode).toContain('image_to_video');
    expect(pickSceneModel(auto, false, keys)?.mode).toContain('text_to_video');
  });

  it("returns the router's top pick when the caller has no usable key", () => {
    expect(pickSceneModel(auto, false, new Set())).toBeDefined();
  });

  it('honours a manual choice', () => {
    const opts = { ...auto, routingMode: 'manual', selectedModelId: 'kling-i2v' } as const;
    expect(pickSceneModel(opts, false, new Set())?.id).toBe('kling-i2v');
  });
});
