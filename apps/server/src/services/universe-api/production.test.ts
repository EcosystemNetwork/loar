import { describe, expect, it } from 'vitest';
import { groupPending, productionOf, productionReport, TRIPO_BIPED_41 } from './production';

const RIGGED = 'https://example.test/rigged.glb';
const STATIC = 'https://example.test/static.glb';

// Shapes as Greenwood stores them today.
const loreLead = { kind: 'person', name: 'Wren Ashby', metadata: {} };
const outlaw = {
  kind: 'person',
  imageUrl: 'https://example.test/portrait.webp',
  metadata: {
    modelUrl: STATIC,
    model3d: { glbUrl: STATIC, provider: 'tripo' },
    equipment: [],
    puppet: { riggedModelUrl: RIGGED, rigType: 'biped', rigSpec: 'tripo' },
  },
};
const quiver = {
  kind: 'thing',
  metadata: {
    modelUrl: STATIC,
    model3d: { glbUrl: STATIC },
    greenwood: { id: 'gw-064-hip-quiver', slot: 'quiver' },
  },
};
const lute = {
  kind: 'thing',
  metadata: { model3d: { glbUrl: STATIC }, greenwood: { slot: 'prop' } },
};

describe('productionOf', () => {
  it('a lore lead with nothing: reference first, rig blocked on the model', () => {
    const p = productionOf(loreLead);
    expect(p.pipeline).toBe('character');
    expect(p.missing).toEqual(['reference', 'model', 'rig']);
    expect(p.next).toBe('reference');
    expect(p.stages.rig).toMatchObject({ status: 'blocked', blockedBy: 'model' });
    expect(p.complete).toBe(false);
  });

  it('a rigged outlaw is complete, and empty equipment is not a job', () => {
    const p = productionOf(outlaw);
    expect(p.complete).toBe(true);
    expect(p.missing).toEqual([]);
    expect(p.next).toBeNull();
    expect(p).toMatchObject({ skeleton: TRIPO_BIPED_41, skeletonSource: 'inferred' });
    expect(p.stages.reference?.detail).toBe('portrait only');
    expect(p.stages.model?.detail).toBe('by tripo');
    expect(p.stages.gear).toBeUndefined();
  });

  it('a declared skeleton wins; an unknown rig needs a check', () => {
    const declared = productionOf({
      ...outlaw,
      metadata: { ...outlaw.metadata, puppet: { riggedModelUrl: RIGGED, skeleton: 'mixamo-65' } },
    });
    expect(declared).toMatchObject({ skeleton: 'mixamo-65', skeletonSource: 'declared' });
    const unknown = productionOf({
      ...outlaw,
      metadata: { ...outlaw.metadata, puppet: { riggedModelUrl: RIGGED, rigType: 'quadruped' } },
    });
    expect(unknown.stages.rig?.status).toBe('needs_check');
    expect(unknown.next).toBe('rig');
  });

  it('a slotted item needs its gear spec; a full gear block completes it', () => {
    const p = productionOf(quiver);
    expect(p.pipeline).toBe('item');
    expect(p.gear).toEqual({ slot: 'quiver', fit: null, size: null, source: 'catalog' });
    expect(p.next).toBe('gear');
    const fitted = productionOf({
      ...quiver,
      metadata: { ...quiver.metadata, gear: { slot: 'quiver', fit: 'rigid', size: [2, 3] } },
    });
    expect(fitted.complete).toBe(true);
    expect(fitted.gear).toMatchObject({ source: 'gear', size: [2, 3] });
  });

  it('props are not gear', () => {
    const p = productionOf(lute);
    expect(p.gear).toBeNull();
    expect(p.complete).toBe(true);
  });

  it('pending work shows as in_review instead of missing', () => {
    const pending = groupPending([
      { entityId: 'e1', kind: 'model' },
      { entityId: 'e1', kind: 'image', referenceSlot: 'character' },
      { kind: 'entity' },
    ]);
    const p = productionOf(loreLead, pending.get('e1'));
    expect(p.stages.reference?.status).toBe('in_review');
    expect(p.stages.model?.status).toBe('in_review');
    expect(p.next).toBeNull(); // rig waits on the model in review
    expect(p.missing).toEqual(['reference', 'model', 'rig']);
  });

  it('factions and lore expect no assets', () => {
    expect(productionOf({ kind: 'faction' })).toMatchObject({
      pipeline: 'none',
      stages: {},
      complete: true,
    });
  });
});

describe('productionReport', () => {
  const entities = [
    { id: 'a', name: 'Wren', kind: 'person', updatedAt: null, production: productionOf(loreLead) },
    { id: 'b', name: 'Outlaw', kind: 'person', updatedAt: null, production: productionOf(outlaw) },
    { id: 'c', name: 'Quiver', kind: 'thing', updatedAt: null, production: productionOf(quiver) },
    {
      id: 'd',
      name: 'Band',
      kind: 'faction',
      updatedAt: null,
      production: productionOf({ kind: 'faction' }),
    },
  ];
  const manifest = {
    version: 'v1',
    generatedAt: '2026-12-13T00:00:00.000Z',
    universe: { id: 'u1' },
    truncated: false,
    entities,
  };

  it('counts every entity with a pipeline, and lists them', () => {
    const r = productionReport(manifest);
    expect(r.summary).toMatchObject({ entities: 3, complete: 1 });
    expect(r.summary.next).toEqual({ reference: 1, model: 0, rig: 0, gear: 1 });
    expect(r.summary.stages.rig).toMatchObject({ done: 1, blocked: 1 });
    expect(r.entities.map((e) => e.id)).toEqual(['a', 'b', 'c']);
  });

  it('filters the list but not the summary', () => {
    expect(productionReport(manifest, { incompleteOnly: true }).entities.map((e) => e.id)).toEqual([
      'a',
      'c',
    ]);
    const gear = productionReport(manifest, { missing: ['gear'] });
    expect(gear.entities.map((e) => e.id)).toEqual(['c']);
    expect(gear.summary.entities).toBe(3);
  });
});
