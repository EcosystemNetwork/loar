import { describe, expect, it } from 'vitest';
import { parseGear, requiredBodies } from './gear';

describe('parseGear', () => {
  it('needs slot, fit and an in-grid size', () => {
    expect(parseGear({ gear: { slot: 'head', fit: 'skinned' } })).toBeNull();
    expect(parseGear({ gear: { slot: 'prop', fit: 'rigid', size: [1, 1] } })).toBeNull();
    expect(parseGear({ gear: { slot: 'head', fit: 'skinned', size: [2, 5] } })).toBeNull();
    expect(parseGear({ gear: { slot: 'head', fit: 'skinned', size: [2, 2] } })).toMatchObject({
      slot: 'head',
      bodyTypes: ['any'],
      mounts: null,
      grip: null,
    });
  });

  it('fills mount defaults and drops bad values', () => {
    const g = parseGear({
      gear: {
        slot: 'main_hand',
        fit: 'rigid',
        size: [1, 2],
        mounts: {
          stowed: { bone: 'Pelvis', position: [1, 'x', 2], scale: -1 },
          held: { position: [0, 0, 0] },
          byBodyType: { 'rogue-f': { held: { bone: 'R_Hand', calibrated: true } }, nope: {} },
        },
        grip: [0, -0.1, 0],
      },
    })!;
    expect(g.mounts?.stowed).toEqual({
      bone: 'Pelvis',
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: 1,
      calibrated: false,
    });
    expect(g.mounts?.held).toBeNull();
    expect(Object.keys(g.mounts!.byBodyType)).toEqual(['rogue-f']);
    expect(g.grip).toEqual([0, -0.1, 0]);
  });

  it('hides URLs when asked', () => {
    const g = parseGear(
      {
        gear: {
          slot: 'torso',
          fit: 'skinned',
          size: [2, 3],
          iconUrl: 'https://x/i.png',
          fits: { 'archer-f': { status: 'pass', fittedModelUrl: 'https://x/f.glb' } },
        },
      },
      false
    )!;
    expect(g.iconUrl).toBeNull();
    expect(g.fits['archer-f']).toMatchObject({ status: 'pass', fittedModelUrl: null });
  });

  it('expands "any" to all ten body types', () => {
    expect(
      requiredBodies(parseGear({ gear: { slot: 'quiver', fit: 'rigid', size: [1, 3] } })!)
    ).toHaveLength(10);
  });
});
