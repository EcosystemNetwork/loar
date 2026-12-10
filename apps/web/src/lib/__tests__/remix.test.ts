import { describe, expect, it } from 'vitest';
import { buildRemixSearch, canRemix, remixSearchFromChain, type RemixEvent } from '../remix';
import { videoModelFromRegistryId } from '@/components/sandbox/constants';

const gen = (over: Partial<RemixEvent> = {}): RemixEvent => ({
  prompt: 'a knight at dawn',
  promptRefs: [],
  modelId: 'flux-pro',
  universeAddress: null,
  outputKind: 'image',
  status: 'completed',
  ...over,
});

describe('remix helpers', () => {
  it('builds search from a generation event', () => {
    expect(
      buildRemixSearch(
        gen({ promptRefs: [{ kind: 'image', url: 'https://x/ref.png' }], universeAddress: '0xabc' })
      )
    ).toEqual({
      mode: 'image',
      prompt: 'a knight at dawn',
      model: 'flux-pro',
      image: 'https://x/ref.png',
      universe: '0xabc',
    });
  });

  it('rejects failed, audio, and empty events', () => {
    expect(canRemix(gen({ status: 'failed' }))).toBe(false);
    expect(canRemix(gen({ outputKind: 'audio' }))).toBe(false);
    expect(canRemix(gen({ prompt: null, modelId: null }))).toBe(false);
  });

  it('walks up from a publish event to the generating model', () => {
    const chain: RemixEvent[] = [
      gen({ assetId: 'gen1', prompt: 'orig prompt', modelId: 'kling-i2v', outputKind: 'video' }),
      gen({
        assetId: 'content9',
        prompt: 'My caption',
        modelId: null,
        outputKind: 'video',
        universeAddress: '0xu',
      }),
    ];
    expect(remixSearchFromChain(chain)).toEqual({
      mode: 'video',
      prompt: 'orig prompt',
      model: 'kling-i2v',
      universe: '0xu',
      remixOf: 'content9',
    });
  });

  it('links remixOf to the event assetId', () => {
    expect(buildRemixSearch(gen({ assetId: 'abc' })).remixOf).toBe('abc');
    expect(buildRemixSearch(gen()).remixOf).toBeUndefined();
  });

  it('returns null for an empty chain', () => {
    expect(remixSearchFromChain([])).toBeNull();
  });

  it('maps registry ids back to video families', () => {
    expect(videoModelFromRegistryId('kling-i2v')).toBe('fal-kling');
    expect(videoModelFromRegistryId('veo-30-google')).toBe('veo-30-google');
    expect(videoModelFromRegistryId('nope')).toBeNull();
  });
});
