import { describe, expect, it } from 'vitest';
import { buildWatchEpisodes, startEpisode } from '../watch-episodes';

const universeId = '0x6c3ae0be32a7200f73ba59f1fe95ed9e06d15abe';

describe('buildWatchEpisodes', () => {
  it('renders Firestore episodes when the indexer has no nodes', () => {
    const rail = buildWatchEpisodes({
      universeId,
      fsEpisodes: [
        {
          id: 'ep-2',
          title: 'Episode 2',
          description: 'Second',
          isCanon: true,
          episodeNumber: 2,
          clipCount: 3,
          clips: [{ nodeId: '12', videoUrl: 'ipfs://bafy2' }],
        },
        {
          id: 'ep-1',
          title: 'Pilot',
          description: 'First',
          isCanon: true,
          episodeNumber: 1,
          clips: [
            { nodeId: '4', videoUrl: 'ipfs://bafy1' },
            { nodeId: '5', videoUrl: 'ipfs://bafy1b' },
          ],
        },
      ],
      nodes: [],
      nodeContents: [],
    });

    expect(rail.map((ep) => ep.fsEpisodeId)).toEqual(['ep-2', 'ep-1']);
    expect(rail[1]?.videoLink).toBe('ipfs://bafy1');
    expect(rail[1]?.fsClipCount).toBe(2);
    expect(startEpisode(rail)?.fsEpisodeId).toBe('ep-1');
  });

  it('does not require ponder nodes to be loaded before showing episodes', () => {
    const rail = buildWatchEpisodes({
      universeId,
      fsEpisodes: [
        {
          id: 'ep-1',
          title: 'Pilot',
          isCanon: true,
          clips: [{ videoUrl: 'https://cdn.example/pilot.mp4' }],
        },
      ],
      nodes: undefined,
    });
    expect(rail).toHaveLength(1);
    expect(rail[0]?.videoLink).toBe('https://cdn.example/pilot.mp4');
  });

  it('keeps standalone timeline nodes that no episode claims', () => {
    const rail = buildWatchEpisodes({
      universeId,
      fsEpisodes: [
        {
          id: 'ep-1',
          title: 'Pilot',
          sourceNodeId: '3',
          clips: [{ nodeId: '3', videoUrl: 'ipfs://ep' }],
        },
      ],
      nodes: [
        {
          id: `${universeId}:3`,
          universeAddress: universeId,
          nodeId: 3,
          previousNodeId: 0,
          creator: '0xabc',
          createdAt: 1,
        },
        {
          id: `${universeId}:9`,
          universeAddress: universeId,
          nodeId: 9,
          previousNodeId: 3,
          creator: '0xabc',
          createdAt: 2,
        },
      ],
      nodeContents: [
        { id: `${universeId}:3`, videoLink: 'ipfs://ep', plot: 'claimed' },
        { id: `${universeId}:9`, videoLink: 'ipfs://loose', plot: 'standalone' },
      ],
    });

    expect(rail.map((ep) => ep.id).sort()).toEqual([`${universeId}:9`, 'ep-1'].sort());
  });
});
