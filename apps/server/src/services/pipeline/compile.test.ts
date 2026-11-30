import { describe, expect, it } from 'vitest';
import type { Entity } from '../../routers/entities/entities.types';
import { compileScene, type CompileDeps } from './compile';

function entity(overrides: Partial<Entity> & Pick<Entity, 'id' | 'name'>): Entity {
  return {
    description: '',
    kind: 'person',
    universeAddress: 'studio_myths',
    parentId: null,
    nodeIds: [],
    imageUrl: null,
    metadata: {},
    creator: 'test-uid',
    monetized: false,
    rightsDeclaration: null,
    unstoppableDomain: null,
    referenceBundle: null,
    visualDescriptor: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

function deps(partial: Partial<CompileDeps>): CompileDeps {
  return {
    loadUniverse: async () => ({
      name: 'Ancient Mythology',
      description: 'Recurring gods of one channel.',
      pipeline: { generationSeed: 42, stylePreset: 'cinematic' },
    }),
    loadGenConfig: async () => ({
      defaultPromptPrefix: 'bronze age',
      negativePrompts: ['modern cars'],
      loreRules: [{ type: 'DO', rule: 'gods are taller than mortals' }],
    }),
    loadEntity: async () => null,
    loadNode: async () => null,
    wikiContext: async () => '[SUBJECT: Zeus]\nKind: person',
    composeStyle: async () => ({
      stylePrefix: 'marble and gold',
      negativeAddendum: 'cartoon',
      referenceImages: ['https://cdn.example.com/style.jpg'],
      tags: ['marble'],
      appliedStylePackEntityId: 'style-1',
      appliedMoodboardEntityId: null,
      strength: 0.7,
    }),
    resolveBundle: async () => null,
    ...partial,
  };
}

describe('compileScene', () => {
  it('compiles canon text, locks, and reference urls for one character', async () => {
    const zeus = entity({
      id: 'zeus',
      name: 'Zeus',
      description: 'King of the Olympians, silver beard, white himation',
      imageUrl: 'https://cdn.example.com/zeus-portrait.jpg',
      metadata: { appearance: 'silver beard, laurel crown' },
    });
    const compiled = await compileScene(
      { universeId: 'studio_myths', sceneDescription: 'Zeus raises a storm', entityIds: ['zeus'] },
      deps({
        loadEntity: async (id) => (id === 'zeus' ? zeus : null),
        resolveBundle: async () => ({
          slots: { character: ['https://cdn.example.com/zeus-face.jpg'] },
          locks: { face: true, costume: true },
          identityStrength: 0.9,
          updatedAt: new Date(0),
        }),
      })
    );

    expect(compiled.seed).toBe(42);
    expect(compiled.prompt).toContain('[UNIVERSE: Ancient Mythology]');
    expect(compiled.prompt).toContain('[SUBJECT: Zeus]');
    expect(compiled.prompt).toContain('Zeus raises a storm');
    expect(compiled.prompt).toContain('marble and gold');
    expect(compiled.prompt).toContain('bronze age');
    expect(compiled.prompt).toContain('DO: gods are taller than mortals');
    expect(compiled.prompt).toContain('Cinematic, anamorphic');
    expect(compiled.prompt).toContain('preserve the subject');
    expect(compiled.negativePrompt).toContain('cartoon');
    expect(compiled.negativePrompt).toContain('modern cars');
    expect(compiled.referenceImages.map((item) => item.url)).toEqual([
      'https://cdn.example.com/zeus-face.jpg',
      'https://cdn.example.com/zeus-portrait.jpg',
      'https://cdn.example.com/style.jpg',
    ]);
    expect(compiled.referenceImages[0]).toMatchObject({
      role: 'character',
      source: 'reference_bundle',
      entityId: 'zeus',
    });
    expect(compiled.locks[0]).toMatchObject({
      entityId: 'zeus',
      locks: ['face', 'costume'],
      identityStrength: 0.9,
    });
    expect(compiled.style).toMatchObject({
      stylePackEntityId: 'style-1',
      presetId: 'cinematic',
      strength: 0.7,
    });
  });

  it('refuses a style pack from a universe the caller does not own', async () => {
    await expect(
      compileScene(
        {
          universeId: 'studio_myths',
          sceneDescription: 'Zeus raises a storm',
          stylePackEntityId: 'foreign-pack',
          callerUid: 'test-uid',
        },
        deps({
          loadEntity: async () =>
            entity({
              id: 'foreign-pack',
              name: 'Other look',
              kind: 'style_pack',
              universeAddress: 'studio_private',
              creator: 'someone-else',
            }),
        })
      )
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects an entity that belongs to another universe', async () => {
    await expect(
      compileScene(
        {
          universeId: 'studio_myths',
          sceneDescription: 'A stranger arrives',
          entityIds: ['other'],
        },
        deps({
          loadEntity: async () =>
            entity({ id: 'other', name: 'Other', universeAddress: 'studio_somewhere_else' }),
        })
      )
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('uses the scene node plot and cast when the caller only passes a node id', async () => {
    const compiled = await compileScene(
      { universeId: 'studio_myths', nodeId: 3 },
      deps({
        loadNode: async () => ({
          plot: 'The harbour gate opens',
          title: 'Gate',
          entityIds: [],
        }),
        wikiContext: async () => null,
      })
    );
    expect(compiled.nodeId).toBe(3);
    expect(compiled.sceneDescription).toBe('The harbour gate opens');
    expect(compiled.prompt).toContain('The harbour gate opens');
  });
});
