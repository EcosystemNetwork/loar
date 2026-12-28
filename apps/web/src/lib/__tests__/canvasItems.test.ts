import { describe, expect, it } from 'vitest';
import {
  classifyFile,
  decodeEntityDrag,
  promoteDraft,
  readItems,
  sceneReferences,
  titleFromFilename,
  vacateSceneId,
  type CanvasItem,
} from '../canvasItems';
import { mergeDraftNodes } from '../timelineFlowGraph';

const item = (over: Partial<CanvasItem>): CanvasItem => ({
  id: 'item-a',
  kind: 'entity',
  name: 'Mira',
  url: 'https://x/a.png',
  position: { x: 0, y: 0 },
  sceneIds: ['1'],
  timestamp: 1,
  ...over,
});

describe('classifyFile', () => {
  it.each([
    ['clip.MP4', 'video'],
    ['a.mov', 'video'],
    ['pic.webp', 'image'],
    ['song.m4a', 'audio'],
  ])('%s is %s', (name, kind) => expect(classifyFile({ name, size: 1 })).toEqual({ kind }));

  it.each([
    ['hero.glb', 1, /Character studio/],
    ['old.avi', 1, /MP4/],
    ['notes.txt', 1, /Only video/],
    ['noextension', 1, /Only video/],
    ['empty.mp4', 0, /empty/],
    ['big.mp4', 201 * 1024 * 1024, /200 MB/],
  ])('refuses %s', (name, size, error) =>
    expect(classifyFile({ name, size })).toEqual({ error: expect.stringMatching(error) })
  );
});

it('makes a title from a file name', () => {
  expect(titleFromFilename('the_big-chase.final.mp4')).toBe('the big chase.final');
  expect(titleFromFilename('.mp4')).toBe('Untitled');
});

it('ignores drag data that is not a LOAR item', () => {
  expect(decodeEntityDrag('nope')).toBeNull();
  expect(decodeEntityDrag('{"videoUrl":"x"}')).toBeNull();
});

describe('items in the scene store', () => {
  it('are never read as scenes', () => {
    const events = { '3': { videoUrl: 'v', timestamp: 1 }, 'item-a': item({}) };
    const { nodes } = mergeDraftNodes({
      nodes: [],
      edges: [],
      localEvents: events,
      savedNodeIds: new Set(),
      universeId: 'u',
      timelineId: 't',
    });
    expect(nodes.map((n) => n.id)).toEqual(['3']);
    expect(readItems(events).map((i) => i.id)).toEqual(['item-a']);
  });

  it('are skipped when they have no usable position', () => {
    expect(readItems({ 'item-a': { name: 'x' }, 'item-b': null })).toEqual([]);
  });
});

it('uses linked pictures as references, two at most, and never audio', () => {
  const items = [
    item({ id: 'item-s', kind: 'audio' }),
    item({ id: 'item-n', url: null }),
    item({ id: 'item-o', sceneIds: ['2'] }),
    item({ id: 'item-1' }),
    item({ id: 'item-2', kind: 'image' }),
    item({ id: 'item-3' }),
  ];
  expect(sceneReferences(items, '1').map((i) => i.id)).toEqual(['item-1', 'item-2']);
});

describe('saving an unsaved scene', () => {
  const events = {
    '3': { eventId: '3', videoUrl: 'three' },
    '4': { eventId: '4', videoUrl: 'four', sourceNodeId: '3' },
    '5': { eventId: '5', videoUrl: 'five', sourceNodeId: '4' },
    'item-a': item({ sceneIds: ['3', '4'] }),
  };

  it('moves its data, followers and links to the saved number', () => {
    const next = promoteDraft(events, '4', '7', '8');
    expect(next['4']).toBeUndefined();
    expect(next['7']).toMatchObject({ eventId: '7', videoUrl: 'four' });
    expect(next['5'].sourceNodeId).toBe('7');
    expect(next['item-a'].sceneIds).toEqual(['3', '7']);
  });

  it('keeps another unsaved scene that was using that number', () => {
    const next = promoteDraft(events, '4', '3', '6');
    expect(next['3'].videoUrl).toBe('four');
    expect(next['6']).toMatchObject({ eventId: '6', videoUrl: 'three' });
    expect(next['3'].sourceNodeId).toBe('6');
    expect(next['item-a'].sceneIds).toEqual(['6', '3']);
  });

  it('changes nothing when the number is the same or free', () => {
    expect(promoteDraft(events, '4', '4', '6')).toBe(events);
    expect(vacateSceneId(events, '9', '10')).toBe(events);
  });
});
