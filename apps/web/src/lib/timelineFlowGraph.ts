/**
 * timelineFlowGraph — pure ReactFlow node/edge construction for the universe
 * timeline editor.
 *
 * Lifted verbatim from the "Convert saved nodes to timeline nodes"
 * effect in universe/$id.tsx (the scene-node + scene-edge half). The effect
 * keeps everything that needs the live component: the localStorage archive
 * guard, `getStoredEvents()`, the unsaved-draft merge, the trailing "add"
 * node, the pending-generation placeholder, `applySavedPositions`, and
 * attaching the per-node action callbacks. This module is just the
 * deterministic graphData → {nodes, edges} transform, so its edge cases
 * (bytes32-hash stripping, canon vs branch edge styling, the
 * segmentCount/childCount > 1 thresholds, the 50-char label truncation, the
 * archived-node skip) can be unit-tested without React.
 */
import { MarkerType, type Edge, type Node } from 'reactflow';
import {
  calculateTreeLayout,
  normalizeNodeId,
  type TreeLayoutConfig,
  type TreeLayoutResult,
} from '@/utils/treeLayout';
import { isBytes32Hash } from '@/utils/bytes32';
import type { GraphData } from '@/hooks/universeGraphData';
import type { TimelineNodeData } from '@/components/flow/TimelineNodes';

/** Layout knobs the editor passes to calculateTreeLayout for the main canvas. */
export const TIMELINE_LAYOUT_CONFIG: TreeLayoutConfig = {
  horizontalSpacing: 420,
  verticalSpacing: 320,
  startX: 100,
  startY: 100,
};

/** Node/edge accent palette; index 0 is the canon colour. */
export const TIMELINE_NODE_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6'];

export interface BuildSceneFlowGraphArgs {
  graphData: GraphData;
  /** Result of calculateTreeLayout(graphData.nodeIds, graphData.previousNodes, TIMELINE_LAYOUT_CONFIG). */
  layout: TreeLayoutResult;
  /** Soft-deleted node ids (as decimal strings) to skip. */
  archivedNodeIds: Set<string>;
  /** localStorage event store, keyed by decimal node id — provides resolved url/description/title/versions/trim. */
  localEvents: Record<string, any>;
  /** Value for `data.universeId` on every node. */
  universeId: string;
  /** Per-node segment count (localStorage-backed in the app; injected so this stays pure). */
  getSegmentCount?: (nodeId: number) => number;
  /** Override the accent palette (tests). */
  colors?: string[];
}

export interface SceneFlowGraph {
  nodes: Node<TimelineNodeData>[];
  edges: Edge[];
}

/** Convenience wrapper: run the standard layout then build the graph. */
export function buildTimelineFlowGraph(
  args: Omit<BuildSceneFlowGraphArgs, 'layout'>
): SceneFlowGraph {
  const layout = calculateTreeLayout(
    args.graphData.nodeIds,
    args.graphData.previousNodes,
    TIMELINE_LAYOUT_CONFIG
  );
  return buildSceneFlowGraph({ ...args, layout });
}

/**
 * The localStorage "archive everything" guard, lifted verbatim from the
 * "Convert saved nodes to timeline nodes" effect in universe/$id.tsx.
 *
 * `universe_archived_nodes_<id>` is a per-browser soft-delete list with no
 * restore UI. `buildSceneFlowGraph` silently skips every id in it. If that
 * list happens to cover *every* node the universe currently has (Select-All →
 * Delete, then reload — or a set left over from an earlier, larger timeline),
 * the canvas goes blank with no error and reads as data loss. When that
 * happens, ignore the list for this render so the real nodes come back.
 *
 * A *partial* archive list is honoured as-is — that is the intended
 * soft-delete behaviour, and also the mechanism behind "some nodes render
 * then disappear" while a timeline is still being built out.
 *
 * @returns the set to actually pass to `buildSceneFlowGraph`, plus whether
 *          the guard fired (the effect logs a console warning when it does).
 */
export function resolveArchivedNodeIds(args: {
  storedArchivedNodeIds: ReadonlySet<string>;
  allNodeIds: readonly (string | number | bigint)[];
}): { archivedNodeIds: Set<string>; wouldHideEveryNode: boolean } {
  const { storedArchivedNodeIds, allNodeIds } = args;
  const wouldHideEveryNode =
    storedArchivedNodeIds.size > 0 &&
    allNodeIds.length > 0 &&
    allNodeIds.every((n) => storedArchivedNodeIds.has(normalizeNodeId(n).toString()));
  return {
    archivedNodeIds: wouldHideEveryNode ? new Set<string>() : new Set(storedArchivedNodeIds),
    wouldHideEveryNode,
  };
}

export function buildSceneFlowGraph({
  graphData,
  layout,
  archivedNodeIds,
  localEvents,
  universeId,
  getSegmentCount,
  colors = TIMELINE_NODE_COLORS,
}: BuildSceneFlowGraphArgs): SceneFlowGraph {
  const nodes: Node<TimelineNodeData>[] = [];
  const edges: Edge[] = [];

  graphData.nodeIds.forEach((nodeIdStr, index) => {
    const nodeId = normalizeNodeId(nodeIdStr);

    // Skip archived (soft-deleted) nodes.
    if (archivedNodeIds.has(nodeId.toString()) || archivedNodeIds.has(String(nodeId))) return;

    // Prefer a locally-saved event (has a resolved url/description) over the
    // raw graphData value.
    const localEvent = localEvents[nodeId.toString()] || localEvents[String(nodeId)];

    const rawUrl = graphData.urls[index] || '';
    // `videoRemoved` is the editor's "Remove video" tombstone — without it the
    // saved URL would resurface on the very next rebuild.
    const url = localEvent?.videoRemoved
      ? ''
      : localEvent?.videoUrl ||
        (typeof rawUrl === 'string' && !isBytes32Hash(rawUrl) ? rawUrl : '');

    // description may arrive as a string or a {timestamp, description} object.
    const rawDesc = graphData.descriptions[index];
    const rawDescStr =
      rawDesc && typeof rawDesc === 'object' && 'description' in rawDesc
        ? String((rawDesc as any).description)
        : String(rawDesc || '');
    const description = localEvent?.description || (isBytes32Hash(rawDescStr) ? '' : rawDescStr);

    const previousNode = graphData.previousNodes[index] || '';
    const isCanon = graphData.flags[index] || false;

    // A user's canon toggle (persisted as `canonOverride` in the event store)
    // wins over the graph-derived value so it survives rebuilds and reloads.
    const isInCanonChain =
      typeof localEvent?.canonOverride === 'boolean'
        ? localEvent.canonOverride
        : !!graphData.canonChain &&
          graphData.canonChain.some((canonId: any) => normalizeNodeId(canonId) === nodeId);

    const position = layout.nodePositions.get(nodeId) || { x: 100, y: 100 };
    const color = isCanon ? colors[0] : colors[(index + 1) % colors.length];

    const displayLabel =
      localEvent?.title ||
      (description && description.length > 0 && description !== `Timeline event ${nodeId}`
        ? description.substring(0, 50) + (description.length > 50 ? '...' : '')
        : `Event ${nodeId}`);

    const childNodes = graphData.children[index];
    const childCount = Array.isArray(childNodes) ? childNodes.length : 0;
    const segmentCount = getSegmentCount ? getSegmentCount(nodeId) : 0;

    let videoVersions: any[] | undefined;
    let currentVersionIndex: number | undefined;
    if (localEvent?.videoVersions && localEvent.videoVersions.length > 0) {
      videoVersions = localEvent.videoVersions.map((v: any) => ({
        videoUrl: v.videoUrl,
        versionNumber: v.versionNumber,
        generatedAt: v.generatedAt,
        model: v.model,
      }));
      currentVersionIndex = localEvent.currentVersionIndex ?? -1;
    }

    nodes.push({
      // Saved layouts key on this prefix, so it keeps its old name.
      id: `blockchain-node-${nodeId}`,
      type: 'timelineEvent',
      position,
      data: {
        label: displayLabel,
        description: description || `Event ${nodeId}`,
        videoUrl: url,
        timelineColor: color,
        nodeType: 'scene',
        eventId: nodeId.toString(),
        blockchainNodeId: nodeId,
        displayName: nodeId.toString(),
        timelineId: `timeline-1`,
        universeId,
        isRoot: String(previousNode) === '0' || !previousNode,
        isInCanonChain,
        segmentCount: segmentCount > 1 ? segmentCount : undefined,
        childCount: childCount > 1 ? childCount : undefined,
        isSelected: false,
        videoVersions,
        currentVersionIndex,
        trimStart: localEvent?.trimStart,
        trimEnd: localEvent?.trimEnd,
      } as TimelineNodeData,
    });
  });

  graphData.nodeIds.forEach((nodeIdStr, index) => {
    const nodeId = normalizeNodeId(nodeIdStr);
    const previousNodeStr = graphData.previousNodes[index];
    if (!previousNodeStr || String(previousNodeStr) === '0') return;

    const previousNodeId = normalizeNodeId(previousNodeStr);
    const isCanonEdge = graphData.flags[index];
    const color = isCanonEdge ? colors[0] : colors[(index + 1) % colors.length];

    // A branch is a non-first child of a parent that has more than one child.
    const parentChildren = layout.nodesByParent.get(previousNodeId) || [];
    const isBranch = parentChildren.length > 1 && parentChildren.indexOf(nodeId) > 0;

    edges.push({
      id: `edge-${previousNodeId}-${nodeId}`,
      source: `blockchain-node-${previousNodeId}`,
      target: `blockchain-node-${nodeId}`,
      animated: true,
      label: isCanonEdge ? 'Canon' : isBranch ? 'Branch' : undefined,
      labelStyle: { fill: isCanonEdge ? '#eab308' : '#94a3b8', fontSize: 10, fontWeight: 600 },
      labelBgStyle: { fill: '#09090b', fillOpacity: 0.85 },
      labelBgPadding: [4, 2] as [number, number],
      labelBgBorderRadius: 4,
      style: { stroke: color, strokeWidth: isCanonEdge ? 3 : 2 },
      markerEnd: { type: MarkerType.ArrowClosed, color },
    });
  });

  return { nodes, edges };
}

export interface MergeDraftNodesArgs extends SceneFlowGraph {
  /** localStorage event store — a draft is an entry with a videoUrl and no saved id. */
  localEvents: Record<string, any>;
  /** Decimal-string ids of the nodes that are already saved. */
  savedNodeIds: Set<string>;
  universeId: string;
  /** `data.timelineId` for draft nodes — the editor passes `timeline-${id}`. */
  timelineId: string;
}

/**
 * Re-inject unsaved local drafts (a clip generated this session, placed on the
 * canvas by handleCreateEvent but not yet saved). Without this the
 * draft vanishes on the next graphData refetch — the original "clip
 * disappeared" bug. Drafts are appended in creation order, each chained off
 * its explicit `sourceNodeId` (mapped to `blockchain-node-<id>` when that
 * source is saved) or, failing that, the current tail of the graph.
 *
 * Pure: returns new arrays, never mutates the inputs. The caller attaches the
 * per-node action callbacks afterwards.
 */
export function mergeDraftNodes({
  nodes,
  edges,
  localEvents,
  savedNodeIds,
  universeId,
  timelineId,
}: MergeDraftNodesArgs): SceneFlowGraph {
  const outNodes = [...nodes];
  const outEdges = [...edges];

  const draftEntries = Object.entries(localEvents)
    .filter(
      ([eventId, ev]: [string, any]) =>
        !savedNodeIds.has(eventId) && (ev?.videoUrl || ev?.videoRemoved)
    )
    // `timestamp` moves whenever a scene's video changes; `createdAt` doesn't.
    .sort(
      ([, a]: [string, any], [, b]: [string, any]) =>
        (a.createdAt ?? a.timestamp ?? 0) - (b.createdAt ?? b.timestamp ?? 0)
    );

  let chainTailId: string | null = outNodes.length > 0 ? outNodes[outNodes.length - 1].id : null;
  let chainTailPosition =
    outNodes.length > 0 ? outNodes[outNodes.length - 1].position : { x: 100, y: 100 };

  for (const [eventId, ev] of draftEntries as [string, any][]) {
    const position = ev.position || { x: chainTailPosition.x + 420, y: chainTailPosition.y };

    outNodes.push({
      id: eventId,
      type: 'timelineEvent',
      position,
      data: {
        label: ev.title || 'Untitled scene',
        description: ev.description || '',
        videoUrl: ev.videoRemoved ? undefined : ev.videoUrl,
        timelineColor: '#a855f7',
        nodeType: 'scene',
        eventId,
        displayName: eventId,
        timelineId,
        universeId,
        isDraft: true,
        isInCanonChain: ev.canonOverride === true ? true : undefined,
        isSelected: false,
        // Trim in/out points — without these a draft node loses its trim (and
        // the "trimmed" badge / hover-loop bounds) on every graph rebuild.
        trimStart: ev.trimStart,
        trimEnd: ev.trimEnd,
      } as TimelineNodeData,
    });

    const explicitSourceId = ev.sourceNodeId
      ? savedNodeIds.has(String(ev.sourceNodeId))
        ? `blockchain-node-${normalizeNodeId(ev.sourceNodeId)}`
        : String(ev.sourceNodeId)
      : null;
    const edgeSource = explicitSourceId || chainTailId;

    if (edgeSource) {
      outEdges.push({
        id: `edge-${edgeSource}-${eventId}`,
        source: edgeSource,
        target: eventId,
        animated: true,
        style: { stroke: '#a855f7', strokeWidth: 2, strokeDasharray: '4,4' },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#a855f7' },
      });
    }

    chainTailId = eventId;
    chainTailPosition = position;
  }

  return { nodes: outNodes, edges: outEdges };
}

/**
 * Append the trailing dashed "add a scene" node (+ its connector) after the
 * last node in the graph. No-op on an empty graph. Pure.
 */
export const ADD_FINAL_NODE_ID = 'add-final';

export function appendAddFinalNode({ nodes, edges }: SceneFlowGraph): SceneFlowGraph {
  if (nodes.length === 0) return { nodes: [...nodes], edges: [...edges] };

  const lastNode = nodes[nodes.length - 1];
  const addNodeId = ADD_FINAL_NODE_ID;

  return {
    nodes: [
      ...nodes,
      {
        id: addNodeId,
        type: 'timelineEvent',
        position: { x: lastNode.position.x + 420, y: lastNode.position.y },
        data: { label: '', description: '', nodeType: 'add' } as TimelineNodeData,
      },
    ],
    edges: [
      ...edges,
      {
        id: `edge-${lastNode.id}-${addNodeId}`,
        source: lastNode.id,
        target: addNodeId,
        animated: true,
        style: { stroke: '#cbd5e1', strokeDasharray: '8,8' },
      },
    ],
  };
}

/**
 * Drop any existing "add" node (+ its connector) and re-append it after the
 * current last node. The "+" must always hang one slot off the chain's tail:
 * a stale position (e.g. a saved layout from before nodes were moved or
 * deleted) leaves a long, undeletable dashed edge across the canvas. Pure.
 */
export function reanchorAddFinalNode({ nodes, edges }: SceneFlowGraph): SceneFlowGraph {
  const rest = nodes.filter((n) => n.id !== ADD_FINAL_NODE_ID);
  const restEdges = edges.filter(
    (e) => e.source !== ADD_FINAL_NODE_ID && e.target !== ADD_FINAL_NODE_ID
  );
  // Anchor to the last real node, never to another (branch) "+" node.
  const tail = rest.findLast((n) => n.data?.nodeType !== 'add');
  if (!tail) return { nodes: rest, edges: restEdges };
  const anchored = appendAddFinalNode({ nodes: [tail], edges: [] });
  return { nodes: [...rest, ...anchored.nodes.slice(1)], edges: [...restEdges, ...anchored.edges] };
}

export const NEW_NODE_HORIZONTAL_SPACING = 420;
export const NEW_NODE_VERTICAL_SPACING = 320;

interface XY {
  x: number;
  y: number;
}

/**
 * Where a newly added node — and the trailing "+" node after it — should sit.
 * A branch stacks below the source's existing children; a linear addition goes
 * one column right of the source (or of the last scene); an empty canvas starts
 * at (100, 100). Pure; shared by the real create path and the placeholder shown
 * while the create panel is open so the two never disagree.
 */
export function getNewNodePosition({
  additionType,
  source,
  reference,
  sourceChildCount,
}: {
  additionType: 'after' | 'branch';
  source: { position: XY } | null;
  reference: { position: XY } | null;
  sourceChildCount: number;
}): { event: XY; add: XY } {
  const h = NEW_NODE_HORIZONTAL_SPACING;
  if (additionType === 'branch' && source) {
    const y = source.position.y + sourceChildCount * NEW_NODE_VERTICAL_SPACING;
    return { event: { x: source.position.x + h, y }, add: { x: source.position.x + h * 2, y } };
  }
  if (reference) {
    const { x, y } = reference.position;
    return { event: { x: x + h, y }, add: { x: x + h * 2, y } };
  }
  return { event: { x: 100, y: 100 }, add: { x: 100 + h, y: 100 } };
}
