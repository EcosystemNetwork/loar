/**
 * Episode rail for universe Watch / Profile.
 *
 * Curated Firestore episodes are the viewer-facing catalog (home "New
 * Episodes" reads the same docs). On-chain universes such as Orange Pills
 * were minted with zero Ponder nodes — their clips live in Firestore — so
 * the rail must render those episodes even when the indexer has nothing to
 * join. Standalone timeline nodes that no episode claims are still appended.
 */

export interface WatchFsEpisode {
  id: string;
  title?: string;
  description?: string;
  isCanon?: boolean;
  clips?: Array<{ nodeId?: string; videoUrl?: string; label?: string }>;
  clipCount?: number;
  thumbnailUrl?: string | null;
  sourceNodeId?: string;
  sourceNodeIds?: string[];
  sourceCreator?: string | null;
  style?: 'realistic' | 'animated';
  episodeNumber?: number;
}

export interface WatchTimelineNode {
  id: string;
  universeAddress: string;
  nodeId: number;
  previousNodeId: number;
  creator: string;
  createdAt: number;
}

export interface WatchNodeContent {
  id: string;
  videoLink?: string;
  plot?: string;
}

export interface WatchOffChainNode {
  id: string;
  nodeId: number;
  previousNodeId?: number;
  creator?: string;
  videoUrl?: string;
  plot?: string;
  title?: string;
}

export interface WatchRailItem extends WatchTimelineNode {
  videoLink?: string;
  plot?: string;
  thumbnailUrl?: string;
  fsEpisodeId?: string;
  fsTitle?: string;
  fsDescription?: string;
  fsIsCanon?: boolean;
  fsClipCount?: number;
  fsStyle?: 'realistic' | 'animated';
  episodeNumber?: number;
}

function claimedNodeIds(ep: WatchFsEpisode): string[] {
  const ids = new Set<string>();
  for (const id of ep.sourceNodeIds || []) if (id) ids.add(String(id));
  for (const clip of ep.clips || []) if (clip?.nodeId) ids.add(String(clip.nodeId));
  if (ep.sourceNodeId) ids.add(String(ep.sourceNodeId));
  return [...ids];
}

function numericNodeId(ep: WatchFsEpisode, fallback: number): number {
  const raw = ep.sourceNodeId ?? ep.clips?.find((c) => c.nodeId)?.nodeId;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function stylePriority(item: WatchRailItem): number {
  return item.fsStyle === 'animated' ? 0 : 1;
}

export function buildWatchEpisodes(args: {
  universeId: string;
  fsEpisodes: WatchFsEpisode[] | undefined;
  nodes?: WatchTimelineNode[] | undefined;
  nodeContents?: WatchNodeContent[] | undefined;
  offChainNodes?: WatchOffChainNode[] | undefined;
}): WatchRailItem[] {
  const claimed = new Set<string>();
  const fromFs: WatchRailItem[] = (args.fsEpisodes ?? []).map((ep, index) => {
    for (const id of claimedNodeIds(ep)) claimed.add(id);
    const clip = ep.clips?.find((c) => c.videoUrl);
    return {
      id: ep.id,
      universeAddress: args.universeId,
      nodeId: numericNodeId(ep, index + 1),
      previousNodeId: 0,
      creator: ep.sourceCreator ?? '',
      createdAt: 0,
      videoLink: clip?.videoUrl,
      plot: ep.description,
      thumbnailUrl: ep.thumbnailUrl || undefined,
      fsEpisodeId: ep.id,
      fsTitle: ep.title,
      fsDescription: ep.description,
      fsIsCanon: ep.isCanon,
      fsClipCount: ep.clipCount ?? ep.clips?.length ?? Math.max(claimedNodeIds(ep).length, 1),
      fsStyle: ep.style,
      episodeNumber: ep.episodeNumber,
    };
  });

  const standalone: WatchRailItem[] = [];

  if (args.nodes) {
    const contentMap = new Map<string, WatchNodeContent>();
    for (const content of args.nodeContents || []) contentMap.set(content.id, content);
    for (const node of args.nodes) {
      if (claimed.has(String(node.nodeId))) continue;
      const content = contentMap.get(`${node.universeAddress.toLowerCase()}:${node.nodeId}`);
      if (!content?.videoLink && !content?.plot) continue;
      standalone.push({
        ...node,
        videoLink: content?.videoLink,
        plot: content?.plot,
        fsClipCount: 1,
      });
    }
  }

  for (const node of args.offChainNodes || []) {
    if (claimed.has(String(node.nodeId))) continue;
    if (!node.videoUrl && !node.plot) continue;
    standalone.push({
      id: `${args.universeId}:${node.nodeId}`,
      universeAddress: args.universeId,
      nodeId: node.nodeId,
      previousNodeId: node.previousNodeId ?? 0,
      creator: node.creator ?? '',
      createdAt: 0,
      videoLink: node.videoUrl,
      plot: node.plot,
      fsTitle: node.title,
      fsClipCount: 1,
    });
  }

  return [...fromFs, ...standalone].sort(
    (a, b) => stylePriority(a) - stylePriority(b) || b.nodeId - a.nodeId
  );
}

/** Episode number first, then chain order; unnumbered episodes go last. */
function byEpisodeNumber(a: WatchRailItem, b: WatchRailItem): number {
  const an = a.episodeNumber ?? Number.MAX_SAFE_INTEGER;
  const bn = b.episodeNumber ?? Number.MAX_SAFE_INTEGER;
  if (an !== bn) return an - bn;
  return a.nodeId - b.nodeId;
}

/**
 * Viewing order for the Episodes rail: the animated lane first (when a
 * universe splits by style), then by episode number. Curated episodes often
 * have no source node, so nodeId alone is just their position in the API
 * response and put "Ep 8" under the EP 01 label.
 */
export function railOrder(episodes: WatchRailItem[]): WatchRailItem[] {
  return [...episodes].sort((a, b) => stylePriority(a) - stylePriority(b) || byEpisodeNumber(a, b));
}

/** Oldest curated episode, used by "Start watching". */
export function startEpisode(episodes: WatchRailItem[]): WatchRailItem | undefined {
  const curated = episodes.filter((ep) => ep.fsEpisodeId);
  const pool = curated.length > 0 ? curated : episodes;
  if (pool.length === 0) return undefined;
  return [...pool].sort(byEpisodeNumber)[0];
}
