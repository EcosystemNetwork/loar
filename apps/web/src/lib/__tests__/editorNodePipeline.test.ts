/**
 * End-to-end regression tests for the universe editor's node-build pipeline:
 * buildGraphData() → resolveArchivedNodeIds() → buildSceneFlowGraph() →
 * mergeDraftNodes() → appendAddFinalNode() — the exact chain run by
 * universe/$id.tsx's node-build effect.
 *
 * The individual stages are each unit-tested in universeGraphData.test.ts and
 * timelineFlowGraph.test.ts. This file exists because the "editor nodes
 * disappear" bug has recurred several times, each time at the SEAM between two
 * otherwise-correct stages, so the stages could drift even though each passed its own
 * tests. Running the real chain end-to-end, with combinations of localStorage archive lists + unsaved drafts, is the
 * only way to catch that class of bug.
 */
import { describe, expect, it } from 'vitest';
import { buildGraphData } from '@/hooks/universeGraphData';
import {
  appendAddFinalNode,
  buildSceneFlowGraph,
  mergeDraftNodes,
  resolveArchivedNodeIds,
} from '@/lib/timelineFlowGraph';
import { calculateTreeLayout } from '@/utils/treeLayout';
import { TIMELINE_LAYOUT_CONFIG } from '@/lib/timelineFlowGraph';

/** Run the exact chain the editor effect runs, given raw inputs. */
function runPipeline(args: {
  nodes?: readonly any[];
  storedArchivedNodeIds?: ReadonlySet<string>;
  localEvents?: Record<string, any>;
  universeId?: string;
}) {
  const graphData = buildGraphData(args.nodes);

  const { archivedNodeIds, wouldHideEveryNode } = resolveArchivedNodeIds({
    storedArchivedNodeIds: args.storedArchivedNodeIds ?? new Set(),
    allNodeIds: graphData.nodeIds,
  });

  const layout = calculateTreeLayout(
    graphData.nodeIds,
    graphData.previousNodes,
    TIMELINE_LAYOUT_CONFIG
  );

  const scene = buildSceneFlowGraph({
    graphData,
    layout,
    archivedNodeIds,
    localEvents: args.localEvents ?? {},
    universeId: args.universeId ?? 'uni-1',
  });

  const savedNodeIds = new Set(graphData.nodeIds.map((n) => String(n)));
  const withDrafts = mergeDraftNodes({
    nodes: scene.nodes,
    edges: scene.edges,
    localEvents: args.localEvents ?? {},
    savedNodeIds,
    universeId: args.universeId ?? 'uni-1',
    timelineId: 'timeline-uni-1',
  });

  const final = appendAddFinalNode(withDrafts);

  return { graphData, wouldHideEveryNode, ...final };
}

/** A linear 3-node timeline: 1 ← 2 ← 3. */
const THREE_NODES = [
  { nodeId: 1, previousNodeId: 0, children: [2], videoUrl: 'https://x/1.mp4', canon: true },
  { nodeId: 2, previousNodeId: 1, children: [3], videoUrl: 'https://x/2.mp4', canon: false },
  { nodeId: 3, previousNodeId: 2, children: [], videoUrl: 'https://x/3.mp4', canon: false },
];

describe('editor node pipeline — plain graphs render every node', () => {
  it('3 nodes in → 3 scene nodes + 1 add-final node out, none dropped', () => {
    const { nodes } = runPipeline({
      nodes: THREE_NODES,
    });
    expect(nodes.map((n) => n.id)).toEqual([
      'blockchain-node-1',
      'blockchain-node-2',
      'blockchain-node-3',
      'add-final',
    ]);
  });
});

describe('editor node pipeline — archive-list guard survives the full chain', () => {
  it('a partial archive list correctly hides just those nodes', () => {
    const { nodes } = runPipeline({
      nodes: THREE_NODES,
      storedArchivedNodeIds: new Set(['2']),
    });
    expect(nodes.map((n) => n.id)).toEqual(['blockchain-node-1', 'blockchain-node-3', 'add-final']);
  });

  it('an archive list covering every surviving node is ignored end-to-end (Select-All -> Delete -> reload)', () => {
    const { nodes, wouldHideEveryNode } = runPipeline({
      nodes: THREE_NODES,
      storedArchivedNodeIds: new Set(['1', '2', '3']),
    });
    expect(wouldHideEveryNode).toBe(true);
    expect(nodes.map((n) => n.id)).toEqual([
      'blockchain-node-1',
      'blockchain-node-2',
      'blockchain-node-3',
      'add-final',
    ]);
  });

  it('stale archive list from a LARGER prior timeline (ids that no longer exist) does not block real nodes', () => {
    // e.g. nodes 4 and 5 were archived and later hard-pruned server-side;
    // the leftover browser localStorage entry must not affect 1-3 today.
    const { nodes } = runPipeline({
      nodes: THREE_NODES,
      storedArchivedNodeIds: new Set(['4', '5']),
    });
    expect(nodes.map((n) => n.id)).toEqual([
      'blockchain-node-1',
      'blockchain-node-2',
      'blockchain-node-3',
      'add-final',
    ]);
  });
});

describe('editor node pipeline — unsaved drafts never vanish across a rebuild', () => {
  it('a draft generated this session (no saved id yet) survives the rebuild alongside saved nodes', () => {
    const { nodes } = runPipeline({
      nodes: THREE_NODES,
      localEvents: {
        'draft-1': {
          videoUrl: 'https://x/draft.mp4',
          title: 'Fresh clip',
          timestamp: Date.now(),
          sourceNodeId: 3,
        },
      },
    });
    expect(nodes.map((n) => n.id)).toEqual([
      'blockchain-node-1',
      'blockchain-node-2',
      'blockchain-node-3',
      'draft-1',
      'add-final',
    ]);
  });

  it('a draft survives even when its source node was archived out of the render', () => {
    const { nodes } = runPipeline({
      nodes: THREE_NODES,
      storedArchivedNodeIds: new Set(['3']),
      localEvents: {
        'draft-1': {
          videoUrl: 'https://x/draft.mp4',
          timestamp: Date.now(),
        },
      },
    });
    // Draft chains off the current tail (node 2, since 3 was archived), not lost.
    expect(nodes.map((n) => n.id)).toContain('draft-1');
    expect(nodes.map((n) => n.id)).not.toContain('blockchain-node-3');
  });

  it('a localEvents entry that IS saved is treated as saved metadata, not re-added as a duplicate draft node', () => {
    const { nodes } = runPipeline({
      nodes: THREE_NODES,
      localEvents: {
        '2': { videoUrl: 'https://x/2-local-override.mp4', title: 'Locally edited title' },
      },
    });
    expect(nodes.map((n) => n.id)).toEqual([
      'blockchain-node-1',
      'blockchain-node-2',
      'blockchain-node-3',
      'add-final',
    ]);
    const node2 = nodes.find((n) => n.id === 'blockchain-node-2')!;
    expect(node2.data.label).toBe('Locally edited title');
  });
});

describe('editor node pipeline — empty and single-node universes', () => {
  it('a brand-new universe with zero nodes yields an empty node list (no add-final without a base)', () => {
    const { nodes } = runPipeline({ nodes: [] });
    expect(nodes).toEqual([]);
  });

  it('a single-node universe still gets its add-final connector', () => {
    const { nodes } = runPipeline({
      nodes: [
        { nodeId: 1, previousNodeId: 0, children: [], videoUrl: 'https://x/1.mp4', canon: true },
      ],
    });
    expect(nodes.map((n) => n.id)).toEqual(['blockchain-node-1', 'add-final']);
  });
});
