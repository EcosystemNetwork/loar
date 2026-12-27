/** Maps saved timeline nodes to the parallel arrays the canvas and player read. */

export interface GraphData {
  nodeIds: readonly (string | number | bigint)[];
  contentHashes: readonly string[];
  plotHashes: readonly string[];
  urls: readonly string[];
  descriptions: readonly string[];
  previousNodes: readonly (string | number | bigint)[];
  children: readonly (string | number | bigint)[][];
  flags: readonly boolean[];
  canonChain: readonly (string | number | bigint)[];
}

// Frozen so a consumer that accidentally mutates `graphData.*` (all current
// callers only read: forEach/map/filter/every/some/spread) fails loudly in
// dev instead of corrupting the shared empty across renders.
export const EMPTY_GRAPH_DATA: GraphData = Object.freeze({
  nodeIds: Object.freeze([]),
  contentHashes: Object.freeze([]),
  plotHashes: Object.freeze([]),
  urls: Object.freeze([]),
  descriptions: Object.freeze([]),
  previousNodes: Object.freeze([]),
  children: Object.freeze([]),
  flags: Object.freeze([]),
  canonChain: Object.freeze([]),
}) as GraphData;

export function buildGraphData(nodes: readonly any[] | undefined): GraphData {
  if (!nodes || nodes.length === 0) return EMPTY_GRAPH_DATA;

  return {
    nodeIds: nodes.map((n) => String(n.nodeId)),
    contentHashes: nodes.map((n) => String(n.contentHash || '')),
    plotHashes: nodes.map((n) => String(n.plotHash || '')),
    urls: nodes.map((n) => String(n.videoUrl || '')),
    descriptions: nodes.map((n) => String(n.title || n.plot || '')),
    previousNodes: nodes.map((n) => String(n.previousNodeId || 0)),
    children: nodes.map((n) =>
      Array.isArray(n.children) ? (n.children as number[]).map((c) => String(c)) : []
    ),
    flags: nodes.map((n) => Boolean(n.canon)),
    canonChain: nodes.filter((n) => n.canon).map((n) => String(n.nodeId)),
  };
}
