/** Unit tests for universeGraphData.ts: saved timeline nodes to the arrays the canvas reads. */
import { describe, expect, it } from 'vitest';
import { EMPTY_GRAPH_DATA, buildGraphData } from '../universeGraphData';

const HASH_A = '0x' + 'a'.repeat(64);
const PLOT_A = '0x' + '1'.repeat(64);

describe('buildGraphData', () => {
  it('returns the shared EMPTY_GRAPH_DATA for undefined / empty input', () => {
    expect(buildGraphData(undefined)).toBe(EMPTY_GRAPH_DATA);
    expect(buildGraphData([])).toBe(EMPTY_GRAPH_DATA);
  });

  it('maps Firestore offChainNodes docs into parallel GraphData arrays', () => {
    const g = buildGraphData([
      {
        nodeId: 86,
        contentHash: HASH_A,
        plotHash: PLOT_A,
        videoUrl: 'https://cdn/x.mp4',
        title: 'The Morning Prayer',
        previousNodeId: 0,
        children: [87],
        canon: true,
      },
      {
        nodeId: 87,
        videoUrl: 'https://cdn/y.mp4',
        plot: 'a long plot string',
        previousNodeId: 86,
        children: [],
        canon: false,
      },
    ]);

    expect(g.nodeIds).toEqual(['86', '87']);
    expect(g.contentHashes).toEqual([HASH_A, '']);
    expect(g.plotHashes).toEqual([PLOT_A, '']);
    expect(g.urls).toEqual(['https://cdn/x.mp4', 'https://cdn/y.mp4']);
    // description prefers title, falls back to plot
    expect(g.descriptions).toEqual(['The Morning Prayer', 'a long plot string']);
    expect(g.previousNodes).toEqual(['0', '86']);
    expect(g.children).toEqual([['87'], []]);
    expect(g.flags).toEqual([true, false]);
    expect(g.canonChain).toEqual(['86']);
  });

  it('defaults missing videoUrl / hashes / title+plot to empty strings', () => {
    const g = buildGraphData([{ nodeId: 1, previousNodeId: 0 }]);
    expect(g.urls).toEqual(['']);
    expect(g.contentHashes).toEqual(['']);
    expect(g.descriptions).toEqual(['']);
    expect(g.previousNodes).toEqual(['0']);
  });

  it('coerces a non-array children field to []', () => {
    const g = buildGraphData([
      { nodeId: 1, children: undefined },
      { nodeId: 2, children: null },
    ]);
    expect(g.children).toEqual([[], []]);
  });

  it('stringifies numeric children ids', () => {
    const g = buildGraphData([{ nodeId: 1, children: [2, 3, 4] }]);
    expect(g.children).toEqual([['2', '3', '4']]);
  });
});

describe('buildGraphData — a chained timeline', () => {
  // The doc shape apps/server/src/routers/offChainNodes stores.
  const chain = [
    {
      id: 'uuid-1',
      universeId: 'H9E6',
      nodeId: 1,
      creator: '0xf39f',
      contentHash: '0xc1',
      plotHash: '0xp1',
      videoUrl: 'https://fb/1.mp4',
      plot: 'shot one plot',
      title: 'Ep 1 — shot 1',
      sceneId: 1,
      previousNodeId: 0,
      children: [2],
      canon: true,
    },
    {
      id: 'uuid-2',
      universeId: 'H9E6',
      nodeId: 2,
      creator: '0xf39f',
      contentHash: '0xc2',
      plotHash: '0xp2',
      videoUrl: 'https://fb/2.mp4',
      plot: 'shot two plot',
      title: 'Ep 1 — shot 2',
      sceneId: 2,
      previousNodeId: 1,
      children: [3],
      canon: false,
    },
    {
      id: 'uuid-3',
      universeId: 'H9E6',
      nodeId: 3,
      creator: '0xf39f',
      contentHash: '0xc3',
      plotHash: '0xp3',
      videoUrl: 'https://fb/3.mp4',
      plot: 'shot three plot',
      title: 'Ep 1 — shot 3',
      sceneId: 3,
      previousNodeId: 2,
      children: [],
      canon: false,
    },
  ];

  it('maps a chained timeline to string node ids in order', () => {
    const g = buildGraphData(chain);
    expect(g.nodeIds).toEqual(['1', '2', '3']);
    expect(g.previousNodes).toEqual(['0', '1', '2']);
  });

  it('carries videoUrl → urls and title → descriptions', () => {
    const g = buildGraphData(chain);
    expect(g.urls).toEqual(['https://fb/1.mp4', 'https://fb/2.mp4', 'https://fb/3.mp4']);
    expect(g.descriptions).toEqual(['Ep 1 — shot 1', 'Ep 1 — shot 2', 'Ep 1 — shot 3']);
  });

  it('flags each node canon and extracts the canonChain from canon:true docs only', () => {
    const g = buildGraphData(chain);
    expect(g.flags).toEqual([true, false, false]);
    expect(g.canonChain).toEqual(['1']);
  });

  it('stringifies children arrays', () => {
    const g = buildGraphData(chain);
    expect(g.children).toEqual([['2'], ['3'], []]);
  });

  it('passes contentHash / plotHash straight through', () => {
    const g = buildGraphData(chain);
    expect(g.contentHashes).toEqual(['0xc1', '0xc2', '0xc3']);
    expect(g.plotHashes).toEqual(['0xp1', '0xp2', '0xp3']);
  });

  it('falls back to plot when a node has no title', () => {
    const g = buildGraphData([
      { nodeId: 1, videoUrl: 'x', previousNodeId: 0, plot: 'plot only', canon: true },
    ]);
    expect(g.descriptions).toEqual(['plot only']);
  });

  it('tolerates missing optional fields (contentHash, plotHash, children, videoUrl)', () => {
    const g = buildGraphData([{ nodeId: 7, previousNodeId: 0 }]);
    expect(g.nodeIds).toEqual(['7']);
    expect(g.contentHashes).toEqual(['']);
    expect(g.plotHashes).toEqual(['']);
    expect(g.urls).toEqual(['']);
    expect(g.children).toEqual([[]]);
    expect(g.flags).toEqual([false]);
  });

  it('treats a non-array children value as []', () => {
    const g = buildGraphData([
      { nodeId: 1, previousNodeId: 0, children: null },
      { nodeId: 2, previousNodeId: 1, children: undefined },
    ]);
    expect(g.children).toEqual([[], []]);
  });

  it('undefined / empty input → the shared frozen EMPTY_GRAPH_DATA', () => {
    expect(buildGraphData(undefined)).toBe(EMPTY_GRAPH_DATA);
    expect(buildGraphData([])).toBe(EMPTY_GRAPH_DATA);
  });

  it('a node with previousNodeId 0 and no canon flag still maps (root need not be canon)', () => {
    const g = buildGraphData([{ nodeId: 1, previousNodeId: 0, videoUrl: 'x' }]);
    expect(g.previousNodes).toEqual(['0']);
    expect(g.flags).toEqual([false]);
    expect(g.canonChain).toEqual([]);
  });

  it('numeric-string vs number nodeId both stringify identically', () => {
    const g = buildGraphData([
      { nodeId: 1, previousNodeId: 0 },
      { nodeId: '2', previousNodeId: '1' },
    ]);
    expect(g.nodeIds).toEqual(['1', '2']);
    expect(g.previousNodes).toEqual(['0', '1']);
  });
});

describe('EMPTY_GRAPH_DATA', () => {
  it('is frozen and has every GraphData key as an empty array', () => {
    expect(Object.isFrozen(EMPTY_GRAPH_DATA)).toBe(true);
    for (const k of [
      'nodeIds',
      'contentHashes',
      'plotHashes',
      'urls',
      'descriptions',
      'previousNodes',
      'children',
      'flags',
      'canonChain',
    ] as const) {
      expect(EMPTY_GRAPH_DATA[k]).toEqual([]);
    }
  });
});
