import { describe, expect, it } from 'vitest';
import { replaceSceneVideo } from '../sceneVersions';
import { mergeDraftNodes } from '../timelineFlowGraph';

const OLD = 'https://cdn.test/old.mp4';
const NEW = 'https://cdn.test/new.mp4';

describe('replaceSceneVideo', () => {
  it('keeps the old clip as a version', () => {
    const existing = { eventId: '1', videoUrl: OLD, videoModel: 'seedance', timestamp: 5 };
    const next = replaceSceneVideo({ eventId: '1', existing, newVideoUrl: NEW, now: 9 });
    expect(next).toMatchObject({ videoUrl: NEW, latestVideoUrl: NEW, currentVersionIndex: -1 });
    expect(next.videoVersions).toEqual([
      expect.objectContaining({ videoUrl: OLD, model: 'seedance', versionNumber: 1 }),
    ]);
    expect(existing).toEqual({
      eventId: '1',
      videoUrl: OLD,
      videoModel: 'seedance',
      timestamp: 5,
    });
  });

  it('keeps an on-chain clip that was never stored locally', () => {
    const next = replaceSceneVideo({
      eventId: '7',
      existing: undefined,
      newVideoUrl: NEW,
      currentVideoUrl: OLD,
    });
    expect(next.videoVersions.map((v) => v.videoUrl)).toEqual([OLD]);
  });

  it('versions the latest clip, not the older one being viewed', () => {
    const next = replaceSceneVideo({
      eventId: '1',
      existing: { videoUrl: 'v1', latestVideoUrl: 'v2', videoVersions: [{ videoUrl: 'v1' }] },
      newVideoUrl: 'v3',
    });
    expect(next.videoVersions.map((v) => v.videoUrl)).toEqual(['v1', 'v2']);
  });

  it('records which tool made a clip without changing the regenerate model', () => {
    const first = replaceSceneVideo({
      eventId: '1',
      existing: { videoUrl: OLD, videoModel: 'fal-kling' },
      newVideoUrl: NEW,
      model: 'Restyle',
    });
    expect(first.videoModel).toBe('fal-kling');
    const second = replaceSceneVideo({ eventId: '1', existing: first, newVideoUrl: 'x' });
    expect(second.videoVersions[1].model).toBe('Restyle');
  });

  it('only drops trim points when asked', () => {
    const existing = { videoUrl: OLD, trimStart: 100, trimEnd: 900 };
    const args = { eventId: '1', existing, newVideoUrl: NEW };
    expect(replaceSceneVideo(args).trimStart).toBe(100);
    expect(replaceSceneVideo({ ...args, resetTrim: true })).not.toHaveProperty('trimStart');
  });

  it('does not move a draft to the end of the story', () => {
    const events = {
      '1': { videoUrl: 'a', timestamp: 1 },
      '2': { videoUrl: 'b', timestamp: 2 },
    } as Record<string, any>;
    events['1'] = replaceSceneVideo({
      eventId: '1',
      existing: events['1'],
      newVideoUrl: NEW,
      now: 99,
    });
    const { nodes } = mergeDraftNodes({
      nodes: [],
      edges: [],
      localEvents: events,
      onChainNodeIds: new Set(),
      universeId: 'u',
      timelineId: 't',
    });
    expect(nodes.map((n) => n.id)).toEqual(['1', '2']);
  });
});
