import { describe, expect, it } from 'vitest';
import { assembleScenePrompt, selectReferenceImages, type SceneReference } from './assemble';

function ref(partial: Partial<SceneReference> & Pick<SceneReference, 'url'>): SceneReference {
  return {
    role: 'character',
    entityId: null,
    entityName: null,
    source: 'reference_bundle',
    ...partial,
  };
}

describe('selectReferenceImages', () => {
  it('keeps the first image of every entity before extra angles', () => {
    const zeus = ['https://cdn.example.com/zeus-1.jpg', 'https://cdn.example.com/zeus-2.jpg'].map(
      (url) => ref({ url, entityId: 'zeus', entityName: 'Zeus' })
    );
    const hera = ['https://cdn.example.com/hera-1.jpg', 'https://cdn.example.com/hera-2.jpg'].map(
      (url) => ref({ url, entityId: 'hera', entityName: 'Hera' })
    );
    const selected = selectReferenceImages([...zeus, ...hera], 3);
    expect(selected.map((item) => item.url)).toEqual([
      'https://cdn.example.com/zeus-1.jpg',
      'https://cdn.example.com/hera-1.jpg',
      'https://cdn.example.com/zeus-2.jpg',
    ]);
  });

  it('drops duplicate urls and leaves short lists unchanged', () => {
    const selected = selectReferenceImages(
      [
        ref({ url: 'https://cdn.example.com/a.jpg', entityId: 'a' }),
        ref({ url: 'https://cdn.example.com/a.jpg', entityId: 'a' }),
      ],
      8
    );
    expect(selected).toHaveLength(1);
  });
});

describe('assembleScenePrompt', () => {
  it('wraps canon, house style, locks, shot, and style preset in generator order', () => {
    const assembled = assembleScenePrompt({
      sceneDescription: 'Zeus raises the storm over the bay',
      context: '[UNIVERSE: Myths]\nGods of the bronze age',
      promptPrefix: 'ancient bronze',
      promptSuffix: 'weathered stone',
      loreRules: [{ type: 'DONT', rule: 'no modern clothing' }],
      stylePrefix: 'marble and gold',
      styleStrength: 0.7,
      negativeAddendum: 'cartoon',
      negativePrompts: ['plastic skin'],
      lockText:
        'Zeus: identity lock (strict): preserve the subject’s exact face and facial features',
      stylePresetId: 'cinematic',
      shotId: 'ecu',
      references: [ref({ url: 'https://cdn.example.com/zeus.jpg', entityId: 'zeus' })],
      seed: 7,
    });

    const prompt = assembled.prompt;
    expect(prompt.indexOf('Cinematic, anamorphic')).toBeLessThan(
      prompt.indexOf('Extreme close-up')
    );
    expect(prompt.indexOf('Extreme close-up')).toBeLessThan(prompt.indexOf('marble and gold'));
    expect(prompt.indexOf('marble and gold')).toBeLessThan(prompt.indexOf('[UNIVERSE: Myths]'));
    expect(prompt.indexOf('[UNIVERSE: Myths]')).toBeLessThan(prompt.indexOf('ancient bronze'));
    expect(prompt.indexOf('ancient bronze')).toBeLessThan(prompt.indexOf('Zeus raises the storm'));
    expect(prompt.indexOf('Zeus raises the storm')).toBeLessThan(
      prompt.indexOf('DONT: no modern clothing')
    );
    expect(prompt.indexOf('DONT: no modern clothing')).toBeLessThan(
      prompt.indexOf('identity lock')
    );
    expect(prompt.indexOf('identity lock')).toBeLessThan(prompt.indexOf('Hollywood blockbuster'));
    expect(assembled.negativePrompt).toBe('cartoon, plastic skin');
    expect(assembled.seed).toBe(7);
    expect(assembled.referenceImages).toHaveLength(1);
  });

  it('appends a weak style prefix instead of leading with it', () => {
    const assembled = assembleScenePrompt({
      sceneDescription: 'A quiet harbour at dawn',
      context: '',
      stylePrefix: 'with subtle fog',
      styleStrength: 0.3,
      references: [],
      seed: null,
    });
    expect(assembled.prompt).toContain('A quiet harbour at dawn, with subtle fog');
    expect(assembled.negativePrompt).toBeNull();
  });
});
