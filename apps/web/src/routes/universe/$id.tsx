/**
 * Universe Timeline Editor Route
 *
 * Main workspace for a single narrative universe. Renders a ReactFlow-based
 * timeline graph where users can view, create, and branch narrative events.
 * Integrates AI video/image generation, character management, blockchain
 * contract interactions, and governance sidebar.
 */

import {
  createFileRoute,
  Link,
  Outlet,
  useNavigate,
  useParams,
  useRouterState,
} from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import {
  Home,
  Upload,
  Link2,
  Video,
  X,
  Music,
  Trash2,
  Copy,
  CheckSquare,
  Search,
  Maximize2,
  Minimize2,
  LayoutGrid,
  ZoomIn,
  ZoomOut,
  Locate,
  Undo2,
  Redo2,
  Keyboard,
  Play,
  Waves,
  Megaphone,
  Settings,
  Eye,
  EyeOff,
  Map,
  List,
  Layers,
  RefreshCw,
  History,
  Hand,
  MousePointer2,
  Film,
  Scissors,
  Pencil,
  ExternalLink,
  Mic,
  Plus,
  Wand2,
} from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { MusicGenerationPanel } from '@/components/MusicGenerationPanel';
import { resolveIpfsUrl as resolveMediaUrl, resolveIpfsUrlAsync } from '@/utils/ipfs-url';
import { runIpfsNodeDiagnostics, registerIpfsDiagRerun } from '@/utils/ipfsDiagnostics';
import { isBytes32Hash } from '@/utils/bytes32';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import ReactFlow, {
  Background,
  MiniMap,
  useNodesState,
  useEdgesState,
  ReactFlowProvider,
  Panel,
  MarkerType,
  addEdge,
  useOnSelectionChange,
  useReactFlow,
  useStore,
  SelectionMode,
  type Node,
  type Edge,
  type Connection,
  type OnSelectionChangeParams,
} from 'reactflow';
/** Live zoom % — subscribes to the viewport itself so panning/zooming only re-renders this label. */
function ZoomPercent() {
  const zoom = useStore((st) => st.transform[2]);
  return <>{Math.round(zoom * 100)}%</>;
}

type MiniMapNodeProps = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  borderRadius: number;
  className: string;
  color: string;
  shapeRendering: string;
  strokeColor: string;
  strokeWidth: number;
  selected?: boolean;
  style?: React.CSSProperties;
  onClick?: (event: React.MouseEvent, id: string) => void;
};
import 'reactflow/dist/style.css';
import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { TimelineEventNode } from '@/components/flow/TimelineNodes';
import { trpcClient } from '@/utils/trpc';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useChainId } from 'wagmi';
import { useWriteContract } from '@/hooks/useCircleWrite';
import type { TimelineNodeData } from '@/components/flow/TimelineNodes';
import { UniverseSidebar } from '@/components/UniverseSidebar';
import { useIsUniverseAdmin } from '@/hooks/useIsUniverseAdmin';
import { FlowCreationPanel } from '@/components/FlowCreationPanel';
import { GovernanceSidebar } from '@/components/GovernanceSidebar';
import { GenerationsPanel } from '@/components/GenerationsPanel';
import { AudioToolbar, type SelectedClip } from '@/components/AudioToolbar';
import { calculateTreeLayout, normalizeNodeId } from '@/utils/treeLayout';
import { nextSceneEventId } from '@/lib/sceneEventId';
import {
  buildSceneFlowGraph,
  mergeDraftNodes,
  getNewNodePosition,
  appendAddFinalNode,
  reanchorAddFinalNode,
  ADD_FINAL_NODE_ID,
  resolveArchivedNodeIds,
  TIMELINE_LAYOUT_CONFIG,
} from '@/lib/timelineFlowGraph';
import { useVideoGeneration, type StatusMessage } from '@/hooks/useVideoGeneration';
import { useCharacterGeneration } from '@/hooks/useCharacterGeneration';
import { CastStrip } from '@/components/characters/CastStrip';
import { useContractSave } from '@/hooks/useContractSave';
import { useUniverseBlockchain } from '@/hooks/useUniverseBlockchain';
import { useSwapNodes } from '@/hooks/useTimeline';
import { isAddressLikeUniverseId } from '@/lib/utils';
import { toast } from 'sonner';
import { TokenGateGuard } from '@/components/governance/TokenGateGuard';
import { PrivateSection } from '@/components/private/PrivateSection';
import { SceneControlsPanel } from '@/components/flow/SceneControlsPanel';
import { CastManager } from '@/components/flow/CastManager';
import { MotionBrush } from '@/components/flow/MotionBrush';
import type { SceneControls } from '@/components/flow/TimelineNodes';
import { SelectionPlayer, type SelectionVideo } from '@/components/player/SelectionPlayer';
import { NodeOutlinePanel } from '@/components/flow/NodeOutlinePanel';
import { VoiceDirectorPanel } from '@/components/voice-director/VoiceDirectorPanel';
import { NodeFilterBar } from '@/components/flow/NodeFilterBar';
import { BulkOperationsToolbar } from '@/components/flow/BulkOperationsToolbar';
import { NodeContextMenu } from '@/components/flow/NodeContextMenu';
import { ShortcutsHelpDialog } from '@/components/flow/ShortcutsHelpDialog';
import { SceneToolsPanel, type SceneToolResult } from '@/components/flow/SceneToolsPanel';
import { CommandPalette } from '@/components/flow/CommandPalette';
import { buildPageCommands, type EditorCommand } from '@/lib/editorCommands';
import { replaceSceneVideo } from '@/lib/sceneVersions';
import { NodeArcOverlay } from '@/components/flow/NodeArcOverlay';
import { NodeCountChip } from '@/components/flow/NodeCountChip';
import { EpisodeBuilder } from '@/components/episodes/EpisodeBuilder';
import { EpisodeList } from '@/components/episodes/EpisodeList';
import { ScriptToEpisode } from '@/components/episodes/ScriptToEpisode';
import { useIsMobile } from '@/hooks/useBreakpoint';
import { useNodeArcs } from '@/hooks/useNodeArcs';
import { useGraphLayout } from '@/hooks/useGraphLayout';
import { useUniverseEvents } from '@/hooks/useUniverseEvents';
import { useUndoRedo } from '@/hooks/useUndoRedo';
import { useNodeFilter } from '@/hooks/useNodeFilter';
import type { ContextMenuState } from '@/components/flow/types';
import { getSceneNodes } from '@/components/flow/types';
import {
  applyNativeSelection,
  canSwapOnChain,
  isSelectableScene,
  nodeDisplayTitle,
  selectedVideoScenesInFlowOrder,
} from '@/components/flow/selection';
import { VideoTrimmer } from '@/components/segments/VideoTrimmer';
import type { VideoSegment } from '@/types/segments';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';

/** Id of the transient placeholder node shown while the create panel is open. */
const GHOST_NODE_ID = 'add-ghost';

// Custom MiniMap node — shape varies by node type
function MiniMapNode({
  id,
  x,
  y,
  width,
  height,
  color,
  strokeColor,
  strokeWidth,
  selected,
  style,
  onClick,
}: MiniMapNodeProps) {
  const nodeData = useStore((s) => {
    const node = s.nodeInternals.get(id);
    return node?.data as TimelineNodeData | undefined;
  });

  const handleClick = (e: React.MouseEvent) => {
    onClick?.(e, id);
  };

  // Root nodes → circle
  if (nodeData?.isRoot) {
    const cx = x + width / 2;
    const cy = y + height / 2;
    const r = Math.min(width, height) / 2;
    return (
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill={color}
        stroke={strokeColor}
        strokeWidth={strokeWidth}
        style={{ ...style, cursor: 'pointer' }}
        onClick={handleClick}
        className={selected ? 'react-flow__minimap-node selected' : 'react-flow__minimap-node'}
      />
    );
  }

  // Branch nodes → diamond (rotated rect)
  if (nodeData?.nodeType === 'branch') {
    const cx = x + width / 2;
    const cy = y + height / 2;
    const size = Math.min(width, height) * 0.7;
    return (
      <rect
        x={cx - size / 2}
        y={cy - size / 2}
        width={size}
        height={size}
        rx={1}
        fill={color}
        stroke={strokeColor}
        strokeWidth={strokeWidth}
        transform={`rotate(45, ${cx}, ${cy})`}
        style={{ ...style, cursor: 'pointer' }}
        onClick={handleClick}
        className={selected ? 'react-flow__minimap-node selected' : 'react-flow__minimap-node'}
      />
    );
  }

  // Add nodes → small circle (dot)
  if (nodeData?.nodeType === 'add') {
    const cx = x + width / 2;
    const cy = y + height / 2;
    return (
      <circle
        cx={cx}
        cy={cy}
        r={Math.min(width, height) * 0.3}
        fill={color}
        stroke="none"
        style={{ ...style, cursor: 'pointer', opacity: 0.5 }}
        onClick={handleClick}
        className="react-flow__minimap-node"
      />
    );
  }

  // Default scene nodes → rounded rectangle
  return (
    <rect
      x={x}
      y={y}
      width={width}
      height={height}
      rx={3}
      fill={color}
      stroke={strokeColor}
      strokeWidth={strokeWidth}
      style={{ ...style, cursor: 'pointer' }}
      onClick={handleClick}
      className={selected ? 'react-flow__minimap-node selected' : 'react-flow__minimap-node'}
    />
  );
}

// Register custom node types
const nodeTypes = {
  timelineEvent: TimelineEventNode,
};

/**
 * A `<video>` whose `src` is resolved through the async gateway path
 * (`resolveIpfsUrlAsync`) instead of a raw/sync-resolved URL — same
 * reasoning as the "Change Video" dialog's main preview (see the
 * `editVideoPreviewResolved` effect below): a rotted dedicated-gateway URL
 * must not leave the thumbnail blank. Used for the version-history
 * thumbnails, which (unlike the main preview) render a whole list at once
 * and so can't share one single piece of state.
 */
function ResolvedThumbnailVideo({
  url,
  className,
}: {
  url: string | null | undefined;
  className?: string;
}) {
  const [resolved, setResolved] = useState<string>(() => (url ? resolveMediaUrl(url) : ''));

  useEffect(() => {
    if (!url) {
      setResolved('');
      return;
    }
    let cancelled = false;
    setResolved(resolveMediaUrl(url) || url);
    resolveIpfsUrlAsync(url)
      .then((best) => {
        if (!cancelled && best) setResolved(best);
      })
      .catch(() => {
        /* keep the sync pick already set above */
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (!resolved) return null;
  return <video src={resolved} className={className} muted preload="metadata" />;
}

function UniverseTimelineEditorInner() {
  const { id } = useParams({ from: '/universe/$id' });
  const navigate = useNavigate();
  const chainId = useChainId();
  const { generationEnabled } = useFeatureFlags();

  // Timeline flow state
  const [nodes, setNodes, onNodesChangeBase] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  // The transient "Generating…" placeholder node currently on the canvas, if
  // any. A node is required to represent every in-flight video generation —
  // see the isGeneratingVideo effect below, which plants it the moment
  // generation starts and clears it once the job settles. Kept as a ref (not
  // just its id) so the graph-rebuild effect further down can re-inject it —
  // that effect replaces `nodes` wholesale from graphData/localStorage and
  // would otherwise wipe the placeholder mid-generation.
  const pendingVideoNodeRef = useRef<Node<TimelineNodeData> | null>(null);

  // Fingerprint of the last node set the graph-rebuild effect below fit the
  // view for. `graphData` (and `applySavedPositions`, whose identity flips
  // on every layout-cache update) recompute — and thus re-run that effect —
  // far more often than the actual set of nodes changes: a media-override
  // refetch, a position autosave, a background contract refetch after any
  // save. Without this guard every one of those replays the 300ms animated
  // fitView, which reads as the whole graph "spawning in" repeatedly even
  // though nothing visible changed. Only re-fit when nodes were genuinely
  // added/removed (or on the first successful load).
  const lastFitSignatureRef = useRef<string | null>(null);

  // Id of a node that just finished a video upload/generation and should keep
  // the viewport hovering over it. Set by handleCreateEvent right before the
  // node lands in state; consumed (and cleared) by the graph-rebuild effect
  // below the next time it re-fits — so that re-fit centers on this node
  // instead of zooming out to fit the whole graph.
  const focusNodeIdRef = useRef<string | null>(null);

  // The graph is rebuilt from blockchain data + a tree-layout algorithm on
  // every load, which would otherwise discard any manual rearrangement.
  const { applySavedPositions, savePosition } = useGraphLayout(id, 'universe');
  const [selectedNode, setSelectedNode] = useState<Node<TimelineNodeData> | null>(null);
  const [eventCounter, setEventCounter] = useState(1);

  // Timeline parameters
  const [timelineTitle, setTimelineTitle] = useState('Universe Timeline');
  const [timelineDescription, setTimelineDescription] = useState(
    'Blockchain-powered narrative timeline'
  );
  const [selectedEventTitle, setSelectedEventTitle] = useState('');
  const [selectedEventDescription, setSelectedEventDescription] = useState('');

  // Video generation dialog state
  const [showVideoDialog, setShowVideoDialog] = useState(false);
  const [videoTitle, setVideoTitle] = useState('');
  const [videoDescription, setVideoDescription] = useState('');
  const [sourceNodeId, setSourceNodeId] = useState<string | null>(null);
  const [additionType, setAdditionType] = useState<'after' | 'branch'>('after');
  const [selectedVideoModel, setSelectedVideoModel] = useState<
    | 'fal-veo3'
    | 'fal-kling'
    | 'fal-wan25'
    | 'fal-sora'
    | 'seedance'
    | 'seedance-fast'
    | 'veo-31-preview-google'
    | 'veo-31-fast-preview-google'
    | 'veo-31-lite-preview-google'
    | 'veo-30-google'
    | 'veo-30-fast-google'
  >('veo-31-fast-preview-google'); // default to a model with server credit — see FlowCreationPanel's comingSoonVideoModels
  const [selectedVideoDuration, setSelectedVideoDuration] = useState<number>(8);
  const [negativePrompt, setNegativePrompt] = useState('');
  const [videoPrompt, setVideoPrompt] = useState('');
  const [videoRatio, setVideoRatio] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [imageFormat, setImageFormat] = useState<
    'landscape_16_9' | 'portrait_16_9' | 'landscape_4_3' | 'portrait_4_3'
  >('landscape_16_9');
  const [selectedImageModel, setSelectedImageModel] = useState<string>(''); // '' = auto

  // Status message for sidebar
  const [statusMessage, setStatusMessage] = useState<StatusMessage | null>(null);

  // Image generation state
  const [generatedImageUrl, setGeneratedImageUrl] = useState<string | null>(null);
  const [generatedVideoUrl, setGeneratedVideoUrl] = useState<string | null>(null);
  const [showVideoStep, setShowVideoStep] = useState(false);

  // Character selection state
  const [selectedCharacters, setSelectedCharacters] = useState<string[]>([]);
  const [showCharacterSelector, setShowCharacterSelector] = useState(false);
  const [showCharacterGenerator, setShowCharacterGenerator] = useState(false);
  const [characterName, setCharacterName] = useState('');
  const [characterDescription, setCharacterDescription] = useState('');
  const [characterStyle, setCharacterStyle] = useState<
    'cute' | 'realistic' | 'anime' | 'fantasy' | 'cyberpunk'
  >('cute');
  const [isGeneratingCharacter, setIsGeneratingCharacter] = useState(false);
  const [generatedCharacter, setGeneratedCharacter] = useState<{
    name: string;
    description: string;
    style: string;
    imageUrl: string;
    characterId?: string;
  } | null>(null);

  // Image-to-video character selection (1-2 max)
  const [selectedImageCharacters, setSelectedImageCharacters] = useState<string[]>([]);

  // Generations panel state
  const [showGenerationsPanel, setShowGenerationsPanel] = useState(false);

  // Music Studio panel state
  const [showMusicStudio, setShowMusicStudio] = useState(false);

  // File upload state
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  // Edit video dialog state
  const [editVideoDialogOpen, setEditVideoDialogOpen] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [editVideoUrl, setEditVideoUrl] = useState('');
  const [editVideoFile, setEditVideoFile] = useState<File | null>(null);
  const [editVideoPreview, setEditVideoPreview] = useState<string | null>(null);
  // The dialog's <video> used the *sync* resolver, which rewrites a dead
  // dedicated `.mypinata.cloud` gateway to a public one that can 429/stall
  // for minutes — so the preview stayed blank even though the node's own
  // thumbnail (which uses resolveIpfsUrlAsync → our /api/ipfs/resolve, a
  // warm server-signed 206) played fine. Resolve the preview through the
  // same async path here; fall back to the sync pick until it lands.
  const [editVideoPreviewResolved, setEditVideoPreviewResolved] = useState<string | null>(null);
  const [isUploadingEditVideo, setIsUploadingEditVideo] = useState(false);
  const editFileInputRef = useRef<HTMLInputElement>(null);
  const [showTrimPanel, setShowTrimPanel] = useState(false);

  // Regeneration state
  const [regeneratingEventId, setRegeneratingEventId] = useState<string | null>(null);

  // Contract integration state
  const [isSavingToContract, setIsSavingToContract] = useState(false);
  const [contractSaved, setContractSaved] = useState(false);

  // Governance state
  const [showGovernanceSidebar, setShowGovernanceSidebar] = useState(false);

  // Creator's Room state
  const [showCreatorsRoom, setShowCreatorsRoom] = useState(false);

  // Scene Controls state (Node Editor Expansion v1)
  const [showCastManager, setShowCastManager] = useState(false);
  const [showMotionBrush, setShowMotionBrush] = useState(false);
  const [selectedNodeControls, setSelectedNodeControls] = useState<SceneControls>({});
  const [isSavingControls, setIsSavingControls] = useState(false);

  // Canvas tool mode: 'hand' = pan on drag, 'select' = drag-to-select rectangle
  const [canvasTool, setCanvasTool] = useState<'hand' | 'select'>('hand');

  // True while a rubber-band selection drag is in progress. Selection change
  // events fire on every frame the drag rectangle crosses a node, which would
  // otherwise mount/unmount the bulk toolbar (and replay its enter animation)
  // repeatedly mid-drag. Gate the toolbar on this so it only appears once the
  // drag settles, on mouse-up.
  const [isRubberBandSelecting, setIsRubberBandSelecting] = useState(false);

  // Multi-select state
  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
  // Generic confirm dialog — replaces window.confirm() so destructive actions
  // (bulk delete, delete-from-dialog) get a themed, non-blocking prompt.
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    description: string;
    confirmLabel?: string;
    onConfirm: () => void;
  } | null>(null);

  // Node-swap state — bulk toolbar uses selection, context menu uses a marker
  const [swapMarkNodeId, setSwapMarkNodeId] = useState<string | null>(null);
  const [isSwapping, setIsSwapping] = useState(false);
  const [showSelectionPlayer, setShowSelectionPlayer] = useState(false);
  const [showAudioToolbar, setShowAudioToolbar] = useState(false);
  const [showEpisodeBuilder, setShowEpisodeBuilder] = useState(false);
  const [showScriptToEpisode, setShowScriptToEpisode] = useState(false);
  const [showEpisodeList, setShowEpisodeList] = useState(false);

  // Storage integration state
  const [isSavingToStorage, setIsSavingToStorage] = useState(false);
  const [storageSaved, setStorageSaved] = useState(false);
  const [storageKey, setStorageKey] = useState<string | null>(null);

  // Music/soundtrack state
  const [soundtrackUrl, setSoundtrackUrl] = useState<string>('');
  const [soundtrackName, setSoundtrackName] = useState<string>('');

  // Node Management state
  const [showOutlinePanel, setShowOutlinePanel] = useState(false);
  const [showVoiceDirector, setShowVoiceDirector] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  // AI tools stay on the scene they were opened for, whatever is selected since.
  const [toolsEventId, setToolsEventId] = useState<string | null>(null);
  const [toolResults, setToolResults] = useState<SceneToolResult[]>([]);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>({
    visible: false,
    x: 0,
    y: 0,
    nodeId: null,
  });

  // Node Management hooks
  const nodeArcs = useNodeArcs(id);
  // Ref so delete handlers can prune arcs without taking `nodeArcs` (a fresh
  // object every render) as a dependency — that would rebuild the graph.
  const pruneArcNodesRef = useRef<(ids: string[]) => void>(() => {});
  pruneArcNodesRef.current = nodeArcs.pruneNodes;
  // Delete handlers are declared above useUndoRedo; reach pushUndoState via a
  // ref (assigned once the hook runs) so a delete records an undo entry.
  const pushUndoStateRef = useRef<() => void>(() => {});
  // What each delete took out of the local archive list / event cache, keyed
  // by eventId. An undo snapshot only restores the canvas nodes; without
  // putting these back, the restored node would vanish on the next rebuild.
  const deletedEventsRef = useRef<Record<string, { stored: unknown; isBlockchain: boolean }>>({});
  const nodeFilter = useNodeFilter(nodes, nodeArcs.arcs);

  // Canvas UI state
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showShortcutsHelp, setShowShortcutsHelp] = useState(false);
  const [showMiniMap, setShowMiniMap] = useState(true);
  const [miniMapPosition, setMiniMapPosition] = useState<
    'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  >('bottom-right');
  const [miniMapZoomStep, setMiniMapZoomStep] = useState(10); // 1-20, default 10
  const [miniMapSize, setMiniMapSize] = useState<number>(150); // 100-300
  const [showMiniMapSettings, setShowMiniMapSettings] = useState(false);
  const [miniMapOpacity, setMiniMapOpacity] = useState(85); // 20-100
  const [miniMapAutoCollapse, setMiniMapAutoCollapse] = useState(false);
  const [miniMapShowLegend, setMiniMapShowLegend] = useState(true);
  const [miniMapShowEdges, setMiniMapShowEdges] = useState(true);
  const [isMiniMapHovered, setIsMiniMapHovered] = useState(false);

  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const { fitView, zoomIn, zoomOut, setCenter, getZoom, getNodes, getEdges, getViewport } =
    useReactFlow();

  // Fit the selection when there is one (so you can zoom into a few nodes),
  // otherwise the whole graph. Capped at 100% so a sparse graph doesn't blow up.
  const fitSelectionOrAll = useCallback(() => {
    const selected = getNodes().filter((n) => n.selected && n.data?.nodeType !== 'add');
    fitView({
      padding: 0.15,
      duration: 300,
      maxZoom: 1,
      ...(selected.length > 0 ? { nodes: selected.map((n) => ({ id: n.id })) } : {}),
    });
  }, [fitView, getNodes]);

  // Reset to 100% around what is currently on screen (not an arbitrary node).
  const zoomToActualSize = useCallback(() => {
    const { x, y, zoom } = getViewport();
    const el = document.querySelector('.react-flow') as HTMLElement | null;
    const w = el?.clientWidth ?? 0;
    const h = el?.clientHeight ?? 0;
    setCenter((w / 2 - x) / zoom, (h / 2 - y) / zoom, { zoom: 1, duration: 300 });
  }, [getViewport, setCenter]);

  // Ref to track latest nodes without causing callback identity changes
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const createNodeFromGeneratedVideoRef = useRef<(videoUrl: string) => void>(() => {});

  // Contract hooks - we'll use the write contract directly for universe-specific contracts
  const { writeContractAsync } = useWriteContract();
  const { writeAsync: swapNodesOnChain } = useSwapNodes();

  // For blockchain universes (an EVM `0x…` address or a Solana base58 PDA),
  // fetch from Firestore-by-address / the indexer. A bare `id?.startsWith('0x')`
  // check here misclassified every Solana universe as "off-chain" — the
  // Firestore lookup below and the indexer fallback are both gated on this
  // flag, so for a Solana PDA neither ever ran, `universe` resolved to null,
  // and the "Not Found" branch further down (also gated on this flag) fired
  // instead of opening the editor.
  const isBlockchainUniverse = !!id && isAddressLikeUniverseId(id);

  // Unified query that checks Firestore, localStorage, and indexer
  const { data: universe, isLoading: isLoadingUniverse } = useQuery({
    queryKey: ['universe-metadata', id],
    queryFn: async () => {
      // 1. Try Firestore. On-chain ids, Solana PDAs, and app-saved fun
      // universes (`fun_…`) all live in cinematicUniverses. Gating this on an
      // address-shaped id made a just-created off-chain universe 404.
      try {
        const fsResult = await trpcClient.universes.get.query({ id: id! });
        if (fsResult?.data) {
          const d = fsResult.data as Record<string, any>;
          return {
            id: d.id,
            name: d.name ?? d.address,
            description: d.description,
            imageUrl: d.image_url ?? d.imageUrl,
            address: d.address,
            tokenAddress: d.tokenAddress,
            governanceAddress: d.governanceAddress,
            isDefault: false,
            universeType: (d.universeType as 'fun' | 'monetized') ?? 'monetized',
            // Dropped here previously — `isOnChain` (below) reads this field off
            // the mapped object, not the raw Firestore doc. Without it, every
            // on-chain universe silently fell back to strict off-chain mode
            // (0 events/leaves) even though its own getFullGraph/getLeaves
            // reads had already succeeded, because the fallback flag flips
            // isOnChain to `false` (not `undefined`) once this doc loads.
            onChainUniverseId: d.onChainUniverseId,
          };
        }
      } catch {
        // Firestore miss — continue
      }

      // 2. Check localStorage (just-created universes before Firestore record exists)
      let found: any;
      try {
        const stored = localStorage.getItem('createdUniverses');
        const universes = stored ? JSON.parse(stored) : [];
        found = Array.isArray(universes) ? universes.find((u: any) => u?.id === id) : undefined;
      } catch {
        // Corrupt/blocked storage — treat as "not found locally" and keep falling through.
      }
      if (found) return found;

      // 3. Fall back to indexer (on-chain immutable values)
      if (isBlockchainUniverse) {
        try {
          const ponderUrl = import.meta.env.VITE_PONDER_URL || 'http://localhost:42069';
          const response = await fetch(`${ponderUrl}/universe/${id}`);
          if (!response.ok) return null;
          const data = await response.json();
          if (data.universe) {
            return {
              id: data.universe.id,
              name: data.universe.name,
              description: data.universe.description,
              imageUrl: data.universe.imageURL,
              address: data.universe.id,
              tokenAddress: data.universe.tokenAddress,
              governanceAddress: data.universe.governorAddress,
              isDefault: false,
            };
          }
        } catch {
          // Indexer fetch failed; fall through to return null
        }
      }

      return null;
    },
  });

  // Fallback for blockchain universes if not found
  const finalUniverse =
    universe ||
    (isBlockchainUniverse
      ? {
          id: id,
          name: `Universe ${id.slice(0, 8)}...`,
          description: 'Blockchain-based cinematic universe',
          address: id,
          isDefault: false,
          tokenAddress: null,
          governanceAddress: null,
        }
      : null);

  // Each universe with a 0x address IS its own Timeline contract
  // So we use the universe ID as the contract address
  const timelineContractAddress = isBlockchainUniverse
    ? id // Use the universe ID as the contract address
    : universe?.address || undefined; // For non-blockchain universes, use the stored address

  // ── Strict on-chain vs off-chain mode ──
  // The universe doc carries `onChainUniverseId` only if it was actually minted
  // via UniverseManager. Off-chain "fun mode" universes (script-seeded, fan IP,
  // playgrounds) have it null/undefined even when their doc ID starts with 0x.
  // Once the universe doc is loaded:
  //   - If onChainUniverseId is present → strict on-chain mode
  //   - If not → strict off-chain (Firestore timeline nodes only)
  // While the doc is still loading we leave isOnChain undefined so the hook
  // falls back to the legacy isBlockchainUniverse heuristic for back-compat.
  const isOnChain = universe === undefined ? undefined : !!(universe as any)?.onChainUniverseId;

  // Blockchain data fetching - using extracted hook
  const {
    graphData,
    graphSource,
    rawOnChainNodeCount,
    latestNodeId,
    leavesData,
    isLoadingLeaves,
    isLoadingFullGraph,
    isLoadingCanonChain,
    isLoadingAny,
    isOffChainError,
    offChainError,
    isError: isGraphError,
    graphError,
    graphErrorReason,
    refetchLeaves,
    refetchFullGraph,
    refetchCanonChain,
    refetchLatestNodeId,
  } = useUniverseBlockchain({
    universeId: id,
    contractAddress: timelineContractAddress,
    isBlockchainUniverse,
    isOnChain,
  });

  // Update timeline title when universe data loads
  useEffect(() => {
    const universeToUse =
      universe ||
      (isBlockchainUniverse
        ? {
            name: `Universe ${id.slice(0, 8)}...`,
            description: 'Blockchain-based cinematic universe',
          }
        : null);

    if (universeToUse?.name) {
      setTimelineTitle(universeToUse.name);
      setTimelineDescription(universeToUse.description || 'Blockchain-powered narrative timeline');
    }
  }, [universe, id, isBlockchainUniverse]);

  // Fetch available characters for this universe
  const {
    data: charactersData,
    isLoading: isLoadingCharacters,
    refetch: refetchCharacters,
  } = useQuery({
    queryKey: ['characters', id],
    queryFn: () => trpcClient.wiki.characters.query({ universeId: id }),
  });

  // Fetch cast members for the universe (Feature 3 - Character Consistency)
  const { data: castMembersData } = useQuery({
    queryKey: ['cast', id],
    queryFn: () => trpcClient.cast.list.query({ universeId: id }),
    retry: false,
    meta: { skipGlobalErrorHandler: true },
  });

  // Fetch scene controls for all nodes in this universe
  const { data: nodeControlsMap } = useQuery({
    queryKey: ['nodeSceneControls', id],
    queryFn: () => trpcClient.sceneControls.getUniverseNodeControls.query({ universeId: id }),
    retry: false,
    meta: { skipGlobalErrorHandler: true },
  });

  // Save scene controls for the selected node
  const handleSaveSceneControls = useCallback(async () => {
    if (!selectedNode?.data.eventId) return;
    setIsSavingControls(true);
    try {
      await trpcClient.sceneControls.saveNodeControls.mutate({
        universeId: id,
        nodeId: selectedNode.data.eventId,
        controls: selectedNodeControls,
      });
      // Update the node's scene controls in the flow state
      setNodes((nds: any) =>
        nds.map((n: any) =>
          n.id === selectedNode.id
            ? { ...n, data: { ...n.data, sceneControls: selectedNodeControls } }
            : n
        )
      );
    } catch (err) {
      console.error('Failed to save scene controls:', err);
    } finally {
      setIsSavingControls(false);
    }
  }, [selectedNode, selectedNodeControls, id, setNodes]);

  // Load scene controls when a node is selected
  useEffect(() => {
    if (selectedNode?.data.eventId && nodeControlsMap) {
      const controls = nodeControlsMap[selectedNode.data.eventId];
      setSelectedNodeControls(controls || {});
    }
  }, [selectedNode?.data.eventId, nodeControlsMap]);

  // Handle motion brush save
  const handleMotionBrushSave = useCallback(
    async (maskDataUrl: string) => {
      try {
        // Convert data URL to base64 and upload
        const base64 = maskDataUrl.split(',')[1];
        if (!base64) return;

        const manifest = await trpcClient.storage.uploadDirect.mutate({
          data: base64,
          filename: `motion-mask-${selectedNode?.data.eventId}-${Date.now()}.png`,
          mimeType: 'image/png',
        });

        setSelectedNodeControls((prev) => ({
          ...prev,
          motionMaskHash: manifest.contentHash,
        }));
        setShowMotionBrush(false);
      } catch (err) {
        console.error('Failed to upload motion mask:', err);
        toast.error('Failed to save motion mask. Please try again.');
      }
    },
    [selectedNode]
  );

  // Analyze character image with Gemini
  const analyzeCharacterMutation = useMutation({
    mutationFn: async (input: {
      imageUrl: string;
      characterName: string;
      userDescription: string;
    }) => {
      const result = await trpcClient.image.analyzeCharacter.mutate(input);
      return result;
    },
  });

  // Generate character mutation (with optional DB save)
  const generateCharacterMutation = useMutation({
    mutationFn: async (input: {
      name: string;
      description: string;
      style: 'cute' | 'realistic' | 'anime' | 'fantasy' | 'cyberpunk';
      saveToDatabase?: boolean;
      detailedVisualDescription?: string;
    }) => {
      if (!generationEnabled) {
        throw new Error('AI generation is temporarily disabled. Please check back soon.');
      }
      const result = await trpcClient.image.generateCharacter.mutate({
        ...input,
        saveToDatabase: input.saveToDatabase ?? false,
        universeId: id,
      });
      return result;
    },
    onSuccess: async (data) => {
      setIsGeneratingCharacter(false);

      // Store generated character for preview
      setGeneratedCharacter({
        name: characterName,
        description: characterDescription,
        style: characterStyle,
        imageUrl: data.imageUrl,
      });
    },
    onError: (error) => {
      toast.error('Failed to generate character. Please try again.');
      setIsGeneratingCharacter(false);
    },
  });

  // Save character to database mutation (uses existing image URL, no regeneration)
  const saveCharacterMutation = useMutation({
    mutationFn: async (input: {
      name: string;
      description: string;
      imageUrl: string;
      style: 'cute' | 'realistic' | 'anime' | 'fantasy' | 'cyberpunk';
      detailedVisualDescription?: string;
    }) => {
      const result = await trpcClient.image.saveCharacter.mutate({
        ...input,
        universeId: id,
      });
      return result;
    },
    onSuccess: async (data) => {
      // Add to selected characters
      if (data.characterId) {
        setSelectedCharacters((prev) => [...prev, data.characterId!]);
      }

      // Clear generated character and close dialog
      setGeneratedCharacter(null);
      setShowCharacterGenerator(false);

      // Refetch characters to include the new one
      await refetchCharacters();
    },
    onError: (error) => {
      toast.error('Failed to save character to database. Please try again.');
    },
  });

  // Character generation - using extracted hook
  const {
    isGeneratingImage,
    generateImageMutation,
    handleGenerateEventImage,
    handleGenerateCharacterFrame,
  } = useCharacterGeneration({
    selectedCharacters,
    selectedImageCharacters,
    charactersData,
    imageFormat,
    videoDescription,
    imageModelId: selectedImageModel || undefined,
    setGeneratedImageUrl,
    setShowVideoStep,
    setStatusMessage,
  });

  // Stable trampoline into the ref above — keeps identity across renders so
  // it doesn't churn useVideoGeneration's memoized handleGenerateVideo (which
  // lists onVideoGenerated as a dep) on every render.
  const handleVideoGenerated = useCallback(
    (videoUrl: string) => createNodeFromGeneratedVideoRef.current(videoUrl),
    []
  );

  // Video generation - using extracted hook
  const {
    isGeneratingVideo,
    handleGenerateVideo: handleGenerateVideoFromHook,
    generateVideoMutation,
  } = useVideoGeneration({
    videoDescription,
    selectedVideoModel,
    selectedVideoDuration,
    videoRatio,
    negativePrompt,
    videoPrompt,
    setGeneratedVideoUrl,
    setStatusMessage,
    onVideoGenerated: handleVideoGenerated,
    universeId: id,
  });

  // Wrapper to call the hook's handler with the correct parameters. Plants a
  // "Generating…" placeholder node on the canvas first — every generation
  // must be represented by a node while it's in flight, floating and
  // unconnected, so it's visible on the canvas rather than only living in
  // this dialog's transient state. The effect below clears it once the job
  // settles (success replaces it with the real draft node; failure just
  // removes it — the error is already surfaced via statusMessage).
  const handleGenerateVideo = useCallback(async () => {
    const lastNode = nodes[nodes.length - 1];
    const position = lastNode
      ? { x: lastNode.position.x + 420, y: lastNode.position.y }
      : { x: 100, y: 100 };
    const pendingId = `pending-video-${Date.now()}`;
    const pendingNode: Node<TimelineNodeData> = {
      id: pendingId,
      type: 'timelineEvent',
      position,
      data: {
        label: 'Generating…',
        description: '',
        nodeType: 'scene',
        isPending: true,
        pendingPrompt: videoDescription || videoPrompt || undefined,
        timelineColor: '#a855f7',
        displayName: 'Generating…',
      },
    };
    pendingVideoNodeRef.current = pendingNode;
    setNodes((nds: any) => [...nds, pendingNode]);

    await handleGenerateVideoFromHook(generatedImageUrl, uploadedUrl);
  }, [
    handleGenerateVideoFromHook,
    generatedImageUrl,
    uploadedUrl,
    nodes,
    setNodes,
    videoDescription,
    videoPrompt,
  ]);

  // Clear the pending placeholder once the job leaves the "generating" state,
  // whichever way it resolves.
  useEffect(() => {
    if (isGeneratingVideo) return;
    const pending = pendingVideoNodeRef.current;
    if (!pending) return;
    pendingVideoNodeRef.current = null;
    setNodes((nds: any) => nds.filter((n: any) => n.id !== pending.id));
  }, [isGeneratingVideo, setNodes]);

  // Upload generated image to decentralized storage
  const uploadToStorage = useCallback(async () => {
    if (!generatedImageUrl) return;

    setIsUploading(true);
    try {
      // Convert data URL to blob
      const response = await fetch(generatedImageUrl);
      const blob = await response.blob();

      // Convert blob to base64 for tRPC upload
      const arrayBuffer = await blob.arrayBuffer();
      const base64 = btoa(
        new Uint8Array(arrayBuffer).reduce((data, byte) => data + String.fromCharCode(byte), '')
      );

      // Upload via unified storage service
      const manifest = await trpcClient.storage.uploadDirect.mutate({
        data: base64,
        filename: `generated-image-${Date.now()}.png`,
        mimeType: 'image/png',
      });

      const publicUrl = manifest.uploads[0]?.url;
      if (publicUrl) {
        setUploadedUrl(publicUrl);
      } else {
        throw new Error('No URL returned from storage');
      }
    } catch (error) {
      toast.error('Failed to upload image. Please try again.');
    } finally {
      setIsUploading(false);
    }
  }, [generatedImageUrl]);

  // Contract save - using extracted hook
  const { handleSaveToContract, handleRefreshTimeline, isSaveLocked } = useContractSave({
    generatedVideoUrl,
    videoTitle,
    videoDescription,
    additionType,
    sourceNodeId,
    selectedCharacters,
    selectedImageCharacters,
    graphData,
    latestNodeId,
    universeId: id,
    // NOT the raw `isBlockchainUniverse` address-shape heuristic — that's
    // also true for a Solana-PDA-addressed universe, and useContractSave
    // casts this straight into an EVM Address for writeContractAsync. Only
    // a confirmed on-chain (real onChainUniverseId, resolved from data)
    // universe has its own dedicated EVM contract to write to; everything
    // else — including a Solana or off-chain universe whose id merely
    // looks EVM-shaped — must use the shared Timeline contract fallback.
    isBlockchainUniverse: isOnChain === true,
    chainId,
    setGeneratedVideoUrl,
    setStorageKey,
    setStorageSaved,
    setContractSaved,
    setIsSavingToContract,
    setIsSavingToStorage,
    writeContractAsync,
    refetchLeaves,
    refetchFullGraph,
    refetchCanonChain,
    refetchLatestNodeId,
  });

  // Handle opening governance sidebar
  const handleOpenGovernance = useCallback(() => {
    setShowGovernanceSidebar(true);
  }, []);

  // ── Multi-select & Node Management ────────────────────────────────

  // Track ReactFlow selection changes.
  //
  // ReactFlow fires this on essentially every node-store update, not only when
  // the selected set actually changes. Allocating a fresh `new Set(...)` each
  // time gave `selectedNodeIds` a new identity on every render, which re-ran
  // the isSelected/dimmed sync effect below → `setNodes` → another store
  // update → this callback again: a render loop that made the bulk-actions
  // toolbar flicker on/off continuously while the select tool was in use.
  // Bail out to the *same* Set reference when the ids are unchanged.
  useOnSelectionChange({
    onChange: useCallback(({ nodes: selectedNodes }: OnSelectionChangeParams) => {
      const nextIds = selectedNodes.filter((n: any) => isSelectableScene(n)).map((n: any) => n.id);
      setSelectedNodeIds((prev) => {
        if (prev.size === nextIds.length && nextIds.every((idv) => prev.has(idv))) {
          return prev;
        }
        return new Set(nextIds);
      });
    }, []),
  });

  // Get archived node IDs from localStorage
  const getArchivedNodeIds = useCallback((): Set<string> => {
    try {
      const key = `universe_archived_nodes_${id}`;
      const stored = localStorage.getItem(key);
      return stored ? new Set(JSON.parse(stored)) : new Set();
    } catch {
      return new Set();
    }
  }, [id]);

  // Save archived node IDs to localStorage
  const saveArchivedNodeIds = useCallback(
    (archivedIds: Set<string>) => {
      const key = `universe_archived_nodes_${id}`;
      localStorage.setItem(key, JSON.stringify([...archivedIds]));
    },
    [id]
  );

  // Locally-cached event data (titles, descriptions, resolved media URLs,
  // generation context) — see useUniverseEvents for the storage contract.
  const { getStoredEvents, setStoredEvents } = useUniverseEvents(id);

  // Delete a single node
  const handleDeleteNode = useCallback(
    (eventId: string) => {
      if (!eventId) return;

      // Find the node
      const nodeToDelete = nodesRef.current.find(
        (n) => n.data.eventId === eventId || n.id === eventId
      );
      if (!nodeToDelete) return;

      const nodeFlowId = nodeToDelete.id;
      const isBlockchain = nodeFlowId.startsWith('blockchain-node-');

      // Same guard as bulk delete: deleting the last scene is a local soft-archive
      // with no restore UI, which blanks the editor on the next load.
      const sceneCount = nodesRef.current.filter((n) => isSelectableScene(n)).length;
      if (sceneCount <= 1) {
        toast.error("Can't delete the last scene", {
          description: 'Leave at least one node on the canvas.',
        });
        return;
      }
      pushUndoStateRef.current();
      pruneArcNodesRef.current([nodeFlowId]);

      if (isBlockchain) {
        // Soft-delete: archive the blockchain node (can't delete from chain)
        const archived = getArchivedNodeIds();
        archived.add(eventId);
        saveArchivedNodeIds(archived);
      }

      // Remove from localStorage events
      const eventsData = getStoredEvents();
      deletedEventsRef.current[eventId] = { stored: eventsData[eventId], isBlockchain };
      delete eventsData[eventId];
      setStoredEvents(eventsData);

      // Remove node and its connected edges from the flow, then re-hang the
      // trailing "+" off whatever is now the last node.
      const remainingNodes = nodesRef.current.filter((n) => n.id !== nodeFlowId);
      const remainingEdges = edgesRef.current.filter(
        (e) => e.source !== nodeFlowId && e.target !== nodeFlowId
      );
      const next = reanchorAddFinalNode({ nodes: remainingNodes, edges: remainingEdges });
      setNodes(next.nodes as any);
      setEdges(next.edges);

      // Clear selection if deleted node was selected
      setSelectedNode((prev) => (prev?.id === nodeFlowId ? null : prev));
      setSelectedNodeIds((prev) => {
        const next = new Set(prev);
        next.delete(nodeFlowId);
        return next;
      });
    },
    [
      id,
      getArchivedNodeIds,
      saveArchivedNodeIds,
      getStoredEvents,
      setStoredEvents,
      setNodes,
      setEdges,
    ]
  );

  // Delete all selected nodes
  const handleDeleteSelected = useCallback(() => {
    if (selectedNodeIds.size === 0) return;

    // Refuse a delete that would clear every scene from the canvas. For
    // on-chain / off-chain nodes "delete" is a local soft-archive, and the
    // archive list has no restore UI — a Select-All → Delete wipes the whole
    // editor on the next load with no error, looking like data loss (this is
    // exactly how universes ended up with a blank editor). The graph rebuild
    // now also ignores an all-covering archive list as a safety net, but
    // don't create that state in the first place.
    const sceneNodesOnCanvas = nodesRef.current.filter((n: any) => isSelectableScene(n));
    const selectedSceneCount = sceneNodesOnCanvas.filter((n: any) =>
      selectedNodeIds.has(n.id)
    ).length;
    if (sceneNodesOnCanvas.length > 0 && selectedSceneCount >= sceneNodesOnCanvas.length) {
      toast.error("Can't delete every scene", {
        description: 'Leave at least one node, or use per-node delete.',
      });
      return;
    }

    pushUndoStateRef.current();
    const archived = getArchivedNodeIds();
    const eventsData = getStoredEvents();

    // Process each selected node
    for (const nodeFlowId of selectedNodeIds) {
      const node = nodesRef.current.find((n) => n.id === nodeFlowId);
      if (!node || node.data.nodeType !== 'scene') continue;

      const eventId = node.data.eventId;
      if (!eventId) continue;

      const isBlockchain = nodeFlowId.startsWith('blockchain-node-');
      if (isBlockchain) {
        archived.add(eventId);
      }

      deletedEventsRef.current[eventId] = { stored: eventsData[eventId], isBlockchain };
      delete eventsData[eventId];
    }

    saveArchivedNodeIds(archived);
    setStoredEvents(eventsData);
    pruneArcNodesRef.current([...selectedNodeIds]);

    // Remove all selected nodes and their edges from the flow
    const next = reanchorAddFinalNode({
      nodes: nodesRef.current.filter((n) => !selectedNodeIds.has(n.id)),
      edges: edgesRef.current.filter(
        (e) => !selectedNodeIds.has(e.source) && !selectedNodeIds.has(e.target)
      ),
    });
    setNodes(next.nodes as any);
    setEdges(next.edges);

    setSelectedNode(null);
    setSelectedNodeIds(new Set());
  }, [
    selectedNodeIds,
    getArchivedNodeIds,
    saveArchivedNodeIds,
    getStoredEvents,
    setStoredEvents,
    setNodes,
    setEdges,
  ]);

  // Swap the on-chain content of two ReactFlow nodes. The DAG (parents/positions)
  // stays put; contentHash + plotHash are exchanged on-chain, and we mirror the
  // swap in local state so videos/titles move between the two positions.
  const swapTwoNodes = useCallback(
    async (flowIdA: string, flowIdB: string) => {
      if (flowIdA === flowIdB) return;
      // Authoritative gate for every swap path (bulk toolbar button and the
      // context-menu "mark for swap" flow both funnel through here):
      // swapNodesOnChain always issues an EVM writeContractAsync, so this
      // must never run for an off-chain/fun-mode or Solana-on-chain
      // universe, even if a caller forgets to check canSwapSelected first.
      if (isOnChain !== true) {
        toast.error('Swapping is only available for on-chain universes');
        return;
      }
      const nodeA = nodesRef.current.find((n) => n.id === flowIdA);
      const nodeB = nodesRef.current.find((n) => n.id === flowIdB);
      if (!nodeA || !nodeB) {
        toast.error('Could not find both nodes to swap');
        return;
      }
      const idA = nodeA.data.blockchainNodeId;
      const idB = nodeB.data.blockchainNodeId;
      if (idA === undefined || idB === undefined) {
        toast.error('Both nodes must be saved on-chain before you can swap them');
        return;
      }
      if (idA === idB) return;

      setIsSwapping(true);
      try {
        await swapNodesOnChain(idA, idB);
        setNodes((nds: any) =>
          nds.map((n: any) => {
            if (n.id === nodeA.id) {
              return {
                ...n,
                data: {
                  ...nodeB.data,
                  eventId: nodeA.data.eventId,
                  blockchainNodeId: nodeA.data.blockchainNodeId,
                },
              };
            }
            if (n.id === nodeB.id) {
              return {
                ...n,
                data: {
                  ...nodeA.data,
                  eventId: nodeB.data.eventId,
                  blockchainNodeId: nodeB.data.blockchainNodeId,
                },
              };
            }
            return n;
          })
        );
        toast.success('Nodes swapped on-chain');
        setSelectedNodeIds(new Set());
        setNodes((nds: any) => nds.map((n: any) => ({ ...n, selected: false })));
        setSwapMarkNodeId(null);
      } catch (err: any) {
        console.error('Swap failed:', err);
        toast.error(err?.shortMessage || err?.message || 'Swap failed');
      } finally {
        setIsSwapping(false);
      }
    },
    [isOnChain, swapNodesOnChain, setNodes]
  );

  // Derive whether the two currently-selected nodes can be swapped on-chain.
  // Gate on `isOnChain` (not `isBlockchainUniverse`, which is also true for
  // Solana address-shaped ids): `blockchainNodeId` is set on every scene
  // node regardless of data source (on-chain, off-chain/fun-mode, or
  // Solana), and swapNodesOnChain always issues an EVM `writeContractAsync`
  // — reachable and broken for any non-EVM-on-chain universe without this.
  const canSwapSelected = useMemo(
    () => isOnChain === true && canSwapOnChain(nodes, selectedNodeIds),
    [isOnChain, selectedNodeIds, nodes]
  );

  const handleSwapSelected = useCallback(() => {
    if (selectedNodeIds.size !== 2) return;
    const [a, b] = [...selectedNodeIds];
    void swapTwoNodes(a, b);
  }, [selectedNodeIds, swapTwoNodes]);

  const handleMarkForSwap = useCallback((nodeId: string) => {
    setSwapMarkNodeId(nodeId);
    toast('Marked for swap — right-click another on-chain node to swap');
  }, []);

  const handleSwapWithMarked = useCallback(
    (nodeId: string) => {
      if (!swapMarkNodeId) return;
      void swapTwoNodes(swapMarkNodeId, nodeId);
    },
    [swapMarkNodeId, swapTwoNodes]
  );

  const handleClearSwapMark = useCallback(() => {
    setSwapMarkNodeId(null);
  }, []);

  // Label shown in the context menu for "Swap with {label}"
  const swapMarkLabel = useMemo(() => {
    if (!swapMarkNodeId) return null;
    const marked = nodes.find((n) => n.id === swapMarkNodeId);
    if (!marked) return null;
    const bcId = marked.data.blockchainNodeId;
    const display = marked.data.displayName || marked.data.label;
    if (display) return `"${display}"`;
    if (bcId !== undefined) return `Node #${bcId}`;
    return 'marked node';
  }, [swapMarkNodeId, nodes]);

  // Drop the swap mark if the marked node disappears (e.g. deleted)
  useEffect(() => {
    if (swapMarkNodeId && !nodes.some((n) => n.id === swapMarkNodeId)) {
      setSwapMarkNodeId(null);
    }
  }, [swapMarkNodeId, nodes]);

  // Clear selection
  const handleClearSelection = useCallback(() => {
    setSelectedNodeIds(new Set());
    // Deselect all nodes in ReactFlow
    setNodes((nds: any) => nds.map((n: any) => ({ ...n, selected: false })));
  }, [setNodes]);

  // Build playlist from selected nodes and open the selection player
  const handlePlaySelected = useCallback(() => {
    if (selectedVideoScenesInFlowOrder(nodes, selectedNodeIds).length === 0) return;
    setShowSelectionPlayer(true);
  }, [selectedNodeIds, nodes]);

  // Get the selection playlist videos (memoized to avoid recalc on every render)
  const selectionVideos: SelectionVideo[] = useMemo(() => {
    if (!showSelectionPlayer) return [];
    return selectedVideoScenesInFlowOrder(nodes, selectedNodeIds).map((n: any) => ({
      nodeId: n.id,
      label: nodeDisplayTitle(n),
      videoUrl: n.data.videoUrl,
    }));
  }, [showSelectionPlayer, selectedNodeIds, nodes]);

  // Build selected clips for AudioToolbar
  const selectedClips: SelectedClip[] = useMemo(
    () =>
      selectedVideoScenesInFlowOrder(nodes, selectedNodeIds).map((n: any) => ({
        videoUrl: n.data.videoUrl,
        title: nodeDisplayTitle(n),
        generationId: n.data.generationId || n.data.eventId || n.id,
        nodeId: n.data.eventId ? parseInt(n.data.eventId, 10) : undefined,
      })),
    [selectedNodeIds, nodes]
  );

  // ── Undo / Redo ────────────────────────────────────────────────────
  // Undo snapshots are JSON-cloned, which drops the action callbacks on
  // `node.data`. `restoreNodesRef` (assigned once the handlers below exist)
  // re-attaches them and persists the restored positions.
  const restoreNodesRef = useRef<(ns: Node<TimelineNodeData>[]) => Node<TimelineNodeData>[]>(
    (ns) => ns
  );
  const { pushUndoState, handleUndo, handleRedo, canUndo, canRedo, isUndoRedoAction } =
    useUndoRedo<TimelineNodeData>(nodes, edges, setNodes as any, setEdges, 50, (ns) =>
      restoreNodesRef.current(ns)
    );
  pushUndoStateRef.current = pushUndoState;
  // One undo entry per drag, snapshotted at drag *start* — at drag end the
  // moved position is already in state, so undo restored the same place.
  const dragUndoPushedRef = useRef(false);

  // ── Node Search ───────────────────────────────────────────────────
  const searchResults = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase();
    return nodes.filter(
      (n: any) =>
        n.data.nodeType === 'scene' &&
        (n.data.label?.toLowerCase().includes(q) ||
          n.data.description?.toString().toLowerCase().includes(q) ||
          n.data.eventId?.toString().includes(q) ||
          n.data.displayName?.toLowerCase().includes(q))
    );
  }, [nodes, searchQuery]);

  const handleSearchSelect = useCallback(
    (node: Node<TimelineNodeData>) => {
      setCenter(node.position.x + 160, node.position.y + 136, {
        zoom: 1,
        duration: 500,
      });
      setSelectedNode(node);
      setShowSearch(false);
      setSearchQuery('');
    },
    [setCenter]
  );

  // ── Auto-layout ───────────────────────────────────────────────────
  const handleAutoLayout = useCallback(() => {
    pushUndoState();
    const sceneNodes = nodes.filter((n: any) => n.data.nodeType === 'scene');
    if (sceneNodes.length === 0) return;

    // Key the layout by a unique 1-based index per scene node. Deriving the key
    // from `parseInt(eventId)` collapsed drafts ("1b", "dup-…") onto the same
    // id as real nodes ("1") or onto 0 (= root), stacking them.
    const layoutKeyByFlowId: Record<string, number> = {};
    sceneNodes.forEach((n: any, i: number) => (layoutKeyByFlowId[n.id] = i + 1));
    const nodeIds = sceneNodes.map((n: any) => layoutKeyByFlowId[n.id]);
    const previousNodes = sceneNodes.map((n: any) => {
      const parentEdge = edges.find((e) => e.target === n.id && e.source in layoutKeyByFlowId);
      return parentEdge ? layoutKeyByFlowId[parentEdge.source] : 0;
    });

    const layout = calculateTreeLayout(nodeIds, previousNodes, {
      horizontalSpacing: 420,
      verticalSpacing: 320,
      startX: 100,
      startY: 100,
    });

    // Apply positions, saving each one so the reset sticks — otherwise the
    // next load would re-overlay whatever manual positions were saved before
    // this auto-layout and undo it.
    setNodes((nds: any) =>
      nds.map((n: any) => {
        if (n.data.nodeType !== 'scene') {
          // Reposition add nodes relative to their source
          const sourceEdge = edges.find((e) => e.target === n.id);
          if (sourceEdge) {
            const sourceNode = nds.find((sn: any) => sn.id === sourceEdge.source);
            if (sourceNode) {
              const sourcePos = layout.nodePositions.get(layoutKeyByFlowId[sourceNode.id] ?? -1);
              if (sourcePos) {
                const pos = { x: sourcePos.x + 420, y: sourcePos.y };
                if (n.id !== ADD_FINAL_NODE_ID) savePosition(n.id, pos);
                return { ...n, position: pos };
              }
            }
          }
          return n;
        }
        const pos = layout.nodePositions.get(layoutKeyByFlowId[n.id] ?? -1);
        if (pos) savePosition(n.id, pos);
        return pos ? { ...n, position: pos } : n;
      })
    );

    requestAnimationFrame(() => {
      fitView({ padding: 0.15, duration: 500, maxZoom: 1 });
    });
  }, [nodes, edges, setNodes, fitView, pushUndoState, savePosition]);

  // Focus search input when opened
  useEffect(() => {
    if (showSearch) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [showSearch]);

  // Handle showing video generation dialog
  // Preserves character selections, video model, duration, ratio, and image format
  // across sequential deploys so users don't re-pick everything for each node.
  // Only per-node content (title, description, generated media) is reset.
  const handleAddEvent = useCallback((type: 'after' | 'branch' = 'after', nodeId?: string) => {
    setAdditionType(type);
    setSourceNodeId(nodeId || null);
    // Per-node content — always reset
    setVideoTitle('');
    setVideoDescription('');
    setGeneratedImageUrl(null);
    setGeneratedVideoUrl(null);
    setShowVideoStep(false);
    setUploadedUrl(null);
    setContractSaved(false);
    setIsSavingToContract(false);
    setNegativePrompt(''); // Reset negative prompt (scene-specific)
    setVideoPrompt(''); // Reset video prompt (scene-specific)
    setSoundtrackUrl(''); // Reset soundtrack URL
    setSoundtrackName(''); // Reset soundtrack name
    setStatusMessage(null); // Clear any status messages
    // Carried forward between sequential deploys:
    // - selectedVideoModel (kept)
    // - selectedVideoDuration (kept)
    // - videoRatio (kept)
    // - imageFormat (kept)
    // - selectedCharacters (kept)
    // - selectedImageCharacters (kept)
    setShowVideoDialog(true);
  }, []);

  // Open the AI tools dock on a scene, in place of the other right-hand panels.
  const openSceneTools = useCallback((eventId: string | undefined) => {
    if (!eventId) return;
    setToolsEventId(eventId);
    setShowGovernanceSidebar(false);
    setShowCreatorsRoom(false);
    setShowCastManager(false);
  }, []);

  // Toolbar / hotkey entry point for "add a node". Continues after the single
  // selected scene when there is one, otherwise after the last scene (or starts
  // the timeline on an empty canvas) — handleCreateEvent falls back to that.
  const handleAddSceneFromToolbar = useCallback(() => {
    const selectedScenes = nodesRef.current.filter(
      (n: any) => n.selected && n.data?.nodeType === 'scene'
    );
    const source = selectedScenes.length === 1 ? selectedScenes[0] : null;
    handleAddEvent('after', (source?.data?.eventId ?? source?.id)?.toString());
  }, [handleAddEvent]);

  // While the create panel is open, show a dashed placeholder where the new node
  // will land (and hide the trailing "+" so they don't overlap), then centre the
  // view on it. Without this, clicking "Add node" only raised a prompt bar at the
  // bottom and nothing visibly happened on the canvas. Purely transient: closing
  // the panel — cancelled or after the real node is created — removes it.
  useEffect(() => {
    const isGhost = (n: any) => n.id === GHOST_NODE_ID;
    if (!showVideoDialog) {
      setNodes((ns: any[]) =>
        ns.some((n) => isGhost(n) || n.hidden)
          ? ns
              .filter((n) => !isGhost(n))
              .map((n) => (n.data?.nodeType === 'add' && n.hidden ? { ...n, hidden: false } : n))
          : ns
      );
      setEdges((es: any[]) =>
        es.some((e) => e.target === GHOST_NODE_ID)
          ? es.filter((e) => e.target !== GHOST_NODE_ID)
          : es
      );
      return;
    }

    const current = nodesRef.current as any[];
    const currentEdges = getEdges();
    const sourceNode = sourceNodeId
      ? current.find((n) => n.data?.eventId === sourceNodeId || n.id === sourceNodeId)
      : null;
    const lastScene = current.filter((n) => n.data?.nodeType === 'scene').pop();
    const referenceNode = sourceNode || lastScene || null;
    const sourceChildCount = sourceNode
      ? current.filter(
          (n) =>
            n.data?.nodeType === 'scene' &&
            currentEdges.some((e) => e.source === sourceNode.id && e.target === n.id)
        ).length
      : 0;
    const { event } = getNewNodePosition({
      additionType,
      source: sourceNode ?? null,
      reference: referenceNode,
      sourceChildCount,
    });

    setNodes((ns: any[]) => [
      ...ns
        .filter((n) => !isGhost(n))
        .map((n) => (n.data?.nodeType === 'add' ? { ...n, hidden: true } : n)),
      {
        id: GHOST_NODE_ID,
        type: 'timelineEvent',
        position: event,
        draggable: false,
        selectable: false,
        data: { label: '', description: '', nodeType: 'add', isGhost: true },
      },
    ]);
    setEdges((es: any[]) => [
      ...es.filter((e) => e.target !== GHOST_NODE_ID),
      ...(referenceNode
        ? [
            {
              id: `edge-${referenceNode.id}-${GHOST_NODE_ID}`,
              source: referenceNode.id,
              target: GHOST_NODE_ID,
              animated: true,
              style: { stroke: '#f59e0b', strokeDasharray: '8,8' },
            },
          ]
        : []),
    ]);
    // Aim a little below the node's centre so it clears the panel at the bottom.
    const zoom = Math.max(getZoom(), 0.5);
    setCenter(event.x + 160, event.y + 136 + 140 / zoom, { zoom, duration: 400 });
  }, [
    showVideoDialog,
    additionType,
    sourceNodeId,
    getEdges,
    getZoom,
    setCenter,
    setNodes,
    setEdges,
  ]);

  // Handle editing video on an existing node
  // Uses nodesRef to avoid depending on `nodes` — prevents infinite
  // useEffect loop (setNodes → handleEditScene identity change → effect re-fires).
  const handleEditScene = useCallback(
    (eventId: string) => {
      if (!eventId) return;

      // Load current video URL from localStorage or from the node
      const eventsData = getStoredEvents();
      const eventData = eventsData[eventId];

      // Also check the current node in the flow for its videoUrl
      const node = nodesRef.current.find(
        (n) => n.data.eventId === eventId || n.data.blockchainNodeId?.toString() === eventId
      );
      const currentUrl = eventData?.videoUrl || node?.data.videoUrl || '';

      setEditingEventId(eventId);
      setEditVideoUrl(currentUrl);
      setEditVideoFile(null);
      setEditVideoPreview(currentUrl || null);
      setShowTrimPanel(false);
      setEditVideoDialogOpen(true);
    },
    [getStoredEvents]
  );

  // Resolve the edit-dialog preview through the async gateway path (matches
  // the timeline node's own thumbnail) so a rotted dedicated-gateway URL
  // doesn't leave the "Change Video" preview blank. Blob/File previews and
  // non-IPFS URLs pass straight through resolveIpfsUrlAsync untouched.
  useEffect(() => {
    if (!editVideoPreview) {
      setEditVideoPreviewResolved(null);
      return;
    }
    let cancelled = false;
    setEditVideoPreviewResolved(resolveMediaUrl(editVideoPreview) || editVideoPreview);
    resolveIpfsUrlAsync(editVideoPreview)
      .then((best) => {
        if (!cancelled && best) setEditVideoPreviewResolved(best);
      })
      .catch(() => {
        /* keep the sync pick already set above */
      });
    return () => {
      cancelled = true;
    };
  }, [editVideoPreview]);

  // Persist trim in/out points for the video currently attached to an
  // event — instant and non-destructive, same convention as the per-scene
  // segment editor's VideoTrimmer (see event.$universe.$event.tsx).
  const handleTrimChange = useCallback(
    (eventId: string, startTrimMs: number, endTrimMs: number) => {
      const eventsData = getStoredEvents();
      const existingEvent = eventsData[eventId] || { eventId, timestamp: Date.now() };
      existingEvent.trimStart = startTrimMs;
      existingEvent.trimEnd = endTrimMs;
      eventsData[eventId] = existingEvent;
      setStoredEvents(eventsData);

      setNodes((nds: any) =>
        nds.map((node: any) => {
          const nodeEventId = node.data.eventId;
          const nodeBlockchainId = node.data.blockchainNodeId?.toString();
          if (nodeEventId === eventId || nodeBlockchainId === eventId) {
            return {
              ...node,
              data: { ...node.data, trimStart: startTrimMs, trimEnd: endTrimMs },
            };
          }
          return node;
        })
      );

      toast.success('Trim saved');
    },
    [getStoredEvents, setStoredEvents, setNodes]
  );

  // Regenerate a scene's video using the same generation context
  const handleRegenerateScene = useCallback(
    async (eventId: string) => {
      if (!eventId || regeneratingEventId) return;

      if (!generationEnabled) {
        toast.error('AI generation is temporarily disabled. Please check back soon.');
        return;
      }

      // Load the event's generation context from localStorage
      const eventsData = getStoredEvents();
      const eventData = eventsData[eventId];

      if (!eventData) {
        toast.error(
          'No generation context found for this event. Use Edit to change the video instead.'
        );
        return;
      }

      // The *latest* video, not whatever version is currently displayed —
      // after "switch version" `videoUrl` holds a historical clip.
      const currentVideoUrl = eventData.latestVideoUrl || eventData.videoUrl;
      if (!currentVideoUrl) {
        toast.error('No existing video to regenerate. Use Edit to add a video first.');
        return;
      }

      // Get the generation parameters from the stored event
      const prompt = eventData.videoPrompt || eventData.imagePrompt || eventData.description || '';
      const model = eventData.videoModel || 'seedance';
      const duration = eventData.videoDuration || 8;
      const ratio = eventData.videoRatio || '16:9';
      const negPrompt = eventData.negativePrompt || '';
      const imageUrl = eventData.imageUrl || null;

      if (!prompt) {
        toast.error('No prompt found for this event. Use Edit to change the video instead.');
        return;
      }

      setRegeneratingEventId(eventId);

      // Update node to show regenerating state
      setNodes((nds: any) =>
        nds.map((node: any) => {
          if (node.data.eventId === eventId || node.data.blockchainNodeId?.toString() === eventId) {
            return { ...node, data: { ...node.data, isRegenerating: true } };
          }
          return node;
        })
      );

      try {
        // Build model-specific call — same logic as useVideoGeneration
        const modelMap: Record<string, string> = {
          'fal-veo3': imageUrl ? 'fal-ai/veo3.1/fast/image-to-video' : 'fal-ai/veo3.1/fast',
          'fal-kling': imageUrl
            ? 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video'
            : 'fal-ai/kling-video/v2.5-turbo/pro/text-to-video',
          'fal-wan25': imageUrl
            ? 'fal-ai/wan-25-preview/image-to-video'
            : 'fal-ai/wan-25-preview/text-to-video',
          'fal-sora': imageUrl ? 'fal-ai/sora-2/image-to-video' : 'fal-ai/sora-2/text-to-video',
          seedance: imageUrl
            ? 'bytedance/seedance-2.0/image-to-video'
            : 'bytedance/seedance-2.0/text-to-video',
          'seedance-fast': imageUrl
            ? 'bytedance/seedance-2.0/fast/image-to-video'
            : 'bytedance/seedance-2.0/fast/text-to-video',
          // Google-direct Veo: the registry id IS the server enum value (routes to the Google API,
          // never FAL). One dual-mode id; the server picks t2v/i2v from imageUrl presence.
          'veo-31-preview-google': 'veo-31-preview-google',
          'veo-31-fast-preview-google': 'veo-31-fast-preview-google',
          'veo-31-lite-preview-google': 'veo-31-lite-preview-google',
          'veo-30-google': 'veo-30-google',
          'veo-30-fast-google': 'veo-30-fast-google',
        };

        const falModel = modelMap[model] || modelMap['seedance'];

        const result = await trpcClient.generation.generateVideo.mutate({
          prompt,
          ...(imageUrl ? { imageUrl } : {}),
          model: falModel as any,
          duration,
          aspectRatio: ratio,
          negativePrompt: negPrompt || undefined,
          generateAudio: model === 'seedance' || model === 'seedance-fast' ? true : undefined,
        });

        if (result.videoUrl) {
          // Save the old video as a version
          const versions = eventData.videoVersions || [];
          versions.push({
            videoUrl: currentVideoUrl,
            generatedAt: eventData.timestamp || Date.now(),
            model: eventData.videoModel || 'unknown',
            prompt: prompt,
            duration: duration,
            aspectRatio: ratio,
            negativePrompt: negPrompt,
            imageUrl: imageUrl,
            versionNumber: versions.length + 1,
          });

          // Update localStorage with new video and version history
          eventsData[eventId] = {
            ...eventData,
            videoUrl: result.videoUrl,
            latestVideoUrl: result.videoUrl,
            videoRemoved: undefined,
            videoVersions: versions,
            currentVersionIndex: -1, // -1 = latest
            createdAt: eventData.createdAt ?? eventData.timestamp,
            timestamp: Date.now(),
          };
          setStoredEvents(eventsData);

          // Update the node in the flow
          setNodes((nds: any) =>
            nds.map((node: any) => {
              if (
                node.data.eventId === eventId ||
                node.data.blockchainNodeId?.toString() === eventId
              ) {
                return {
                  ...node,
                  data: {
                    ...node.data,
                    videoUrl: result.videoUrl,
                    isRegenerating: false,
                    videoVersions: versions.map((v: any) => ({
                      videoUrl: v.videoUrl,
                      versionNumber: v.versionNumber,
                      generatedAt: v.generatedAt,
                      model: v.model,
                    })),
                    currentVersionIndex: -1,
                  },
                };
              }
              return node;
            })
          );
        }
      } catch (error) {
        toast.error('Regeneration failed', {
          description: error instanceof Error ? error.message : 'Unknown error',
        });
        // Clear regenerating state
        setNodes((nds: any) =>
          nds.map((node: any) => {
            if (
              node.data.eventId === eventId ||
              node.data.blockchainNodeId?.toString() === eventId
            ) {
              return { ...node, data: { ...node.data, isRegenerating: false } };
            }
            return node;
          })
        );
      } finally {
        setRegeneratingEventId(null);
      }
    },
    [getStoredEvents, setStoredEvents, setNodes, regeneratingEventId, generationEnabled]
  );

  // Switch to a different version of a video on a node
  const handleSwitchVersion = useCallback(
    (eventId: string, versionIndex: number) => {
      if (!eventId) return;

      const eventsData = getStoredEvents();
      const eventData = eventsData[eventId];

      if (!eventData || !eventData.videoVersions) return;

      const versions = eventData.videoVersions as any[];
      let newVideoUrl: string;

      if (versionIndex === -1) {
        // Switch to latest (the current main video stored in videoUrl)
        // The "latest" is always stored as the main videoUrl
        // If we were on a historical version, the latest is still in videoUrl
        // because we only swap display, not the actual stored latest
        newVideoUrl = eventData.latestVideoUrl || eventData.videoUrl;
      } else if (versionIndex >= 0 && versionIndex < versions.length) {
        // Switch to a historical version
        newVideoUrl = versions[versionIndex].videoUrl;
      } else {
        return;
      }

      // Save the latest video URL if we haven't already (first time switching away from latest)
      if (!eventData.latestVideoUrl) {
        eventsData[eventId].latestVideoUrl = eventData.videoUrl;
      }

      // Update the display video URL and current index
      eventsData[eventId].videoUrl = newVideoUrl;
      eventsData[eventId].currentVersionIndex = versionIndex;
      setStoredEvents(eventsData);

      // Update the node
      setNodes((nds: any) =>
        nds.map((node: any) => {
          if (node.data.eventId === eventId || node.data.blockchainNodeId?.toString() === eventId) {
            return {
              ...node,
              data: {
                ...node.data,
                videoUrl: newVideoUrl,
                currentVersionIndex: versionIndex,
              },
            };
          }
          return node;
        })
      );
    },
    [getStoredEvents, setStoredEvents, setNodes]
  );

  // Duplicate the given nodes (by flow id). Takes the ids explicitly so the
  // single-node context-menu path doesn't depend on a `selectedNodeIds` state
  // update landing first.
  const duplicateNodes = useCallback(
    (sourceIds: ReadonlySet<string>) => {
      if (sourceIds.size === 0) return;

      const eventsData = getStoredEvents();

      const newNodes: Node<TimelineNodeData>[] = [];
      const newEdges: Edge[] = [];
      const idMapping: Record<string, string> = {}; // oldId -> newId
      const dupEventIdByFlowId: Record<string, string> = {}; // oldFlowId -> new eventId

      // First pass: create duplicated nodes with new IDs
      for (const nodeFlowId of sourceIds) {
        const node = nodesRef.current.find((n) => n.id === nodeFlowId);
        if (!node || !isSelectableScene(node)) continue;

        const eventId = node.data.eventId;
        if (!eventId) continue;

        // Generate a new unique ID
        const newEventId = `dup-${eventId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newFlowId = `local-node-${newEventId}`;
        idMapping[nodeFlowId] = newFlowId;

        // Position offset (below and to the right)
        const offsetX = 60;
        const offsetY = 180;

        const newPosition = { x: node.position.x + offsetX, y: node.position.y + offsetY };

        // Persist the copy so it survives a reload. Duplicating an on-chain node
        // usually has no local event record, and a draft only re-renders when it
        // has one with a videoUrl — so seed it from the node itself. Position is
        // the copy's own (the spread used to carry the source's, stacking the
        // copy on the original after reload).
        const sourceEventData = eventsData[eventId] ?? {
          description: node.data.description,
          videoUrl: node.data.videoUrl,
        };
        eventsData[newEventId] = {
          ...sourceEventData,
          eventId: newEventId,
          title: `${sourceEventData.title || node.data.label || `Event ${eventId}`} (copy)`,
          timestamp: Date.now(),
          position: newPosition,
          sourceNodeId: undefined, // resolved in the second pass
          canonOverride: undefined,
        };
        dupEventIdByFlowId[nodeFlowId] = newEventId;

        newNodes.push({
          id: newFlowId,
          type: 'timelineEvent',
          position: newPosition,
          data: {
            ...node.data,
            label: `${node.data.label} (copy)`,
            eventId: newEventId,
            blockchainNodeId: undefined, // Duplicated nodes are local-only
            displayName: newEventId,
            isRoot: false,
            isInCanonChain: false,
            isSelected: false,
            onAddScene: handleAddEvent,
            onEditScene: handleEditScene,
            onRegenerateScene: handleRegenerateScene,
            onSwitchVersion: handleSwitchVersion,
            onDeleteNode: handleDeleteNode,
          },
        });
      }

      // Second pass: recreate edges between duplicated nodes, and hang each
      // duplicated subtree root off its original parent — the same link
      // mergeDraftNodes rebuilds after a reload (via `sourceNodeId`).
      const currentEdges = edges;
      for (const edge of currentEdges) {
        const newSource = idMapping[edge.source];
        const newTarget = idMapping[edge.target];
        if (!newSource && newTarget) {
          const parent = nodesRef.current.find((n) => n.id === edge.source);
          if (parent?.data.nodeType === 'scene' && parent.data.eventId) {
            const dupEventId = dupEventIdByFlowId[edge.target];
            if (dupEventId) eventsData[dupEventId].sourceNodeId = parent.data.eventId;
            newEdges.push({
              id: `edge-dup-${edge.source}-${newTarget}`,
              source: edge.source,
              target: newTarget,
              animated: true,
              style: { stroke: '#8b5cf6', strokeWidth: 3 },
              markerEnd: { type: MarkerType.ArrowClosed, color: '#8b5cf6' },
            });
          }
        }
        if (newSource && newTarget) {
          const srcDup = dupEventIdByFlowId[edge.source];
          const dstDup = dupEventIdByFlowId[edge.target];
          if (srcDup && dstDup) eventsData[dstDup].sourceNodeId = srcDup;
          newEdges.push({
            id: `edge-dup-${newSource}-${newTarget}`,
            source: newSource,
            target: newTarget,
            animated: true,
            style: { stroke: '#8b5cf6', strokeWidth: 3 },
            markerEnd: {
              type: MarkerType.ArrowClosed,
              color: '#8b5cf6',
            },
          });
        }
      }

      // Save updated localStorage
      setStoredEvents(eventsData);

      // Add new nodes and edges to the flow, dropping the sources' native
      // selection along with `selectedNodeIds` so the two can't disagree.
      setNodes((nds: any) => [...applyNativeSelection(nds, new Set()), ...newNodes]);
      setEdges((eds: any) => [...eds, ...newEdges]);

      // Clear selection
      setSelectedNodeIds(new Set());
    },
    [
      edges,
      getStoredEvents,
      setStoredEvents,
      handleAddEvent,
      handleEditScene,
      handleRegenerateScene,
      handleSwitchVersion,
      handleDeleteNode,
      setNodes,
      setEdges,
    ]
  );

  // Duplicate every selected node
  const handleDuplicateSelected = useCallback(
    () => duplicateNodes(selectedNodeIds),
    [duplicateNodes, selectedNodeIds]
  );

  // ── Node Management Actions ──────────────────────────────────────────

  // Select all scene nodes
  const handleSelectAll = useCallback(() => {
    const sceneIds = new Set(nodes.filter((n: any) => isSelectableScene(n)).map((n: any) => n.id));
    setSelectedNodeIds(sceneIds);
    setNodes((nds: any) => applyNativeSelection(nds, sceneIds));
  }, [nodes, setNodes]);

  // Invert selection
  const handleInvertSelection = useCallback(() => {
    const sceneIds = nodes.filter((n: any) => isSelectableScene(n)).map((n: any) => n.id);
    const inverted = new Set(sceneIds.filter((nid: string) => !selectedNodeIds.has(nid)));
    setSelectedNodeIds(inverted);
    // Sync ReactFlow's native `selected` flag too — useOnSelectionChange
    // recomputes selectedNodeIds from these flags on nearly every node-store
    // update, so leaving them stale (as handleSelectAll/handleClearSelection
    // do not) let the very next incidental update snap the selection back to
    // the pre-invert set.
    setNodes((nds: any) => applyNativeSelection(nds, inverted));
  }, [nodes, selectedNodeIds, setNodes]);

  // Set canon on the given nodes and persist it in the event store (as
  // `canonOverride`) so it survives graph rebuilds and reloads — it used to
  // live only in React state and reverted on the next refetch.
  const applyCanon = useCallback(
    (flowIds: Set<string>, value: boolean) => {
      const eventsData = getStoredEvents();
      for (const n of nodesRef.current) {
        if (!flowIds.has(n.id) || n.data.nodeType !== 'scene' || !n.data.eventId) continue;
        eventsData[n.data.eventId] = {
          ...(eventsData[n.data.eventId] ?? { eventId: n.data.eventId }),
          canonOverride: value,
        };
      }
      setStoredEvents(eventsData);
      setNodes((nds: any) =>
        nds.map((n: any) =>
          flowIds.has(n.id) && n.data.nodeType === 'scene'
            ? { ...n, data: { ...n.data, isInCanonChain: value, isCanon: value } }
            : n
        )
      );
    },
    [getStoredEvents, setStoredEvents, setNodes]
  );

  // Toggle canon on selected nodes: if every selected node is canon, clear it;
  // otherwise set it on all (a mixed selection becomes uniform, not swapped).
  const handleToggleCanon = useCallback(() => {
    if (selectedNodeIds.size === 0) return;
    const selected = nodesRef.current.filter(
      (n: any) => selectedNodeIds.has(n.id) && n.data.nodeType === 'scene'
    );
    if (selected.length === 0) return;
    applyCanon(selectedNodeIds, !selected.every((n: any) => n.data.isInCanonChain));
  }, [selectedNodeIds, applyCanon]);

  // Toggle canon on a single node
  const handleToggleCanonSingle = useCallback(
    (nodeId: string) => {
      const node = nodesRef.current.find((n) => n.id === nodeId);
      if (!node) return;
      applyCanon(new Set([nodeId]), !node.data.isInCanonChain);
    },
    [applyCanon]
  );

  // Duplicate a single node (for context menu)
  const handleDuplicateSingle = useCallback(
    (nodeId: string) => {
      // Duplicate just this node. Going through handleDuplicateSelected here
      // (after a deferred setSelectedNodeIds) ran with the *previous* render's
      // selection: nothing happened with an empty selection, and it cloned the
      // wrong nodes when others were selected.
      duplicateNodes(new Set([nodeId]));
    },
    [duplicateNodes]
  );

  // Toggle select for outline panel
  const handleToggleSelect = useCallback(
    (nodeId: string) => {
      const node = nodesRef.current.find((n) => n.id === nodeId);
      if (!node || !isSelectableScene(node)) return;
      const next = new Set(selectedNodeIds);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      setSelectedNodeIds(next);
      // Keep ReactFlow's native flags in step, or the next canvas click drops
      // everything the outline panel selected.
      setNodes((nds: any) => applyNativeSelection(nds, next));
    },
    [selectedNodeIds, setNodes]
  );

  // Navigate to node (for outline panel and search)
  const handleNavigateToNode = useCallback(
    (node: Node<TimelineNodeData>) => {
      setCenter(node.position.x + 160, node.position.y + 136, {
        zoom: 1,
        duration: 500,
      });
      setSelectedNode(node);
    },
    [setCenter]
  );

  // Context menu handler
  const handleNodeContextMenu = useCallback((event: React.MouseEvent, node: Node) => {
    event.preventDefault();
    if (node.data.nodeType !== 'scene') return;
    setContextMenu({
      visible: true,
      x: event.clientX,
      y: event.clientY,
      nodeId: node.id,
    });
  }, []);

  // Create arc and assign selected nodes
  const handleCreateArcAndAssign = useCallback(
    (name: string) => {
      const arc = nodeArcs.addArc(name);
      if (selectedNodeIds.size > 0) {
        nodeArcs.addNodesToArc(arc.id, [...selectedNodeIds]);
      }
    },
    [nodeArcs, selectedNodeIds]
  );

  // Assign selected nodes to arc
  const handleAssignSelectedToArc = useCallback(
    (arcId: string) => {
      nodeArcs.addNodesToArc(arcId, [...selectedNodeIds]);
    },
    [nodeArcs, selectedNodeIds]
  );

  // ── Keyboard Shortcuts ────────────────────────────────────────────
  restoreNodesRef.current = (ns) => {
    // Bring the archive list + event cache in line with the restored graph
    // for every node a delete in this session touched: back on the canvas →
    // un-archive and restore its cached event (undo); gone again → re-archive
    // and drop it (redo). Otherwise the next graph rebuild re-hides it.
    if (Object.keys(deletedEventsRef.current).length > 0) {
      const present = new Set(ns.map((n) => n.data.eventId).filter(Boolean));
      const archived = getArchivedNodeIds();
      const eventsData = getStoredEvents();
      for (const [eventId, { stored, isBlockchain }] of Object.entries(deletedEventsRef.current)) {
        if (present.has(eventId)) {
          archived.delete(eventId);
          if (stored !== undefined) eventsData[eventId] = stored;
        } else {
          if (isBlockchain) archived.add(eventId);
          delete eventsData[eventId];
        }
      }
      saveArchivedNodeIds(archived);
      setStoredEvents(eventsData);
    }
    return ns.map((n) => {
      if (n.data.nodeType !== 'add') savePosition(n.id, n.position);
      n.data.onAddScene = handleAddEvent;
      if (n.data.nodeType !== 'add') {
        n.data.onEditScene = handleEditScene;
        n.data.onRegenerateScene = handleRegenerateScene;
        n.data.onSwitchVersion = handleSwitchVersion;
        n.data.onDeleteNode = handleDeleteNode;
      }
      return n;
    });
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName || '') ||
        !!target?.isContentEditable;

      // Don't fire canvas shortcuts (delete, duplicate, canon…) at the graph
      // behind an open modal.
      if (
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
        )
      ) {
        return;
      }

      // Ctrl/Cmd+K — search & filter
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setShowSearch((v) => !v);
        return;
      }

      // Ctrl/Cmd+A — select all scene nodes
      if ((e.metaKey || e.ctrlKey) && e.key === 'a' && !isInput) {
        e.preventDefault();
        handleSelectAll();
        return;
      }

      // Ctrl/Cmd+Z — undo, Ctrl/Cmd+Shift+Z / Ctrl+Y — redo. Shift makes
      // `e.key` uppercase ('Z'), so compare case-insensitively.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y' && !isInput) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !isInput) {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }

      // Skip remaining shortcuts if typing in an input
      if (isInput) return;

      // D — duplicate selected
      if (e.key === 'd' && !e.metaKey && !e.ctrlKey && selectedNodeIds.size > 0) {
        e.preventDefault();
        handleDuplicateSelected();
        return;
      }

      // C — toggle canon on selected
      if (e.key === 'c' && !e.metaKey && !e.ctrlKey && selectedNodeIds.size > 0) {
        e.preventDefault();
        handleToggleCanon();
        return;
      }

      // E — edit selected node (single selection)
      if (e.key === 'e' && !e.metaKey && !e.ctrlKey && selectedNodeIds.size === 1) {
        e.preventDefault();
        const nodeId = [...selectedNodeIds][0];
        const node = nodesRef.current.find((n) => n.id === nodeId);
        if (node?.data.eventId) handleEditScene(node.data.eventId);
        return;
      }

      // / — all tools
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShowCommandPalette(true);
        return;
      }

      // T — AI tools for the selected scene
      if (e.key === 't' && !e.metaKey && !e.ctrlKey && selectedNodeIds.size === 1) {
        e.preventDefault();
        const nodeId = [...selectedNodeIds][0];
        openSceneTools(nodesRef.current.find((n) => n.id === nodeId)?.data.eventId);
        return;
      }

      // O — toggle outline panel
      if (e.key === 'o' && !e.metaKey && !e.ctrlKey) {
        setShowOutlinePanel((v) => !v);
        return;
      }

      // G — assign to arc (opens context for arc assignment)
      if (e.key === 'g' && !e.metaKey && !e.ctrlKey && selectedNodeIds.size > 0) {
        if (nodeArcs.arcs.length === 1) {
          nodeArcs.addNodesToArc(nodeArcs.arcs[0].id, [...selectedNodeIds]);
        } else {
          toast(
            nodeArcs.arcs.length === 0
              ? 'Create an arc first (selection toolbar → arcs)'
              : 'Multiple arcs — use the selection toolbar or right-click to pick one'
          );
        }
        return;
      }

      // F — fit view
      if ((e.key === 'f' || e.key === '0') && !e.metaKey && !e.ctrlKey) {
        fitSelectionOrAll();
        return;
      }

      // 1 — zoom to 100%
      if (e.key === '1' && !e.metaKey && !e.ctrlKey) {
        zoomToActualSize();
        return;
      }

      // + / = — zoom in
      if (e.key === '+' || e.key === '=') {
        zoomIn({ duration: 200 });
        return;
      }

      // - — zoom out
      if (e.key === '-') {
        zoomOut({ duration: 200 });
        return;
      }

      // Delete / Backspace — delete selected nodes
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedNodeIds.size > 0) {
        e.preventDefault();
        setConfirmDialog({
          title: 'Delete selected events?',
          description: `Remove ${selectedNodeIds.size} selected event${selectedNodeIds.size > 1 ? 's' : ''} from your timeline? On-chain nodes are only hidden in this browser; local drafts are permanently removed.`,
          confirmLabel: 'Delete',
          onConfirm: handleDeleteSelected,
        });
        return;
      }

      // Escape — close panels, clear selection
      if (e.key === 'Escape') {
        if (contextMenu.visible) {
          setContextMenu((c) => ({ ...c, visible: false }));
        } else if (showSearch) {
          setShowSearch(false);
          setSearchQuery('');
          nodeFilter.clearFilter();
        } else if (selectedNodeIds.size > 0) {
          handleClearSelection();
        }
        return;
      }

      // ? — toggle shortcuts help
      if (e.key === '?') {
        setShowShortcutsHelp((v) => !v);
        return;
      }

      // N — add a new node
      if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        handleAddSceneFromToolbar();
        return;
      }

      // H — hand (pan) tool
      if (e.key === 'h' && !e.metaKey && !e.ctrlKey) {
        setCanvasTool('hand');
        return;
      }

      // V — select tool
      if (e.key === 'v' && !e.metaKey && !e.ctrlKey) {
        setCanvasTool('select');
        return;
      }

      // M — toggle minimap
      if (e.key === 'm') {
        setShowMiniMap((v) => {
          if (v) setShowMiniMapSettings(false);
          return !v;
        });
        return;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    fitSelectionOrAll,
    zoomToActualSize,
    zoomIn,
    zoomOut,
    handleUndo,
    handleRedo,
    handleClearSelection,
    handleSelectAll,
    handleDuplicateSelected,
    handleToggleCanon,
    handleEditScene,
    openSceneTools,
    handleAddSceneFromToolbar,
    handleDeleteSelected,
    selectedNodeIds,
    showSearch,
    contextMenu.visible,
    nodeArcs,
    nodeFilter,
  ]);

  // Handle file selection for edit video
  const handleEditVideoFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('video/')) {
      toast.error('Please select a video file');
      return;
    }
    if (file.size > 200 * 1024 * 1024) {
      toast.error('File too large (max 200MB)');
      return;
    }
    setEditVideoFile(file);
    setEditVideoPreview(URL.createObjectURL(file));
    setEditVideoUrl(''); // Clear URL input when file is selected
  }, []);

  // Give a scene a new video: the old clip becomes a version, and both the
  // stored event and the canvas node are updated.
  const applySceneVideo = useCallback(
    (eventId: string, newVideoUrl: string, opts: { model?: string; resetTrim?: boolean } = {}) => {
      const isTarget = (n: any) =>
        n.data.eventId === eventId || n.data.blockchainNodeId?.toString() === eventId;
      const eventsData = getStoredEvents();
      const next = replaceSceneVideo({
        eventId,
        existing: eventsData[eventId],
        newVideoUrl,
        currentVideoUrl: nodesRef.current.find(isTarget)?.data.videoUrl,
        ...opts,
      });
      eventsData[eventId] = next;
      setStoredEvents(eventsData);

      const videoVersions = next.videoVersions.map((v) => ({
        videoUrl: v.videoUrl,
        versionNumber: v.versionNumber,
        generatedAt: v.generatedAt,
        model: v.model,
      }));
      setNodes((nds: any) =>
        nds.map((node: any) =>
          isTarget(node)
            ? {
                ...node,
                data: {
                  ...node.data,
                  videoUrl: newVideoUrl,
                  videoVersions: videoVersions.length > 0 ? videoVersions : undefined,
                  currentVersionIndex: -1,
                  ...(opts.resetTrim ? { trimStart: undefined, trimEnd: undefined } : {}),
                },
              }
            : node
        )
      );
    },
    [getStoredEvents, setStoredEvents, setNodes]
  );

  // ── AI tools ──────────────────────────────────────────────────────

  const showSceneTools =
    !!toolsEventId && !showGovernanceSidebar && !showCreatorsRoom && !showCastManager;
  const visibleToolsEventIdRef = useRef<string | null>(null);
  visibleToolsEventIdRef.current = showSceneTools ? toolsEventId : null;

  const handleToolResult = useCallback(
    (result: Omit<SceneToolResult, 'id'>) => {
      const full = { ...result, id: crypto.randomUUID() };
      setToolResults((prev) => [full, ...prev]);
      // The panel may have been closed, covered or moved to another scene meanwhile.
      if (visibleToolsEventIdRef.current !== result.eventId) {
        toast.success(`${result.label} is ready`, {
          action: { label: 'Show', onClick: () => openSceneTools(result.eventId) },
        });
      }
    },
    [openSceneTools]
  );

  const dismissToolResult = useCallback((resultId: string) => {
    setToolResults((prev) => prev.filter((r) => r.id !== resultId));
  }, []);

  const handleToolReplaceVideo = useCallback(
    (result: SceneToolResult) => {
      applySceneVideo(result.eventId, result.url, { model: result.label, resetTrim: true });
      dismissToolResult(result.id);
      toast.success('Scene video replaced', {
        description: 'The previous video is still in this scene’s versions.',
      });
    },
    [applySceneVideo, dismissToolResult]
  );

  // Hand the result to the create panel, so the new scene gets a title and
  // goes through the same save path as any other scene.
  const handleToolAddAsNextScene = useCallback(
    (result: SceneToolResult) => {
      handleAddEvent('after', result.eventId);
      if (result.kind === 'video') setGeneratedVideoUrl(result.url);
      else setGeneratedImageUrl(result.url);
      setShowVideoStep(true);
    },
    [handleAddEvent]
  );

  // Save edited video — upload file if needed, then update localStorage + node
  const handleSaveEditVideo = useCallback(async () => {
    if (!editingEventId) return;

    let finalUrl = editVideoUrl.trim();

    // If a file was selected, upload it first
    if (editVideoFile) {
      setIsUploadingEditVideo(true);
      try {
        const serverUrl = import.meta.env.VITE_SERVER_URL || '';

        // Verify session
        const meRes = await fetch(`${serverUrl}/auth/me`, { credentials: 'include' });
        if (!meRes.ok || !(await meRes.json()).authenticated) {
          toast.error('Session expired. Please sign in again.');
          setIsUploadingEditVideo(false);
          return;
        }

        const formData = new FormData();
        formData.append('file', editVideoFile);

        const response = await fetch(`${serverUrl}/api/upload`, {
          method: 'POST',
          body: formData,
          credentials: 'include',
        });

        if (!response.ok) throw new Error('Upload failed');

        const { manifest } = await response.json();
        const url = manifest?.uploads?.[0]?.url;
        if (!url) throw new Error('No URL returned from upload');
        finalUrl = url;
      } catch (error) {
        toast.error('Failed to upload video', {
          description: error instanceof Error ? error.message : 'Unknown error',
        });
        setIsUploadingEditVideo(false);
        return;
      }
      setIsUploadingEditVideo(false);
    }

    if (!finalUrl) {
      toast.error('Please provide a video URL or upload a file');
      return;
    }

    applySceneVideo(editingEventId, finalUrl);

    // Close dialog
    setEditVideoDialogOpen(false);
    setEditingEventId(null);
    setEditVideoUrl('');
    setEditVideoFile(null);
    setEditVideoPreview(null);
  }, [editingEventId, editVideoUrl, editVideoFile, applySceneVideo]);

  // Remove video from a node without deleting the node itself
  const handleRemoveVideo = useCallback(() => {
    if (!editingEventId) return;

    // Clear from localStorage
    // Tombstone rather than delete: dropping `videoUrl` alone let the on-chain
    // URL reappear on the next rebuild and made drafts (which require a
    // videoUrl to render) vanish on reload.
    const eventsData = getStoredEvents();
    const existing = eventsData[editingEventId] ?? { eventId: editingEventId };
    eventsData[editingEventId] = {
      ...existing,
      videoRemoved: true,
      videoUrl: undefined,
      latestVideoUrl: undefined,
      timestamp: Date.now(),
    };
    setStoredEvents(eventsData);

    // Clear videoUrl from the node
    setNodes((nds: any) =>
      nds.map((node: any) => {
        const nodeEventId = node.data.eventId;
        const nodeBlockchainId = node.data.blockchainNodeId?.toString();
        if (nodeEventId === editingEventId || nodeBlockchainId === editingEventId) {
          return {
            ...node,
            data: {
              ...node.data,
              videoUrl: undefined,
            },
          };
        }
        return node;
      })
    );

    // Close dialog
    setEditVideoDialogOpen(false);
    setEditingEventId(null);
    setEditVideoUrl('');
    setEditVideoFile(null);
    setEditVideoPreview(null);
  }, [editingEventId, getStoredEvents, setStoredEvents, setNodes]);

  // Delete the entire event node from the dialog
  const handleDeleteFromDialog = useCallback(() => {
    if (!editingEventId) return;
    const eventIdToDelete = editingEventId;

    setConfirmDialog({
      title: 'Delete event?',
      description:
        'Remove this event from your timeline? On-chain nodes are only hidden in this browser; local drafts are permanently removed.',
      confirmLabel: 'Delete',
      onConfirm: () => {
        handleDeleteNode(eventIdToDelete);

        // Close dialog
        setEditVideoDialogOpen(false);
        setEditingEventId(null);
        setEditVideoUrl('');
        setEditVideoFile(null);
        setEditVideoPreview(null);
      },
    });
  }, [editingEventId, handleDeleteNode]);

  // Handle selecting a generation from the panel — pre-fills dialog with video ready to save
  const handleSelectGeneration = useCallback(
    (gen: {
      videoUrl: string;
      title: string;
      description: string;
      generationId: string;
      model: string;
    }) => {
      setAdditionType('after');
      setSourceNodeId(null);
      setVideoTitle(gen.title);
      setVideoDescription(gen.description);
      setGeneratedVideoUrl(gen.videoUrl);
      setGeneratedImageUrl(null);
      setShowVideoStep(true);
      setUploadedUrl(null);
      setContractSaved(false);
      setIsSavingToContract(false);
      setStatusMessage({
        type: 'info',
        title: 'Video Loaded',
        description: `Loaded "${gen.title.slice(0, 40)}..." from generations. Save to timeline to commit on-chain.`,
      });
      setShowGenerationsPanel(false);
      setShowVideoDialog(true);
    },
    []
  );

  // Handle drop from generations panel onto the ReactFlow canvas
  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const data = event.dataTransfer.getData('application/json');
      if (!data) return;
      try {
        const gen = JSON.parse(data);
        if (gen.videoUrl) {
          handleSelectGeneration(gen);
        }
      } catch {
        // Not a valid generation drop
      }
    },
    [handleSelectGeneration]
  );

  const handleDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  // Handle creating actual event after dialog submission - Keep universe branch logic
  const handleCreateEvent = useCallback(
    (completedVideoUrl?: string) => {
      const videoUrl = completedVideoUrl ?? generatedVideoUrl;
      const eventTitle =
        videoTitle.trim() ||
        (completedVideoUrl ? videoDescription.trim().slice(0, 80) || 'Untitled scene' : '');
      if (!eventTitle || !videoUrl) return;

      // Find source node if specified
      const sourceNode = sourceNodeId
        ? nodes.find((n) => n.data.eventId === sourceNodeId || n.id === sourceNodeId)
        : null;
      const lastEventNode = nodes.filter((n: any) => n.data.nodeType === 'scene').pop();
      const referenceNode = sourceNode || lastEventNode;

      // Allocate an id that can't collide with anything already in play: canvas
      // nodes, locally stored events (incl. drafts not on the canvas), or the
      // on-chain ids. See lib/sceneEventId.ts.
      const existingIds = new Set<string>();
      for (const n of nodes) {
        if (n.data.eventId) existingIds.add(String(n.data.eventId));
        existingIds.add(n.id);
      }
      for (const k of Object.keys(getStoredEvents())) existingIds.add(k);
      for (const nid of graphData.nodeIds) existingIds.add(normalizeNodeId(nid).toString());

      const sceneNodesForId = nodes.filter((n: any) => n.data.nodeType === 'scene');
      const rightmostScene = sceneNodesForId.reduce<any>(
        (latest, node: any) => (!latest || node.position.x > latest.position.x ? node : latest),
        null
      );
      const newEventId = nextSceneEventId({
        additionType,
        sourceEventId: sourceNode?.data.eventId?.toString() ?? sourceNodeId,
        lastEventId: rightmostScene?.data.eventId?.toString() ?? null,
        existingIds,
      });
      const newAddId = `add-${newEventId}`;

      // Position: branches stack under the source's existing children (counted
      // from the current edges), linear additions go one column right.
      const sourceChildCount = sourceNode
        ? nodes.filter(
            (n: any) =>
              n.data.nodeType === 'scene' &&
              edges.some((e) => e.source === sourceNode.id && e.target === n.id)
          ).length
        : 0;
      const { event: newEventPosition, add: newAddPosition } = getNewNodePosition({
        additionType,
        source: sourceNode ?? null,
        reference: referenceNode ?? null,
        sourceChildCount,
      });

      // Generate user-friendly display name - Keep it simple for universe branch
      const displayName = newEventId;

      // Create new event node
      const newEventNode: Node<TimelineNodeData> = {
        id: newEventId,
        type: 'timelineEvent',
        position: newEventPosition,
        data: {
          label: eventTitle,
          description: videoDescription,
          videoUrl,
          timelineColor: additionType === 'branch' ? '#f59e0b' : '#10b981',
          nodeType: 'scene',
          eventId: newEventId,
          displayName: displayName, // User-friendly display name
          timelineId: `timeline-${id}`,
          universeId: id,
          onAddScene: handleAddEvent,
          onEditScene: handleEditScene,
          onRegenerateScene: handleRegenerateScene,
          onSwitchVersion: handleSwitchVersion,
          onDeleteNode: handleDeleteNode,
          isSelected: false,
        },
      };

      // Create new add button node
      const newAddNode: Node<TimelineNodeData> = {
        id: newAddId,
        type: 'timelineEvent',
        position: newAddPosition,
        data: {
          label: '',
          description: '',
          nodeType: 'add',
          onAddScene: handleAddEvent,
        },
      };

      // Create edges
      const newEdges: Edge[] = [];
      const edgeColor = additionType === 'branch' ? '#f59e0b' : '#10b981';

      if (referenceNode) {
        newEdges.push({
          id: `edge-${referenceNode.id}-${newEventId}`,
          source: referenceNode.id,
          target: newEventId,
          animated: true,
          style: { stroke: edgeColor, strokeWidth: 3 },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: edgeColor,
          },
        });
      }

      newEdges.push({
        id: `edge-${newEventId}-${newAddId}`,
        source: newEventId,
        target: newAddId,
        animated: true,
        style: { stroke: '#cbd5e1', strokeDasharray: '8,8' },
      });

      // For linear addition, remove old add nodes. For branches, keep everything
      let filteredNodes = nodes;
      let filteredEdges = edges;

      if (additionType === 'after') {
        // Linear addition: remove all existing add nodes and their edges
        filteredNodes = nodes.filter((n: any) => n.data.nodeType !== 'add');
        filteredEdges = edges.filter(
          (e: any) =>
            !nodes.some(
              (n: any) => n.data.nodeType === 'add' && (e.source === n.id || e.target === n.id)
            )
        );
      }
      // For branches: keep all existing nodes and just add the new ones

      focusNodeIdRef.current = newEventId;
      setNodes([...filteredNodes, newEventNode as any, newAddNode as any]);
      setEdges([...filteredEdges, ...newEdges]);
      setEventCounter((prev) => prev + 1);

      // Save event data to localStorage for ALL events (not just branched)

      // Save ALL events to localStorage for now (easier debugging)
      const eventData = {
        eventId: newEventId,
        title: eventTitle,
        description: videoDescription,
        videoUrl,
        imageUrl: generatedImageUrl,

        // Characters used in this event
        characterIds: selectedCharacters, // Array of character IDs
        characterNames:
          selectedCharacters.length > 0 && charactersData?.characters
            ? charactersData.characters
                .filter((c: any) => selectedCharacters.includes(c.id))
                .map((c: any) => c.character_name)
            : [],

        // Generation prompts and settings
        imagePrompt: videoDescription, // The prompt used for image generation
        videoPrompt: videoPrompt || videoDescription, // Video animation prompt
        negativePrompt: negativePrompt || '', // Negative prompt for filtering unwanted content

        // Model and settings used
        videoModel: selectedVideoModel, // Which AI model was used (veo3, kling, wan25, sora)
        videoDuration: selectedVideoDuration, // Video duration in seconds
        videoRatio: videoRatio, // Aspect ratio (16:9, 9:16, 1:1)
        imageFormat: imageFormat, // Image format used

        // Music/Soundtrack
        soundtrackUrl: soundtrackUrl || '', // Music track URL
        soundtrackName: soundtrackName || '', // Track name/title

        sourceNodeId: sourceNodeId,
        additionType: additionType,
        timestamp: Date.now(),
        position: newEventPosition,
      };

      // Store in universe-specific localStorage
      const eventsData = getStoredEvents();

      eventsData[newEventId] = eventData;
      setStoredEvents(eventsData);

      // Close dialog and reset
      setShowVideoDialog(false);
      setVideoTitle('');
      setVideoDescription('');
      setSourceNodeId(null);
      setGeneratedImageUrl(null);
      setGeneratedVideoUrl(null);
      setShowVideoStep(false);
    },
    [
      nodes,
      edges,
      eventCounter,
      id,
      videoTitle,
      videoDescription,
      additionType,
      sourceNodeId,
      handleAddEvent,
      handleEditScene,
      handleRegenerateScene,
      handleSwitchVersion,
      handleDeleteNode,
      generatedVideoUrl,
      generatedImageUrl,
      getStoredEvents,
      setStoredEvents,
      graphData.nodeIds,
    ]
  );

  useEffect(() => {
    createNodeFromGeneratedVideoRef.current = (videoUrl) => {
      handleCreateEvent(videoUrl);
      toast.success('Video generated and added to the timeline', {
        description: 'Your new scene is ready in the editor.',
      });
    };
  }, [handleCreateEvent]);

  // A failed off-chain node fetch otherwise renders as a silently empty canvas.
  useEffect(() => {
    if (!isOffChainError) return;
    console.error(`[universe ${id}] offChainNodes.list failed`, offChainError);
    toast.error("Couldn't load this universe's nodes", {
      description: 'The node list failed to load, so the canvas may look empty. Try reloading.',
    });
  }, [isOffChainError, offChainError, id]);

  // Convert blockchain data to timeline nodes
  useEffect(() => {
    if (!graphData.nodeIds.length) return;

    const blockchainNodes: Node<TimelineNodeData>[] = [];
    const blockchainEdges: Edge[] = [];

    // Load archived (soft-deleted) node IDs. Guard against a stale or
    // accidental "archive everything" (e.g. Select-All → Delete, then a
    // reload) — archived ids live only in this browser's localStorage, there
    // is no UI to view or restore them, and the rebuild below silently drops
    // every match. If the archive list covers every node the universe
    // actually has, the editor canvas goes permanently blank with no error,
    // reading as data loss (the public /watch page is unaffected — it never
    // consults this key). When that happens, ignore the archive list for
    // this render so the real nodes come back.
    const storedArchivedNodeIds = getArchivedNodeIds();
    const { archivedNodeIds, wouldHideEveryNode } = resolveArchivedNodeIds({
      storedArchivedNodeIds,
      allNodeIds: graphData.nodeIds,
    });
    if (wouldHideEveryNode) {
      console.warn(
        `[universe ${id}] local archive list covers all ${graphData.nodeIds.length} node(s); ignoring it so the canvas isn't blank. Clear localStorage key "universe_archived_nodes_${id}" to reset.`
      );
    }

    // Calculate tree layout using utility
    const layout = calculateTreeLayout(
      graphData.nodeIds,
      graphData.previousNodes,
      TIMELINE_LAYOUT_CONFIG
    );

    // Load locally-saved event data (has resolved URLs and descriptions)
    const localEvents: Record<string, any> = getStoredEvents();

    // Scene node + edge construction (pure — see lib/timelineFlowGraph.ts).
    const scene = buildSceneFlowGraph({
      graphData,
      layout,
      archivedNodeIds,
      localEvents,
      universeId: finalUniverse?.id || id,
      getSegmentCount: (nodeId) => {
        try {
          const segData = localStorage.getItem(
            `event_segments_${finalUniverse?.id || id}_${nodeId}`
          );
          return segData ? JSON.parse(segData).length : 0;
        } catch {
          return 0;
        }
      },
    });

    // Merge unsaved local drafts, then append the trailing "add scene" node —
    // both pure (see lib/timelineFlowGraph.ts). handleCreateEvent() drops a
    // freshly generated clip onto the canvas before it has an on-chain id;
    // without the draft merge it would vanish on the next graphData refetch
    // (the original "clip disappeared" bug).
    const onChainNodeIds = new Set(
      graphData.nodeIds.map((nodeIdStr) => normalizeNodeId(nodeIdStr).toString())
    );
    const withDrafts = mergeDraftNodes({
      nodes: scene.nodes,
      edges: scene.edges,
      localEvents,
      onChainNodeIds,
      universeId: finalUniverse?.id || id,
      timelineId: `timeline-${id}`,
    });
    // Overlay saved positions BEFORE appending the trailing "+" so it anchors
    // to where the last scene actually sits. Placing it from the computed
    // layout (or a stale saved spot of its own) left it thousands of px away
    // behind a long, undeletable dashed edge once scenes had been moved.
    const withAddNode = appendAddFinalNode({
      nodes: applySavedPositions(withDrafts.nodes),
      edges: withDrafts.edges,
    });

    // Attach the live per-node action callbacks the pure builders leave off.
    // Scene/draft nodes get the full set; the trailing "add" node only adds.
    for (const n of withAddNode.nodes) {
      n.data.onAddScene = handleAddEvent;
      if (n.data.nodeType !== 'add') {
        n.data.onEditScene = handleEditScene;
        n.data.onRegenerateScene = handleRegenerateScene;
        n.data.onSwitchVersion = handleSwitchVersion;
        n.data.onDeleteNode = handleDeleteNode;
      }
    }

    blockchainNodes.push(...withAddNode.nodes);
    blockchainEdges.push(...withAddNode.edges);

    // Re-inject the in-flight "Generating…" placeholder, if any — this effect
    // rebuilds `nodes` wholesale from graphData/localStorage and would
    // otherwise drop it (e.g. on a graphData refetch mid-generation).
    const nextNodes = blockchainNodes;
    const pending = pendingVideoNodeRef.current;
    const finalNodes =
      pending && !nextNodes.some((n) => n.id === pending.id) ? [...nextNodes, pending] : nextNodes;
    setNodes(finalNodes as any);
    setEdges(blockchainEdges);
    setEventCounter(graphData.nodeIds.length + 1);

    // Re-fit the viewport only when the node set actually changed (added,
    // removed, or first load) — not on every rebuild of this effect, which
    // fires far more often than the visible graph actually changes (see
    // lastFitSignatureRef above).
    const fitSignature = finalNodes
      .map((n) => n.id)
      .sort()
      .join(',');
    if (lastFitSignatureRef.current !== fitSignature) {
      lastFitSignatureRef.current = fitSignature;

      // If this rebuild was triggered by a node the user was just working on
      // (e.g. a video finished uploading/generating), keep the viewport
      // hovering over that node instead of zooming out to fit everything.
      const focusNodeId = focusNodeIdRef.current;
      const focusNode = focusNodeId ? finalNodes.find((n) => n.id === focusNodeId) : undefined;
      if (focusNode) {
        focusNodeIdRef.current = null;
        requestAnimationFrame(() => {
          setCenter(focusNode.position.x + 160, focusNode.position.y + 136, {
            zoom: 1,
            duration: 400,
          });
        });
      } else {
        requestAnimationFrame(() => {
          // Cap at 100% — an uncapped fitView snaps to the canvas's maxZoom
          // (2x) on a sparse graph (e.g. a universe with only one or two
          // nodes), which reads as the editor "opening zoomed in" instead of
          // a normal fitted view.
          fitView({ padding: 0.15, duration: 300, maxZoom: 1 });
        });
      }
    }
  }, [
    graphData,
    finalUniverse?.id,
    id,
    handleAddEvent,
    handleEditScene,
    handleRegenerateScene,
    handleSwitchVersion,
    handleDeleteNode,
    getArchivedNodeIds,
    getStoredEvents,
    fitView,
    setCenter,
    applySavedPositions,
  ]);

  // Media-loading diagnostics — probes every node's resolved gateway
  // candidates and logs a copy-pasteable report. Auto-runs in dev builds
  // (this is what a "content failing to load" bug report should be built
  // from instead of a live repro session); always registers the manual
  // `window.__loarIpfsDiag()` trigger so it can be run on demand in any
  // build, including prod, without probing every visitor's browser.
  useEffect(() => {
    if (!graphData.nodeIds.length) return;
    registerIpfsDiagRerun(graphData, id);
    if (import.meta.env.DEV) {
      void runIpfsNodeDiagnostics(graphData, id);
    }
  }, [graphData, id]);

  // Handle connections between nodes
  const onConnect = useCallback(
    (connection: Connection) => {
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            animated: true,
            style: { stroke: '#10b981' },
            markerEnd: {
              type: MarkerType.ArrowClosed,
              color: '#10b981',
            },
          },
          eds
        )
      );
    },
    [setEdges]
  );

  // Sync isSelected + dimmed flags on node data when selection/filter changes.
  // Return the *same* array reference when nothing actually changed so this
  // doesn't push a no-op node-store update on every selection tick (which
  // ReactFlow would report back through useOnSelectionChange).
  useEffect(() => {
    setNodes((nds: any) => {
      let changed = false;
      const next = nds.map((n: any) => {
        const shouldBeSelected = selectedNodeIds.has(n.id);
        const shouldBeDimmed =
          nodeFilter.matchingNodeIds !== null &&
          !nodeFilter.matchingNodeIds.has(n.id) &&
          n.data.nodeType === 'scene';
        if (n.data.isSelected !== shouldBeSelected || n.data.dimmed !== shouldBeDimmed) {
          changed = true;
          return {
            ...n,
            data: { ...n.data, isSelected: shouldBeSelected, dimmed: shouldBeDimmed },
          };
        }
        return n;
      });
      return changed ? next : nds;
    });
  }, [selectedNodeIds, nodeFilter.matchingNodeIds, setNodes]);

  // `selectedNode` is a snapshot taken at click time, so the scene panel kept
  // showing pre-edit data (regenerated video, canon flag, title…) and stayed
  // open on a node that had since been deleted / undone away. Re-point it at
  // the live node each time the node list changes, or clear it if it's gone.
  useEffect(() => {
    setSelectedNode((prev) => {
      if (!prev) return prev;
      const live = nodes.find((n) => n.id === prev.id);
      return live ?? null;
    });
  }, [nodes]);

  // Handle node selection — shift+click toggles multi-select without navigating
  const onNodeClick = useCallback((event: React.MouseEvent, node: any) => {
    // Still-generating placeholder — total no-op, same as the old
    // per-node handler. Checked first (before shift-toggle too) so a
    // pending node can't be shift-selected into a bulk op, and never
    // opens the scene panel with nothing real to show/save.
    if (node.data.isPending) return;

    // Shift+click = toggle selection, don't navigate. ReactFlow (multiSelectionKeyCode
    // ="Shift" below) already toggles the node's own `selected` flag *before* this
    // handler runs — the `node` we're given here already reflects the post-toggle
    // value. Mirror that into `selectedNodeIds` directly (don't invert `prev`,
    // that's what double-toggled it and cancelled the click out — see git history)
    // so the bulk-actions toolbar and highlight update on this same click instead
    // of waiting a render for the useOnSelectionChange round-trip.
    if (event.shiftKey && node.data.nodeType === 'scene') {
      setSelectedNodeIds((prev) => {
        const alreadyIn = prev.has(node.id);
        if (alreadyIn === !!node.selected) return prev;
        const next = new Set(prev);
        if (node.selected) {
          next.add(node.id);
        } else {
          next.delete(node.id);
        }
        return next;
      });
      return;
    }

    setSelectedNode(node);
    if (node.data.nodeType === 'scene') {
      setSelectedEventTitle(node.data.label);
      // Extract description string from object if needed
      const rawDesc = node.data.description;
      const description =
        rawDesc && typeof rawDesc === 'object' && 'description' in rawDesc
          ? String((rawDesc as any).description)
          : String(rawDesc || '');
      setSelectedEventDescription(description);
      // A plain click opens the node in-place — the scene panel on the right
      // (with its top toolbar: open full page, edit video, regenerate,
      // delete) is driven off `selectedNode`. It used to navigate straight
      // to /event/<universe>/<node>, which yanked the user off the timeline
      // before they could see or edit anything. Full-page navigation now
      // lives on the panel's "Open" button (see openSelectedNodeEventPage).
    }
  }, []);

  // Resolve a scene node to its /event/<universe>/<eventId> page and go there.
  // Shared by the scene panel's toolbar. `blockchainNodeId !== undefined`
  // (not `||`) so a genesis/root node with id 0 doesn't fall through to
  // eventId; draft branch ids get one trailing letter stripped (e.g. "4b" →
  // "4", "4bb" → "4b") so we land on the nearest already-saved page.
  const openSelectedNodeEventPage = useCallback(
    (node: Node<TimelineNodeData> | null) => {
      if (!node || node.data.nodeType !== 'scene') return;
      const universeId = node.data.universeId || id;
      let eventId: string | number | undefined =
        node.data.blockchainNodeId !== undefined ? node.data.blockchainNodeId : node.data.eventId;
      if (typeof eventId === 'string') {
        eventId = eventId.replace(/[a-z]$/i, '') || eventId;
      }
      if (eventId !== undefined && eventId !== '' && universeId) {
        navigate({ to: `/event/${universeId}/${eventId}` });
      }
    },
    [id, navigate]
  );

  // Update selected node data
  const updateSelectedNode = useCallback(() => {
    if (selectedNode && selectedNode.data.nodeType === 'scene') {
      setNodes((nds: any) =>
        nds.map((node: any) =>
          node.id === selectedNode.id
            ? {
                ...node,
                data: {
                  ...node.data,
                  label: selectedEventTitle,
                  description: selectedEventDescription,
                },
              }
            : node
        )
      );
    }
  }, [selectedNode, selectedEventTitle, selectedEventDescription, setNodes]);

  // Not found state - only for non-blockchain universes
  if (!isBlockchainUniverse && !finalUniverse) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <h1 className="text-2xl font-bold mb-4">Universe Not Found</h1>
          <p className="text-muted-foreground mb-6">
            The universe with ID "{id}" could not be found.
          </p>
          <Button asChild>
            <Link to="/market">← Back to Market</Link>
          </Button>
        </div>
      </div>
    );
  }

  // Loading state
  // NOTE: this used to gate on the static `isBlockchainUniverse` heuristic
  // (id.startsWith('0x')) rather than the resolved on/off-chain mode. Once
  // the universe doc loaded, `isOnChain` flips to `false` for off-chain
  // universes that merely have a 0x-looking id (e.g. script-seeded fun-mode
  // universes) — which disables the on-chain reads and makes
  // isLoadingLeaves/isLoadingFullGraph both false immediately, releasing
  // this spinner before the off-chain fetch (offChainNodes.list) had even
  // started. The canvas would then render with zero nodes for an instant
  // before real data arrived, reading as nodes "disappearing right away".
  // `isLoadingAny` (from useUniverseBlockchain) already accounts for
  // whichever branch — on-chain or off-chain — is actually active.
  //
  // The extra `isOnChain === undefined` gate matters for ids that merely
  // *look* on-chain (start with 0x) but are script-seeded fun-mode
  // universes: until the universe doc lands, `isOnChain` is undefined and
  // the hook runs in on-chain mode, firing contract reads against the id as
  // if it were a Timeline contract. When the doc resolves `isOnChain` flips
  // to false and the hook hard-switches its data source to the off-chain
  // node list. Without this gate the canvas renders once in on-chain mode
  // (briefly showing stale/partial nodes from an earlier deploy, then
  // nothing) before the off-chain list arrives — the reported "content
  // loads, nodes vanish, then everything pops back in" flash.
  if (isLoadingUniverse || (isBlockchainUniverse && isOnChain === undefined) || isLoadingAny) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p>Loading universe timeline...</p>
        </div>
      </div>
    );
  }

  // On-chain graph fetch failed — this used to render an *empty* canvas with
  // zero indication anything had gone wrong (isError/graphError were fetched
  // by useUniverseBlockchain but never read here). The most common trigger:
  // `getFullGraph()` hard-reverts once a universe passes 500 total nodes
  // ever created (Universe.sol), and if this universe's contract predates
  // the getGraphPage() pagination fallback, that fallback fails too — see
  // graphErrorReason's doc comment in useUniverseBlockchain.ts.
  // Guard on `isOnChain` too: a universe that resolved to off-chain mode has
  // no meaningful on-chain graph error (see useUniverseBlockchain, which now
  // masks this — belt-and-braces here so a future regression there can't
  // blank the editor for off-chain fun-mode universes).
  if (isGraphError && isOnChain) {
    const isLegacyContract = graphErrorReason === 'pagination-unsupported';
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center space-y-4 max-w-md px-6">
          <p className="text-lg font-medium">Couldn&apos;t load this universe&apos;s story graph</p>
          <p className="text-sm text-muted-foreground">
            {isLegacyContract
              ? "This universe has grown too large for its deployed contract's data reader, and its on-chain contract doesn't support the newer paginated one either. Retrying won't help — this needs a fix on our end."
              : 'The on-chain data provider returned an error. This is usually transient (a rate-limited or momentarily unreachable RPC provider).'}
          </p>
          {graphError?.message && (
            <p className="text-xs text-muted-foreground/70 font-mono break-all">
              {graphError.message}
            </p>
          )}
          {!isLegacyContract && (
            <button
              type="button"
              className="rounded-md border border-primary/30 bg-primary/10 px-4 py-2 text-sm hover:bg-primary/20"
              onClick={() => {
                refetchLatestNodeId();
                refetchFullGraph();
                refetchLeaves();
                refetchCanonChain();
              }}
            >
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  const toolsNode = toolsEventId
    ? nodes.find((n) => n.data.eventId === toolsEventId && n.data.nodeType === 'scene')
    : undefined;

  // Everything the editor can do, for the command palette. Only built while
  // the palette is open.
  const buildCommands = (): EditorCommand[] => {
    const only = selectedNodeIds.size === 1 ? [...selectedNodeIds][0] : null;
    const scene = only ? nodes.find((n) => n.id === only) : undefined;
    const eventId = scene?.data.eventId;
    const needsOne = eventId ? undefined : 'Select one scene';
    const needsAny = selectedNodeIds.size > 0 ? undefined : 'Select a scene';
    const needsVideo = selectedClips.length > 0 ? undefined : 'Select a scene with video';

    const sceneCommands: EditorCommand[] = [
      {
        id: 'scene:tools',
        label: 'AI tools for this scene',
        group: 'Selected scene',
        keywords:
          'restyle extend slow-mo interpolate upscale remove background relight inpaint outpaint dub lipsync talk captions subtitles translate',
        shortcut: 'T',
        disabledReason: needsOne,
        run: () => openSceneTools(eventId),
      },
      {
        id: 'scene:edit',
        label: 'Change or trim video',
        group: 'Selected scene',
        keywords: 'edit upload replace cut',
        shortcut: 'E',
        disabledReason: needsOne,
        run: () => handleEditScene(eventId!),
      },
      {
        id: 'scene:regenerate',
        label: 'Regenerate video',
        group: 'Selected scene',
        keywords: 'redo again',
        disabledReason: needsOne ?? (regeneratingEventId ? 'Already regenerating' : undefined),
        run: () => void handleRegenerateScene(eventId!),
      },
      {
        id: 'scene:branch',
        label: 'Branch from this scene',
        group: 'Selected scene',
        keywords: 'alternate story fork',
        disabledReason: needsOne,
        run: () => handleAddEvent('branch', eventId),
      },
      {
        id: 'scene:page',
        label: 'Open scene page',
        group: 'Selected scene',
        keywords: 'event details segments',
        disabledReason: needsOne,
        run: () => scene && openSelectedNodeEventPage(scene),
      },
      {
        id: 'scene:play',
        label: 'Play selected scenes',
        group: 'Selected scene',
        keywords: 'watch preview',
        disabledReason: needsVideo,
        run: handlePlaySelected,
      },
      {
        id: 'scene:audio',
        label: 'Add music, sound effects or lip sync',
        group: 'Selected scene',
        keywords: 'sfx audio score',
        disabledReason: needsVideo,
        run: () => setShowAudioToolbar(true),
      },
      {
        id: 'scene:episode',
        label: 'Build an episode from selected scenes',
        group: 'Selected scene',
        keywords: 'export assemble',
        disabledReason: needsVideo,
        run: () => setShowEpisodeBuilder(true),
      },
      {
        id: 'scene:duplicate',
        label: 'Duplicate selected',
        group: 'Selected scene',
        keywords: 'copy',
        shortcut: 'D',
        disabledReason: needsAny,
        run: handleDuplicateSelected,
      },
      {
        id: 'scene:canon',
        label: 'Toggle canon on selected',
        group: 'Selected scene',
        keywords: 'official',
        shortcut: 'C',
        disabledReason: needsAny,
        run: handleToggleCanon,
      },
    ];

    const otherCommands: EditorCommand[] = [
      {
        id: 'create:scene',
        label: 'New scene',
        group: 'Create',
        keywords: 'add node generate video',
        shortcut: 'N',
        run: handleAddSceneFromToolbar,
      },
      {
        id: 'create:script',
        label: 'Episode from a script',
        group: 'Create',
        keywords: 'write generate screenplay',
        run: () => setShowScriptToEpisode(true),
      },

      {
        id: 'panel:cast',
        label: 'Cast',
        group: 'Panels',
        keywords: 'characters consistency actors',
        run: () => setShowCastManager(true),
      },
      {
        id: 'panel:voice',
        label: 'Voice director',
        group: 'Panels',
        keywords: 'dialogue speech',
        run: () => setShowVoiceDirector(true),
      },
      {
        id: 'panel:music',
        label: 'Music studio',
        group: 'Panels',
        keywords: 'soundtrack score',
        run: () => setShowMusicStudio(true),
      },
      {
        id: 'panel:generations',
        label: 'Past generations',
        group: 'Panels',
        keywords: 'library history videos',
        run: () => setShowGenerationsPanel(true),
      },
      {
        id: 'panel:episodes',
        label: 'Saved episodes',
        group: 'Panels',
        keywords: 'export browse',
        run: () => setShowEpisodeList(true),
      },
      {
        id: 'panel:outline',
        label: 'Scene outline',
        group: 'Panels',
        keywords: 'list tree',
        shortcut: 'O',
        run: () => setShowOutlinePanel(true),
      },
      {
        id: 'panel:room',
        label: "Creator's room",
        group: 'Panels',
        keywords: 'private section',
        run: () => {
          setShowGovernanceSidebar(false);
          setShowCreatorsRoom(true);
        },
      },

      {
        id: 'canvas:search',
        label: 'Search & filter scenes',
        group: 'Canvas',
        keywords: 'find arc canon',
        shortcut: 'Ctrl+K',
        run: () => setShowSearch(true),
      },
      {
        id: 'canvas:layout',
        label: 'Auto-arrange scenes',
        group: 'Canvas',
        keywords: 'layout tidy align',
        run: handleAutoLayout,
      },
      {
        id: 'canvas:fit',
        label: 'Fit to view',
        group: 'Canvas',
        keywords: 'zoom center',
        shortcut: 'F',
        run: fitSelectionOrAll,
      },
      {
        id: 'canvas:all',
        label: 'Select all scenes',
        group: 'Canvas',
        shortcut: 'Ctrl+A',
        run: handleSelectAll,
      },
      {
        id: 'canvas:undo',
        label: 'Undo',
        group: 'Canvas',
        shortcut: 'Ctrl+Z',
        disabledReason: canUndo ? undefined : 'Nothing to undo',
        run: handleUndo,
      },
      {
        id: 'canvas:redo',
        label: 'Redo',
        group: 'Canvas',
        shortcut: 'Ctrl+Shift+Z',
        disabledReason: canRedo ? undefined : 'Nothing to redo',
        run: handleRedo,
      },
      {
        id: 'canvas:refresh',
        label: 'Refresh timeline',
        group: 'Canvas',
        keywords: 'reload sync',
        run: () => void handleRefreshTimeline(),
      },
      {
        id: 'canvas:shortcuts',
        label: 'Keyboard shortcuts',
        group: 'Canvas',
        keywords: 'help keys',
        shortcut: '?',
        run: () => setShowShortcutsHelp(true),
      },

      ...buildPageCommands(id, {
        hasAddress: isBlockchainUniverse,
        isOnChain: isOnChain === true,
      }),
    ];

    // With nothing selected, don't open on a screenful of unavailable actions.
    return selectedNodeIds.size > 0
      ? [...sceneCommands, ...otherCommands]
      : [...otherCommands, ...sceneCommands];
  };

  return (
    <div className="flex h-[calc(100svh-57px)] bg-background overflow-hidden">
      {/* Left Sidebar Component */}
      <UniverseSidebar
        finalUniverse={finalUniverse}
        graphData={{ ...graphData, nodeIds: graphData.nodeIds as any[] }}
        leavesData={leavesData}
        nodes={nodes}
        isLoadingAny={isLoadingAny}
        selectedNode={selectedNode}
        handleAddEvent={handleAddEvent}
        handleRefreshTimeline={handleRefreshTimeline}
        onOpenGovernance={handleOpenGovernance}
        onOpenGenerations={() => setShowGenerationsPanel(true)}
        onOpenMusicStudio={() => setShowMusicStudio(true)}
      />

      {/* Main Content Area */}
      <TokenGateGuard universeId={id} target="view">
        <div
          className={`flex-1 flex flex-col min-w-0 overflow-hidden transition-all duration-300 ease-in-out ${isFullscreen ? 'fixed inset-0 z-50' : ''}`}
        >
          <div className="flex-1 relative overflow-hidden w-full h-full">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              onNodesChange={(changes) => {
                if (!isUndoRedoAction.current) {
                  if (
                    !dragUndoPushedRef.current &&
                    changes.some((c) => c.type === 'position' && c.dragging === true)
                  ) {
                    dragUndoPushedRef.current = true;
                    pushUndoState();
                  }
                  if (changes.some((c) => c.type === 'position' && c.dragging === false)) {
                    dragUndoPushedRef.current = false;
                  }
                }
                for (const change of changes) {
                  if (
                    change.type === 'position' &&
                    change.position &&
                    !change.dragging &&
                    change.id !== ADD_FINAL_NODE_ID
                  ) {
                    savePosition(change.id, change.position);
                  }
                }
                onNodesChangeBase(changes);
              }}
              onEdgesChange={onEdgesChange}
              onConnect={(connection) => {
                pushUndoState();
                onConnect(connection);
              }}
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              nodeTypes={nodeTypes}
              onNodeClick={onNodeClick}
              onNodeContextMenu={handleNodeContextMenu}
              panOnDrag={canvasTool === 'hand'}
              panOnScroll
              selectionOnDrag={canvasTool === 'select'}
              selectionMode={SelectionMode.Partial}
              onSelectionStart={() => setIsRubberBandSelecting(true)}
              onSelectionEnd={() => setIsRubberBandSelecting(false)}
              multiSelectionKeyCode="Shift"
              deleteKeyCode={null}
              fitView
              fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
              className="bg-gradient-to-br from-background via-background/95 to-muted/20"
              minZoom={0.1}
              maxZoom={2}
            >
              {/* Arc group overlays */}
              <NodeArcOverlay nodes={nodes} arcs={nodeArcs.arcs} />

              <Background />

              {/* MiniMap — togglable with settings, auto-collapse, legend, stats */}
              {showMiniMap &&
                (() => {
                  const sceneNodes = nodes.filter((n) => n.data?.nodeType !== 'add');
                  const canonCount = sceneNodes.filter((n) => n.data?.isInCanonChain).length;
                  const branchCount = sceneNodes.filter(
                    (n) => n.data?.nodeType === 'branch'
                  ).length;
                  const totalScenes = sceneNodes.length;
                  const effectiveSize =
                    miniMapAutoCollapse && !isMiniMapHovered
                      ? Math.max(80, miniMapSize * 0.5)
                      : miniMapSize;

                  return (
                    <Panel position={miniMapPosition} className="!m-2">
                      <div
                        className="relative group"
                        onMouseEnter={() => setIsMiniMapHovered(true)}
                        onMouseLeave={() => setIsMiniMapHovered(false)}
                        style={{
                          opacity: miniMapOpacity / 100,
                          transition: 'opacity 0.2s ease, width 0.3s ease, height 0.3s ease',
                        }}
                      >
                        <MiniMap
                          nodeColor={(n: any) => {
                            if (n.data?.isInCanonChain) return '#eab308';
                            if (n.data?.nodeType === 'branch') return '#f97316';
                            if (n.data?.nodeType === 'add') return '#64748b';
                            return n.data?.timelineColor || '#10b981';
                          }}
                          nodeStrokeColor={(n: any) => {
                            if (n.data?.isRoot) return '#f472b6';
                            if (n.data?.isInCanonChain) return '#ca8a04';
                            return 'transparent';
                          }}
                          nodeStrokeWidth={2}
                          maskColor="rgba(0, 0, 0, 0.5)"
                          maskStrokeColor="#eab308"
                          maskStrokeWidth={2}
                          style={{
                            background: '#0a0a0a',
                            border: '1px solid #27272a',
                            borderRadius: 8,
                            width: effectiveSize,
                            height: effectiveSize * 0.75,
                            position: 'relative',
                            transition: 'width 0.3s ease, height 0.3s ease',
                            boxShadow: '0 4px 24px rgba(0,0,0,0.5)',
                          }}
                          nodeComponent={MiniMapNode}
                          pannable
                          zoomable
                          zoomStep={miniMapZoomStep}
                          onClick={(_event, position) => {
                            setCenter(position.x, position.y, { zoom: getZoom(), duration: 400 });
                          }}
                          onNodeClick={(_event, node) => {
                            setCenter(node.position.x + 160, node.position.y + 136, {
                              zoom: 1,
                              duration: 400,
                            });
                          }}
                        />

                        {/* Stats badge — top-left corner */}
                        <div className="absolute top-1 left-1 flex items-center gap-1 opacity-70 group-hover:opacity-100 transition-opacity pointer-events-none">
                          <div className="flex items-center gap-0.5 bg-card/90 backdrop-blur-sm rounded px-1 py-0.5 border border-border/50">
                            <Layers className="h-2.5 w-2.5 text-muted-foreground" />
                            <span className="text-[9px] font-mono text-foreground/80">
                              {totalScenes}
                            </span>
                            {canonCount > 0 && (
                              <>
                                <span className="text-[9px] text-muted-foreground/70">·</span>
                                <span className="text-[9px] font-mono text-violet-400">
                                  {canonCount}
                                </span>
                              </>
                            )}
                            {branchCount > 0 && (
                              <>
                                <span className="text-[9px] text-muted-foreground/70">·</span>
                                <span className="text-[9px] font-mono text-orange-400">
                                  {branchCount}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Controls — visible on hover */}
                        <div className="absolute top-1 right-1 flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            onClick={() => setMiniMapShowLegend((v) => !v)}
                            className={`p-1 rounded transition-colors ${miniMapShowLegend ? 'bg-violet-500/20 text-violet-400' : 'bg-muted/80 hover:bg-foreground/10 text-muted-foreground hover:text-foreground'}`}
                            title="Toggle legend"
                          >
                            <Eye className="h-3 w-3" />
                          </button>
                          <button
                            onClick={() => setShowMiniMapSettings((v) => !v)}
                            className="p-1 rounded bg-muted/80 hover:bg-foreground/10 text-muted-foreground hover:text-foreground transition-colors"
                            title="Minimap settings"
                          >
                            <Settings className="h-3 w-3" />
                          </button>
                          <button
                            onClick={() => setShowMiniMap(false)}
                            className="p-1 rounded bg-muted/80 hover:bg-foreground/10 text-muted-foreground hover:text-foreground transition-colors"
                            title="Hide minimap (M)"
                          >
                            <EyeOff className="h-3 w-3" />
                          </button>
                        </div>

                        {/* Legend overlay — below minimap */}
                        {miniMapShowLegend && (!miniMapAutoCollapse || isMiniMapHovered) && (
                          <div className="mt-1 bg-card/90 backdrop-blur-sm border border-border/50 rounded-md px-2 py-1.5 space-y-0.5">
                            {/* Canon — rounded rect */}
                            <div className="flex items-center gap-1.5">
                              <svg width="10" height="10" className="flex-shrink-0">
                                <rect x="1" y="2" width="8" height="6" rx="1.5" fill="#eab308" />
                              </svg>
                              <span className="text-[9px] text-muted-foreground">Canon chain</span>
                            </div>
                            {/* Branch — diamond */}
                            <div className="flex items-center gap-1.5">
                              <svg width="10" height="10" className="flex-shrink-0">
                                <rect
                                  x="2"
                                  y="2"
                                  width="6"
                                  height="6"
                                  rx="0.5"
                                  fill="#f97316"
                                  transform="rotate(45,5,5)"
                                />
                              </svg>
                              <span className="text-[9px] text-muted-foreground">Branch</span>
                            </div>
                            {/* Scene — rect */}
                            <div className="flex items-center gap-1.5">
                              <svg width="10" height="10" className="flex-shrink-0">
                                <rect x="1" y="2" width="8" height="6" rx="1.5" fill="#10b981" />
                              </svg>
                              <span className="text-[9px] text-muted-foreground">Scene</span>
                            </div>
                            {/* Root — circle with stroke */}
                            <div className="flex items-center gap-1.5">
                              <svg width="10" height="10" className="flex-shrink-0">
                                <circle
                                  cx="5"
                                  cy="5"
                                  r="4"
                                  fill="#10b981"
                                  stroke="#f472b6"
                                  strokeWidth="1.5"
                                />
                              </svg>
                              <span className="text-[9px] text-muted-foreground">
                                Root (origin)
                              </span>
                            </div>
                          </div>
                        )}

                        {/* Settings panel */}
                        {showMiniMapSettings && (
                          <div
                            className="absolute z-50 bg-card/95 backdrop-blur-md border border-border rounded-lg shadow-2xl p-3 w-60 space-y-3"
                            style={{
                              [miniMapPosition.includes('bottom') ? 'bottom' : 'top']: '100%',
                              [miniMapPosition.includes('right') ? 'right' : 'left']: 0,
                              marginBottom: miniMapPosition.includes('bottom') ? 4 : undefined,
                              marginTop: miniMapPosition.includes('top') ? 4 : undefined,
                            }}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-medium text-foreground/80">
                                Minimap Settings
                              </span>
                              <button
                                onClick={() => setShowMiniMapSettings(false)}
                                className="p-0.5 hover:bg-foreground/10 rounded text-muted-foreground hover:text-foreground"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>

                            {/* Size */}
                            <div className="space-y-1">
                              <label
                                htmlFor="minimap-size"
                                className="text-[11px] text-muted-foreground"
                              >
                                Size — {miniMapSize}px
                              </label>
                              <Slider
                                id="minimap-size"
                                name="minimap-size"
                                value={[miniMapSize]}
                                onValueChange={([v]) => setMiniMapSize(v)}
                                min={100}
                                max={300}
                                step={10}
                                className="w-full"
                              />
                              <div className="flex justify-between text-[10px] text-muted-foreground">
                                <span>Small</span>
                                <span>Large</span>
                              </div>
                            </div>

                            {/* Opacity */}
                            <div className="space-y-1">
                              <label
                                htmlFor="minimap-opacity"
                                className="text-[11px] text-muted-foreground"
                              >
                                Opacity — {miniMapOpacity}%
                              </label>
                              <Slider
                                id="minimap-opacity"
                                name="minimap-opacity"
                                value={[miniMapOpacity]}
                                onValueChange={([v]) => setMiniMapOpacity(v)}
                                min={20}
                                max={100}
                                step={5}
                                className="w-full"
                              />
                              <div className="flex justify-between text-[10px] text-muted-foreground">
                                <span>Faint</span>
                                <span>Solid</span>
                              </div>
                            </div>

                            {/* Zoom Sensitivity */}
                            <div className="space-y-1">
                              <label
                                htmlFor="minimap-zoom-step"
                                className="text-[11px] text-muted-foreground"
                              >
                                Zoom Sensitivity — {miniMapZoomStep}
                              </label>
                              <Slider
                                id="minimap-zoom-step"
                                name="minimap-zoom-step"
                                value={[miniMapZoomStep]}
                                onValueChange={([v]) => setMiniMapZoomStep(v)}
                                min={1}
                                max={10}
                                step={1}
                                className="w-full"
                              />
                              <div className="flex justify-between text-[10px] text-muted-foreground">
                                <span>Fine</span>
                                <span>Coarse</span>
                              </div>
                            </div>

                            {/* Toggles */}
                            <div className="space-y-1.5">
                              <span className="block text-[11px] text-muted-foreground">
                                Options
                              </span>
                              <div className="space-y-1">
                                <label className="flex items-center gap-2 cursor-pointer">
                                  <input
                                    id="minimap-auto-collapse"
                                    name="minimap-auto-collapse"
                                    type="checkbox"
                                    checked={miniMapAutoCollapse}
                                    onChange={(e) => setMiniMapAutoCollapse(e.target.checked)}
                                    className="w-3 h-3 rounded border-muted-foreground/30 bg-muted accent-violet-500"
                                  />
                                  <span className="text-[11px] text-foreground/80">
                                    Auto-collapse when idle
                                  </span>
                                </label>
                                <label className="flex items-center gap-2 cursor-pointer">
                                  <input
                                    id="minimap-show-legend"
                                    name="minimap-show-legend"
                                    type="checkbox"
                                    checked={miniMapShowLegend}
                                    onChange={(e) => setMiniMapShowLegend(e.target.checked)}
                                    className="w-3 h-3 rounded border-muted-foreground/30 bg-muted accent-violet-500"
                                  />
                                  <span className="text-[11px] text-foreground/80">
                                    Show legend
                                  </span>
                                </label>
                                <label className="flex items-center gap-2 cursor-pointer">
                                  <input
                                    id="minimap-show-edges"
                                    name="minimap-show-edges"
                                    type="checkbox"
                                    checked={miniMapShowEdges}
                                    onChange={(e) => setMiniMapShowEdges(e.target.checked)}
                                    className="w-3 h-3 rounded border-muted-foreground/30 bg-muted accent-violet-500"
                                  />
                                  <span className="text-[11px] text-foreground/80">
                                    Show connections
                                  </span>
                                </label>
                              </div>
                            </div>

                            {/* Position */}
                            <div className="space-y-1">
                              <span className="block text-[11px] text-muted-foreground">
                                Position
                              </span>
                              <div className="grid grid-cols-2 gap-1">
                                {(
                                  [
                                    ['top-left', 'Top Left'],
                                    ['top-right', 'Top Right'],
                                    ['bottom-left', 'Bottom Left'],
                                    ['bottom-right', 'Bottom Right'],
                                  ] as const
                                ).map(([pos, label]) => (
                                  <button
                                    key={pos}
                                    onClick={() => setMiniMapPosition(pos)}
                                    className={`text-[11px] px-2 py-1 rounded transition-colors ${
                                      miniMapPosition === pos
                                        ? 'bg-violet-500/20 text-violet-400 border border-violet-500/40'
                                        : 'bg-muted text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-border'
                                    }`}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </Panel>
                  );
                })()}

              {/* Search & Filter Overlay */}
              {showSearch && (
                <Panel position="top-center" className="z-50 mt-2">
                  <NodeFilterBar
                    filter={nodeFilter.filter}
                    isActive={nodeFilter.isActive}
                    arcs={nodeArcs.arcs}
                    matchCount={nodeFilter.matchingNodeIds?.size ?? getSceneNodes(nodes).length}
                    totalCount={getSceneNodes(nodes).length}
                    onSearchTextChange={nodeFilter.setSearchText}
                    onCanonStatusChange={nodeFilter.setCanonStatus}
                    onArcIdChange={nodeFilter.setArcId}
                    onHasVideoChange={nodeFilter.setHasVideo}
                    onClear={() => {
                      nodeFilter.clearFilter();
                    }}
                    onClose={() => {
                      setShowSearch(false);
                      nodeFilter.clearFilter();
                    }}
                  />
                </Panel>
              )}

              {/* Keyboard Shortcuts Help */}
              {showShortcutsHelp && (
                <Panel position="bottom-center" className="z-50 mb-2">
                  <ShortcutsHelpDialog onClose={() => setShowShortcutsHelp(false)} />
                </Panel>
              )}

              {/* Cast — the universe's characters, docked on the canvas */}
              {!showShortcutsHelp && (
                <Panel position="bottom-center" className="z-30 mb-2">
                  <CastStrip universeId={id} />
                </Panel>
              )}

              {/* Add node — its own top-left panel: the trailing dashed "+" node is
                  easy to miss (and absent on an empty canvas), and the top-right
                  toolbar is wide enough to clip off-screen. */}
              <Panel position="top-left" className="z-40">
                <button
                  onClick={handleAddSceneFromToolbar}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-violet-500 text-background font-medium rounded-lg hover:bg-violet-400 transition-colors text-sm shadow-lg"
                  title="Add a new node (N) — continues after the selected node"
                >
                  <Plus className="h-4 w-4" />
                  Add node
                </button>
                <button
                  onClick={() => setShowCommandPalette(true)}
                  className="mt-2 flex items-center gap-1.5 px-3 py-1.5 bg-card/80 backdrop-blur-sm border border-border rounded-lg text-foreground/80 hover:bg-violet-500/10 hover:text-violet-300 transition-colors text-sm"
                  title="Search everything you can do here (/)"
                >
                  <Wand2 className="h-4 w-4" />
                  All tools
                </button>
              </Panel>

              <Panel position="top-right" className="max-w-[calc(100%-9rem)]">
                <div className="flex flex-wrap justify-end gap-2">
                  {/* Episodes — browse and export saved episodes */}
                  <button
                    onClick={() => setShowEpisodeList(true)}
                    className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 bg-card/80 backdrop-blur-sm border border-border rounded-lg text-foreground/80 hover:bg-emerald-500/10 hover:text-emerald-300 hover:border-emerald-500/30 transition-colors text-sm"
                    title="Browse & export saved episodes"
                  >
                    <Film className="h-4 w-4" />
                    Episodes
                  </button>

                  {/* Always-visible node count + source, so "why is the canvas
                      empty / why did nodes disappear" is answerable from a
                      screenshot of the toolbar instead of a Firestore/RPC dig. */}
                  <NodeCountChip
                    liveCount={nodes.filter((n: any) => n.data?.nodeType !== 'add').length}
                    graphDataCount={graphData.nodeIds.length}
                    rawOnChainNodeCount={rawOnChainNodeCount}
                    graphSource={graphSource}
                    isLoadingAny={isLoadingAny}
                  />

                  {/* Canvas Tool Mode */}
                  <div className="flex bg-card/80 backdrop-blur-sm border border-border rounded-lg overflow-hidden">
                    <button
                      onClick={() => setCanvasTool('hand')}
                      className={`p-1.5 transition-colors ${canvasTool === 'hand' ? 'bg-violet-500/20 text-violet-400' : 'text-muted-foreground hover:bg-foreground/10 hover:text-foreground'}`}
                      title="Hand tool — drag to pan (H)"
                    >
                      <Hand className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setCanvasTool('select')}
                      className={`p-1.5 transition-colors ${canvasTool === 'select' ? 'bg-violet-500/20 text-violet-400' : 'text-muted-foreground hover:bg-foreground/10 hover:text-foreground'}`}
                      title="Select tool — drag to select multiple (V)"
                    >
                      <MousePointer2 className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Zoom & Layout Controls */}
                  <div className="flex bg-card/80 backdrop-blur-sm border border-border rounded-lg overflow-hidden">
                    <button
                      onClick={() => zoomIn({ duration: 200 })}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground"
                      title="Zoom in (+)"
                    >
                      <ZoomIn className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => zoomOut({ duration: 200 })}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground"
                      title="Zoom out (-)"
                    >
                      <ZoomOut className="h-4 w-4" />
                    </button>
                    <button
                      onClick={zoomToActualSize}
                      className="px-1.5 min-w-[3.25rem] text-xs tabular-nums hover:bg-foreground/10 transition-colors text-foreground/80 hover:text-foreground"
                      title="Zoom level — click for 100% (1)"
                    >
                      <ZoomPercent />
                    </button>
                    <button
                      onClick={fitSelectionOrAll}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground"
                      title="Fit to view — fits the selection if any (F)"
                    >
                      <Locate className="h-4 w-4" />
                    </button>
                    <button
                      onClick={handleAutoLayout}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground"
                      title="Auto-layout nodes"
                    >
                      <LayoutGrid className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setShowMiniMap((v) => !v)}
                      className={`p-1.5 hover:bg-foreground/10 transition-colors ${showMiniMap ? 'text-violet-400' : 'text-muted-foreground hover:text-foreground'}`}
                      title={showMiniMap ? 'Hide minimap (M)' : 'Show minimap (M)'}
                    >
                      <Map className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setShowOutlinePanel((v) => !v)}
                      className={`p-1.5 hover:bg-foreground/10 transition-colors ${showOutlinePanel ? 'text-violet-400' : 'text-muted-foreground hover:text-foreground'}`}
                      title="Node outline (O)"
                    >
                      <List className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setShowVoiceDirector(true)}
                      className={`p-1.5 hover:bg-foreground/10 transition-colors ${showVoiceDirector ? 'text-violet-400' : 'text-muted-foreground hover:text-foreground'}`}
                      title="Voice Director"
                    >
                      <Mic className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => {
                        setShowSearch(true);
                      }}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground"
                      title="Search & filter (Ctrl+K)"
                    >
                      <Search className="h-4 w-4" />
                    </button>
                    <button
                      onClick={handleUndo}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground disabled:opacity-30"
                      title="Undo (Ctrl+Z)"
                      disabled={!canUndo}
                    >
                      <Undo2 className="h-4 w-4" />
                    </button>
                    <button
                      onClick={handleRedo}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground disabled:opacity-30"
                      title="Redo (Ctrl+Shift+Z)"
                      disabled={!canRedo}
                    >
                      <Redo2 className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setIsFullscreen(!isFullscreen)}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground"
                      title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen canvas'}
                    >
                      {isFullscreen ? (
                        <Minimize2 className="h-4 w-4" />
                      ) : (
                        <Maximize2 className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      onClick={() => setShowShortcutsHelp((v) => !v)}
                      className="p-1.5 hover:bg-foreground/10 transition-colors text-muted-foreground hover:text-foreground text-xs font-bold"
                      title="Keyboard shortcuts (?)"
                    >
                      ?
                    </button>
                  </div>

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setShowCreatorsRoom(!showCreatorsRoom);
                      if (!showCreatorsRoom) setShowGovernanceSidebar(false);
                    }}
                    className="hover:bg-violet-500/10 hover:text-violet-400 transition-all duration-300"
                  >
                    <svg
                      className="h-4 w-4 mr-2"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth={1.5}
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z"
                      />
                    </svg>
                    Creator's Room
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    asChild
                    className="hover:bg-blue-500/10 hover:text-blue-400 transition-all duration-300"
                  >
                    <Link to="/wiki" search={{ universe: id }}>
                      <Layers className="h-4 w-4 mr-2" />
                      Wiki
                    </Link>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    asChild
                    className="hover:bg-violet-500/10 hover:text-violet-400 transition-all duration-300"
                  >
                    <Link to="/universe/$id/profile" params={{ id }}>
                      <Eye className="h-4 w-4 mr-2" />
                      Profile
                    </Link>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    asChild
                    className="hover:bg-green-500/10 hover:text-green-400 transition-all duration-300"
                  >
                    <Link to="/upload" search={{ universeId: id }}>
                      <svg
                        className="h-4 w-4 mr-2"
                        fill="none"
                        viewBox="0 0 24 24"
                        strokeWidth={1.5}
                        stroke="currentColor"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M12 4.5v15m7.5-7.5h-15"
                        />
                      </svg>
                      Add Content
                    </Link>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    asChild
                    className="hover:bg-primary/10 hover:text-primary transition-all duration-300"
                  >
                    <Link to="/">
                      <Home className="h-4 w-4 mr-2" />
                      Home
                    </Link>
                  </Button>
                </div>
              </Panel>

              {/* Selection Toolbar — appears when nodes are selected. Held back
                  during an active rubber-band drag to avoid remounting/animating
                  on every intermediate selection-change event; see
                  isRubberBandSelecting. */}
              {selectedNodeIds.size > 0 && !showSearch && !isRubberBandSelecting && (
                <Panel position="top-center">
                  <BulkOperationsToolbar
                    selectedNodeIds={selectedNodeIds}
                    nodes={nodes}
                    arcs={nodeArcs.arcs}
                    hasVideoInSelection={nodes.some(
                      (n: any) =>
                        selectedNodeIds.has(n.id) && n.data?.videoUrl && n.data.nodeType === 'scene'
                    )}
                    selectedClipsCount={selectedClips.length}
                    canSwapSelected={canSwapSelected}
                    isSwapping={isSwapping}
                    onPlaySelected={handlePlaySelected}
                    onDuplicateSelected={handleDuplicateSelected}
                    onDeleteSelected={handleDeleteSelected}
                    onSwapSelected={handleSwapSelected}
                    onClearSelection={handleClearSelection}
                    onSelectAll={handleSelectAll}
                    onInvertSelection={handleInvertSelection}
                    onToggleCanon={handleToggleCanon}
                    onAssignToArc={handleAssignSelectedToArc}
                    onCreateArc={handleCreateArcAndAssign}
                    onShowAudioToolbar={() => setShowAudioToolbar(true)}
                    onBuildEpisode={() => setShowEpisodeBuilder(true)}
                    onScriptToEpisode={() => setShowScriptToEpisode(true)}
                    onOpenTools={() =>
                      openSceneTools(nodes.find((n) => selectedNodeIds.has(n.id))?.data.eventId)
                    }
                  />
                </Panel>
              )}

              {isLoadingAny && (
                <Panel
                  position="bottom-right"
                  className="bg-background/80 backdrop-blur-sm p-2 rounded-lg border mb-4"
                >
                  <div className="flex items-center gap-2 text-sm">
                    <div className="animate-spin w-4 h-4 border-2 border-primary border-t-transparent rounded-full"></div>
                    Loading blockchain data...
                  </div>
                </Panel>
              )}
            </ReactFlow>

            {/* Node Context Menu (portal) */}
            <NodeContextMenu
              state={contextMenu}
              node={
                contextMenu.nodeId
                  ? ((nodes.find((n) => n.id === contextMenu.nodeId) as
                      | Node<TimelineNodeData>
                      | undefined) ?? null)
                  : null
              }
              arcs={nodeArcs.arcs}
              universeId={id}
              chainId={chainId}
              isOnChain={isOnChain === true}
              swapMarkNodeId={swapMarkNodeId}
              swapMarkLabel={swapMarkLabel}
              isSwapping={isSwapping}
              onClose={() => setContextMenu((c) => ({ ...c, visible: false }))}
              onEdit={handleEditScene}
              onOpenTools={openSceneTools}
              onDuplicate={handleDuplicateSingle}
              onBranch={(eventId) => handleAddEvent('branch', eventId)}
              onToggleCanon={handleToggleCanonSingle}
              onDelete={handleDeleteNode}
              onAssignToArc={nodeArcs.addNodesToArc}
              onCreateArc={(name) => nodeArcs.addArc(name)}
              onPlay={(nodeId) => {
                const only = new Set([nodeId]);
                setSelectedNodeIds(only);
                setNodes((nds: any) => applyNativeSelection(nds, only));
                setShowSelectionPlayer(true);
              }}
              onMarkForSwap={handleMarkForSwap}
              onSwapWithMarked={handleSwapWithMarked}
              onClearSwapMark={handleClearSwapMark}
            />
          </div>
        </div>

        {/* Node Outline Panel (left sidebar) */}
        <NodeOutlinePanel
          open={showOutlinePanel}
          onOpenChange={setShowOutlinePanel}
          nodes={nodes}
          edges={edges}
          arcs={nodeArcs.arcs}
          selectedNodeIds={selectedNodeIds}
          onNavigateToNode={handleNavigateToNode}
          onToggleSelect={handleToggleSelect}
        />

        <VoiceDirectorPanel
          universeId={id}
          open={showVoiceDirector}
          onOpenChange={setShowVoiceDirector}
        />

        {/* Bottom Panel - Event Creation (Google Veo Flow Style) */}
        {(() => {
          // Find previous event's video URL and description - always use the last event or the source node
          const sourceNode = sourceNodeId
            ? nodes.find((n) => n.data.eventId === sourceNodeId || n.id === sourceNodeId)
            : nodes.filter((n: any) => n.data.nodeType === 'scene' && n.data.videoUrl).pop();
          const previousEventVideoUrl = sourceNode?.data.videoUrl || null;

          // Handle description which might be an object {timestamp, description} or a string
          const rawDesc = sourceNode?.data.description;
          const previousEventDescription =
            rawDesc && typeof rawDesc === 'object' && 'description' in rawDesc
              ? String((rawDesc as any).description)
              : rawDesc
                ? String(rawDesc)
                : null;

          const previousEventTitle = sourceNode?.data.label || null;

          // Get previous event wiki data if available
          const previousEventWiki = sourceNode?.data.wiki
            ? {
                title: sourceNode.data.wiki.title || previousEventTitle || '',
                summary: sourceNode.data.wiki.summary || '',
                plot: sourceNode.data.wiki.plot,
              }
            : null;

          return (
            <FlowCreationPanel
              showVideoDialog={showVideoDialog}
              setShowVideoDialog={setShowVideoDialog}
              videoTitle={videoTitle}
              setVideoTitle={setVideoTitle}
              videoDescription={videoDescription}
              setVideoDescription={setVideoDescription}
              additionType={additionType}
              selectedCharacters={selectedCharacters}
              setSelectedCharacters={setSelectedCharacters}
              showCharacterSelector={showCharacterSelector}
              setShowCharacterSelector={setShowCharacterSelector}
              showCharacterGenerator={showCharacterGenerator}
              setShowCharacterGenerator={setShowCharacterGenerator}
              charactersData={charactersData}
              isLoadingCharacters={isLoadingCharacters}
              characterName={characterName}
              setCharacterName={setCharacterName}
              characterDescription={characterDescription}
              setCharacterDescription={setCharacterDescription}
              characterStyle={characterStyle}
              setCharacterStyle={setCharacterStyle}
              isGeneratingCharacter={isGeneratingCharacter}
              generatedCharacter={generatedCharacter}
              setGeneratedCharacter={setGeneratedCharacter}
              generateCharacterMutation={generateCharacterMutation}
              analyzeCharacterMutation={analyzeCharacterMutation}
              saveCharacterMutation={saveCharacterMutation}
              generatedImageUrl={generatedImageUrl}
              isGeneratingImage={isGeneratingImage}
              imageFormat={imageFormat}
              setImageFormat={(format: string) =>
                setImageFormat(
                  format as 'landscape_16_9' | 'portrait_16_9' | 'landscape_4_3' | 'portrait_4_3'
                )
              }
              handleGenerateEventImage={handleGenerateEventImage}
              selectedImageModel={selectedImageModel}
              setSelectedImageModel={setSelectedImageModel}
              showVideoStep={showVideoStep}
              setShowVideoStep={setShowVideoStep}
              uploadedUrl={uploadedUrl}
              setUploadedUrl={setUploadedUrl}
              isUploading={isUploading}
              uploadToStorage={uploadToStorage}
              generatedVideoUrl={generatedVideoUrl}
              setGeneratedVideoUrl={setGeneratedVideoUrl}
              setGeneratedImageUrl={setGeneratedImageUrl}
              isGeneratingVideo={isGeneratingVideo}
              videoPrompt={videoPrompt}
              setVideoPrompt={setVideoPrompt}
              videoRatio={videoRatio}
              setVideoRatio={setVideoRatio}
              selectedVideoModel={selectedVideoModel}
              setSelectedVideoModel={setSelectedVideoModel}
              selectedVideoDuration={selectedVideoDuration}
              setSelectedVideoDuration={setSelectedVideoDuration}
              negativePrompt={negativePrompt}
              setNegativePrompt={setNegativePrompt}
              handleGenerateVideo={handleGenerateVideo}
              isSavingToContract={isSavingToContract}
              contractSaved={contractSaved}
              isSavingToFilecoin={isSavingToStorage}
              filecoinSaved={storageSaved}
              pieceCid={storageKey}
              handleSaveToContract={handleSaveToContract}
              handleCreateEvent={handleCreateEvent}
              previousEventVideoUrl={previousEventVideoUrl}
              previousEventDescription={previousEventDescription}
              previousEventTitle={previousEventTitle}
              previousEventWiki={previousEventWiki}
              statusMessage={statusMessage}
              setStatusMessage={setStatusMessage}
              selectedImageCharacters={selectedImageCharacters}
              setSelectedImageCharacters={setSelectedImageCharacters}
              handleGenerateCharacterFrame={handleGenerateCharacterFrame}
              refetchCharacters={refetchCharacters}
            />
          );
        })()}

        {/* Generations Panel */}
        <GenerationsPanel
          universeId={id}
          isOpen={showGenerationsPanel}
          onClose={() => setShowGenerationsPanel(false)}
          onSelectGeneration={handleSelectGeneration}
        />

        {/* Music Studio Panel */}
        {showMusicStudio && (
          <div className="w-[360px] border-l border-border bg-background overflow-y-auto flex flex-col shrink-0">
            <div className="flex items-center justify-between px-3 py-2 border-b border-border">
              <span className="text-sm font-medium flex items-center gap-2">
                <Music className="h-4 w-4 text-violet-500" />
                Music Studio
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0"
                onClick={() => setShowMusicStudio(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="p-3">
              <MusicGenerationPanel
                universeId={id}
                onGenerated={() => {
                  // Could refresh media or show a toast
                }}
              />
            </div>
          </div>
        )}

        {/* Governance Sidebar */}
        <GovernanceSidebar
          isOpen={showGovernanceSidebar}
          onClose={() => setShowGovernanceSidebar(false)}
          finalUniverse={finalUniverse}
          nodes={nodes}
          onRefresh={handleRefreshTimeline}
        />

        {/* Scene Controls Panel — appears when a scene node is selected */}
        {selectedNode &&
          selectedNode.data.nodeType === 'scene' &&
          !showGovernanceSidebar &&
          !showCreatorsRoom &&
          !showCastManager &&
          !toolsEventId && (
            <div className="w-[320px] border-l border-border bg-background overflow-hidden flex flex-col shrink-0">
              {/* Identity row */}
              <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                <span className="text-sm font-medium text-foreground truncate">
                  {selectedNode.data.displayName || `Event ${selectedNode.data.eventId}`}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    size="sm"
                    variant="default"
                    onClick={handleSaveSceneControls}
                    disabled={isSavingControls}
                    className="h-6 text-xs px-2"
                  >
                    {isSavingControls ? 'Saving...' : 'Save'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedNode(null)}
                    className="text-zinc-500 hover:text-foreground h-6 w-6 p-0"
                    title="Close"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              {/* Action toolbar */}
              <div className="flex items-center gap-1 px-2 py-1.5 border-b border-border bg-card/60">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleEditScene(selectedNode.data.eventId || '')}
                  className="h-7 px-2 text-xs text-zinc-300 hover:text-foreground gap-1.5"
                  title="Change or trim the video"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit video
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleRegenerateScene(selectedNode.data.eventId || '')}
                  disabled={!!regeneratingEventId}
                  className="h-7 px-2 text-xs text-zinc-300 hover:text-foreground gap-1.5"
                  title="Regenerate this scene's video"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      regeneratingEventId === selectedNode.data.eventId ? 'animate-spin' : ''
                    }`}
                  />
                  Regenerate
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openSceneTools(selectedNode.data.eventId)}
                  className="h-7 px-2 text-xs text-foreground/80 hover:text-foreground gap-1.5"
                  title="Restyle, extend, dub, relight and more (T)"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  AI tools
                </Button>
                <div className="flex-1" />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openSelectedNodeEventPage(selectedNode)}
                  className="h-7 w-7 p-0 text-zinc-400 hover:text-foreground"
                  title="Open full event page"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleDeleteNode(selectedNode.data.eventId || '')}
                  className="h-7 w-7 p-0 text-red-400/80 hover:text-red-400 hover:bg-red-500/10"
                  title="Delete this node"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="flex-1 overflow-y-auto p-3">
                {/* Motion Brush overlay */}
                {showMotionBrush && selectedNode.data.videoUrl ? (
                  <MotionBrush
                    imageUrl={selectedNode.data.videoUrl}
                    onSave={handleMotionBrushSave}
                    onCancel={() => setShowMotionBrush(false)}
                  />
                ) : (
                  <SceneControlsPanel
                    nodeId={selectedNode.data.eventId || ''}
                    universeId={id}
                    controls={selectedNodeControls}
                    onChange={setSelectedNodeControls}
                    castMembers={
                      castMembersData?.map((m: any) => ({
                        id: m.id,
                        name: m.name,
                        referenceImageUrls: m.referenceImageUrls,
                      })) || []
                    }
                    onOpenCastManager={() => setShowCastManager(true)}
                    onOpenMotionBrush={() => setShowMotionBrush(true)}
                    siblingNodes={nodes
                      .filter((n: any) => n.data.nodeType === 'scene' && n.data.eventId)
                      .map((n: any) => ({
                        id: n.data.eventId,
                        label: n.data.displayName || n.data.eventId,
                        videoUrl: n.data.videoUrl,
                      }))}
                  />
                )}
              </div>
            </div>
          )}

        {/* AI tools — finishing tools for one scene */}
        {showSceneTools && (
          <SceneToolsPanel
            key={toolsEventId}
            universeId={id}
            eventId={toolsEventId}
            title={toolsNode ? nodeDisplayTitle(toolsNode) : `Event ${toolsEventId}`}
            videoUrl={toolsNode?.data.videoUrl ?? null}
            sceneImageUrl={getStoredEvents()[toolsEventId]?.imageUrl ?? null}
            results={toolResults.filter((r) => r.eventId === toolsEventId)}
            generationEnabled={generationEnabled}
            onResult={handleToolResult}
            onReplaceVideo={handleToolReplaceVideo}
            onAddAsNextScene={handleToolAddAsNextScene}
            onDismissResult={dismissToolResult}
            onClose={() => setToolsEventId(null)}
          />
        )}

        {/* Cast Manager Sidebar (Feature 3) */}
        <CastManager
          universeId={id}
          isOpen={showCastManager}
          onClose={() => setShowCastManager(false)}
        />

        {/* Creator's Room Sidebar */}
        {showCreatorsRoom && (
          <div className="w-[400px] border-l border-border bg-background overflow-hidden flex flex-col shrink-0">
            <div className="flex items-center justify-between px-3 py-2 border-b border-border">
              <span className="text-sm text-muted-foreground">Private Section</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowCreatorsRoom(false)}
                className="text-zinc-500 hover:text-foreground h-6 w-6 p-0"
              >
                x
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto">
              <PrivateSection universeId={id} />
            </div>
          </div>
        )}
      </TokenGateGuard>

      {/* Edit Video Dialog */}
      <Dialog open={editVideoDialogOpen} onOpenChange={setEditVideoDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Change Video — Event {editingEventId}</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            {/* Current / Preview Video */}
            {editVideoPreview && (
              <div className="relative aspect-video bg-black rounded-lg overflow-hidden">
                <video
                  key={editVideoPreviewResolved || editVideoPreview}
                  src={editVideoPreviewResolved || resolveMediaUrl(editVideoPreview)}
                  className="w-full h-full object-contain"
                  controls
                  muted
                  // Play only the trimmed range (the trimmer panel has its own
                  // full-length preview, so leave this one unbounded while it's open).
                  onLoadedMetadata={(e) => {
                    const trim = editingEventId ? getStoredEvents()[editingEventId] : null;
                    if (!showTrimPanel && trim?.trimStart > 0) {
                      e.currentTarget.currentTime = trim.trimStart / 1000;
                    }
                  }}
                  onTimeUpdate={(e) => {
                    const trim = editingEventId ? getStoredEvents()[editingEventId] : null;
                    if (showTrimPanel || trim?.trimEnd == null) return;
                    const v = e.currentTarget;
                    if (v.currentTime >= trim.trimEnd / 1000) {
                      v.pause();
                      v.currentTime = (trim.trimStart ?? 0) / 1000;
                    }
                  }}
                  onError={(e) => {
                    const target = e.currentTarget;
                    target.style.display = 'none';
                    const parent = target.parentElement;
                    if (parent && !parent.querySelector('.video-error-msg')) {
                      const msg = document.createElement('div');
                      msg.className =
                        'video-error-msg absolute inset-0 flex items-center justify-center text-red-400 text-sm';
                      msg.textContent = 'Failed to load video — check URL';
                      parent.appendChild(msg);
                    }
                  }}
                />
                <button
                  onClick={() => setShowTrimPanel((v) => !v)}
                  title="Trim clip"
                  className={`absolute top-2 right-10 rounded-full p-1 transition-colors ${
                    showTrimPanel
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-black/70 hover:bg-black/90 text-white'
                  }`}
                >
                  <Scissors className="h-4 w-4" />
                </button>
                <button
                  onClick={() => {
                    setEditVideoPreview(null);
                    setEditVideoFile(null);
                    setEditVideoUrl('');
                    setShowTrimPanel(false);
                  }}
                  className="absolute top-2 right-2 bg-black/70 hover:bg-black/90 text-white rounded-full p-1 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* Trimmed length — the video's own controls always show the full
                source duration, so state the kept range explicitly. */}
            {editVideoPreview &&
              !showTrimPanel &&
              editingEventId &&
              (() => {
                const ev = getStoredEvents()[editingEventId];
                if (ev?.trimEnd == null) return null;
                const start = (ev.trimStart ?? 0) / 1000;
                const end = ev.trimEnd / 1000;
                return (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Scissors className="h-3 w-3" />
                    Trimmed to {(end - start).toFixed(1)}s ({start.toFixed(1)}s – {end.toFixed(1)}s
                    of the full clip)
                  </p>
                );
              })()}

            {/* Trim in/out points — instant, non-destructive (respected by the
                published watch/event/episode players via the shared segment
                trim convention). */}
            {showTrimPanel &&
              editingEventId &&
              editVideoPreview &&
              (() => {
                const eventData = getStoredEvents()[editingEventId];
                const trimSegment: VideoSegment = {
                  id: editingEventId,
                  videoUrl: editVideoPreview,
                  description: '',
                  prompt: '',
                  duration: eventData?.videoDuration || 8,
                  order: 0,
                  startTrim: eventData?.trimStart,
                  endTrim: eventData?.trimEnd,
                  model: 'fal-veo3',
                  generatedAt: Date.now(),
                  aspectRatio: '16:9',
                  generationMode: 'text-to-video',
                };
                return (
                  <VideoTrimmer
                    segment={trimSegment}
                    onTrimChange={handleTrimChange}
                    onClose={() => setShowTrimPanel(false)}
                  />
                );
              })()}

            {/* Regenerate with same context */}
            {editingEventId &&
              (() => {
                const eventsData = getStoredEvents();
                const eventData = eventsData[editingEventId];
                const hasContext =
                  eventData?.videoPrompt || eventData?.imagePrompt || eventData?.description;
                const versions = eventData?.videoVersions || [];

                return hasContext ? (
                  <div className="space-y-3">
                    {/* Regenerate button */}
                    <Button
                      variant="outline"
                      className="w-full gap-2 border-primary/40 hover:bg-primary/10"
                      onClick={() => {
                        setEditVideoDialogOpen(false);
                        handleRegenerateScene(editingEventId);
                      }}
                      disabled={!!regeneratingEventId}
                    >
                      <RefreshCw
                        className={`h-4 w-4 ${regeneratingEventId === editingEventId ? 'animate-spin' : ''}`}
                      />
                      {regeneratingEventId === editingEventId
                        ? 'Regenerating...'
                        : 'Regenerate with Same Context'}
                    </Button>
                    {eventData?.videoPrompt && (
                      <p
                        className="text-xs text-muted-foreground truncate"
                        title={eventData.videoPrompt}
                      >
                        Prompt: "{eventData.videoPrompt}"
                      </p>
                    )}

                    {/* Version history */}
                    {versions.length > 0 && (
                      <div>
                        <div className="flex items-center gap-1.5 mb-2">
                          <History className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="text-sm font-medium">Version History</span>
                          <span className="text-xs text-muted-foreground">
                            ({versions.length + 1} versions)
                          </span>
                        </div>
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {/* Historical versions */}
                          {versions.map((v: any, idx: number) => {
                            const isCurrent = eventData.currentVersionIndex === idx;
                            return (
                              <button
                                key={idx}
                                className={`flex-shrink-0 w-24 rounded-md overflow-hidden border-2 transition-all ${
                                  isCurrent
                                    ? 'border-primary ring-1 ring-primary/50'
                                    : 'border-transparent hover:border-muted-foreground/40'
                                }`}
                                onClick={() => {
                                  handleSwitchVersion(editingEventId, idx);
                                  setEditVideoPreview(v.videoUrl);
                                }}
                                title={`v${v.versionNumber} — ${v.model || 'unknown'} — ${new Date(v.generatedAt).toLocaleDateString()}`}
                              >
                                <div className="aspect-video bg-muted relative">
                                  <ResolvedThumbnailVideo
                                    url={v.videoUrl}
                                    className="w-full h-full object-cover"
                                  />
                                  <div className="absolute bottom-0 inset-x-0 bg-black/70 text-white text-[10px] text-center py-0.5">
                                    v{v.versionNumber}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                          {/* Current / latest version */}
                          <button
                            className={`flex-shrink-0 w-24 rounded-md overflow-hidden border-2 transition-all ${
                              eventData.currentVersionIndex === -1 ||
                              eventData.currentVersionIndex === undefined
                                ? 'border-primary ring-1 ring-primary/50'
                                : 'border-transparent hover:border-muted-foreground/40'
                            }`}
                            onClick={() => {
                              handleSwitchVersion(editingEventId, -1);
                              const latestUrl = eventData.latestVideoUrl || eventData.videoUrl;
                              setEditVideoPreview(latestUrl);
                            }}
                            title="Latest version"
                          >
                            <div className="aspect-video bg-muted relative">
                              <ResolvedThumbnailVideo
                                url={eventData.latestVideoUrl || eventData.videoUrl}
                                className="w-full h-full object-cover"
                              />
                              <div className="absolute bottom-0 inset-x-0 bg-primary/90 text-white text-[10px] text-center py-0.5">
                                v{versions.length + 1} (latest)
                              </div>
                            </div>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Divider */}
                    <div className="relative">
                      <div className="absolute inset-0 flex items-center">
                        <span className="w-full border-t" />
                      </div>
                      <div className="relative flex justify-center text-xs uppercase">
                        <span className="bg-background px-2 text-muted-foreground">
                          or replace manually
                        </span>
                      </div>
                    </div>
                  </div>
                ) : null;
              })()}

            {/* Upload File */}
            <div>
              <Label htmlFor="edit-video-file" className="text-sm font-medium mb-1.5 block">
                Upload Video File
              </Label>
              <input
                id="edit-video-file"
                name="edit-video-file"
                ref={editFileInputRef}
                type="file"
                accept="video/*"
                onChange={handleEditVideoFileChange}
                className="hidden"
              />
              <Button
                variant="outline"
                className="w-full gap-2"
                onClick={() => editFileInputRef.current?.click()}
                disabled={isUploadingEditVideo}
              >
                <Upload className="h-4 w-4" />
                {editVideoFile ? editVideoFile.name : 'Choose video file...'}
              </Button>
              <p className="text-xs text-muted-foreground mt-1">MP4, WebM, MOV — max 200MB</p>
            </div>

            {/* Or divider */}
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-background px-2 text-muted-foreground">or</span>
              </div>
            </div>

            {/* Paste URL */}
            <div>
              <Label htmlFor="edit-video-url" className="text-sm font-medium mb-1.5 block">
                Paste Video URL
              </Label>
              <div className="flex gap-2">
                <Input
                  id="edit-video-url"
                  name="edit-video-url"
                  placeholder="https://..."
                  value={editVideoUrl}
                  onChange={(e) => {
                    setEditVideoUrl(e.target.value);
                    setEditVideoFile(null);
                    if (e.target.value.trim()) {
                      setEditVideoPreview(e.target.value.trim());
                    }
                  }}
                  disabled={isUploadingEditVideo}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    if (editVideoUrl.trim()) {
                      setEditVideoPreview(editVideoUrl.trim());
                    }
                  }}
                  title="Preview URL"
                >
                  <Video className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>

          <DialogFooter className="mt-4 flex items-center justify-between sm:justify-between">
            <div className="flex gap-2">
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDeleteFromDialog}
                disabled={isUploadingEditVideo}
                className="gap-1"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Event
              </Button>
              {editVideoPreview && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRemoveVideo}
                  disabled={isUploadingEditVideo}
                  className="gap-1 text-red-400 border-red-500/40 hover:bg-red-500/10"
                >
                  <X className="h-3.5 w-3.5" />
                  Remove Video
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                variant="ghost"
                onClick={() => setEditVideoDialogOpen(false)}
                disabled={isUploadingEditVideo}
              >
                Cancel
              </Button>
              <Button
                onClick={handleSaveEditVideo}
                disabled={isUploadingEditVideo || (!editVideoUrl.trim() && !editVideoFile)}
              >
                {isUploadingEditVideo ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent mr-2" />
                    Uploading...
                  </>
                ) : (
                  'Save Video'
                )}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Generic confirm dialog — bulk delete, delete-from-edit-dialog, etc. */}
      <Dialog
        open={!!confirmDialog}
        onOpenChange={(open) => {
          if (!open) setConfirmDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{confirmDialog?.title}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{confirmDialog?.description}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDialog(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                confirmDialog?.onConfirm();
                setConfirmDialog(null);
              }}
            >
              {confirmDialog?.confirmLabel || 'Confirm'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CommandPalette
        open={showCommandPalette}
        onOpenChange={setShowCommandPalette}
        commands={showCommandPalette ? buildCommands() : []}
      />

      {/* Selection Playlist Player */}
      {showSelectionPlayer && selectionVideos.length > 0 && (
        <SelectionPlayer videos={selectionVideos} onClose={() => setShowSelectionPlayer(false)} />
      )}

      {/* Episode Builder */}
      {showEpisodeBuilder && (
        <EpisodeBuilder
          universeId={id}
          nodes={nodes}
          initialNodeIds={[...selectedNodeIds]}
          onClose={() => setShowEpisodeBuilder(false)}
        />
      )}

      {/* Episode List — browse & export saved episodes */}
      {showEpisodeList && <EpisodeList universeId={id} onClose={() => setShowEpisodeList(false)} />}

      {/* Script-to-Episode */}
      {showScriptToEpisode && (
        <ScriptToEpisode
          universeId={id}
          onClose={() => setShowScriptToEpisode(false)}
          onComplete={(episodeId) => {
            setShowScriptToEpisode(false);
            // Could open EpisodeBuilder with the completed episode here
          }}
        />
      )}

      {/* Audio Toolbar — Music, SFX, Lip Sync */}
      {showAudioToolbar && selectedClips.length > 0 && (
        <AudioToolbar
          universeId={id}
          selectedClips={selectedClips}
          onClearSelection={() => {
            setShowAudioToolbar(false);
          }}
          onSoundNodeCreated={() => {
            // Keep selection so user can add more layers to same clips
          }}
        />
      )}
    </div>
  );
}

function MobileEditorFallback({ id }: { id: string }) {
  const navigate = useNavigate();
  const [proceed, setProceed] = useState(false);

  if (proceed) return <ReactFlowProviderWithInner />;

  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-6 py-10">
      <div className="text-center space-y-5 max-w-sm">
        <div className="mx-auto w-14 h-14 rounded-full bg-primary/10 border border-primary/30 flex items-center justify-center">
          <LayoutGrid className="h-6 w-6 text-primary" />
        </div>
        <div className="space-y-2">
          <h1 className="text-xl font-semibold">Timeline editor needs more room</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            The narrative graph, scene controls, and cast manager are designed for a wider screen.
            Open this on a tablet or laptop for the full editor.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Button
            onClick={() => navigate({ to: '/universe/$id/watch', params: { id }, replace: true })}
            size="lg"
          >
            <Play className="h-4 w-4 mr-2" />
            Watch this universe
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setProceed(true)}>
            Open editor anyway
          </Button>
        </div>
      </div>
    </div>
  );
}

function ReactFlowProviderWithInner() {
  return (
    <ReactFlowProvider>
      <UniverseTimelineEditorInner />
    </ReactFlowProvider>
  );
}

function EditorAdminGate() {
  const { id } = useParams({ from: '/universe/$id' });
  const navigate = useNavigate();
  // useIsUniverseAdmin accepts any universe id shape (EVM or Solana) — no
  // cast needed; a `0x${string}` cast here was misleading (zero runtime
  // effect, but reads as "this hook is EVM-only," which it isn't).
  const admin = useIsUniverseAdmin(id);
  const isMobile = useIsMobile();

  useEffect(() => {
    if (admin.isLoading || admin.isError) return;
    if (!admin.isAdmin) {
      navigate({
        to: '/universe/$id/watch',
        params: { id },
        replace: true,
      });
    }
  }, [admin.isLoading, admin.isAdmin, admin.isError, id, navigate]);

  if (admin.isError) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center space-y-4 max-w-sm">
          <p className="text-sm text-muted-foreground">
            Couldn&apos;t verify editor access — the RPC provider returned an error. Server-side
            mutations remain protected; this is a UI-only check.
          </p>
          <button
            type="button"
            className="rounded-md border border-primary/30 bg-primary/10 px-3 py-1.5 text-sm hover:bg-primary/20"
            onClick={() => window.location.reload()}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (admin.isLoading || !admin.isAdmin) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="h-8 w-8 rounded-full border-2 border-primary/30 border-t-primary animate-spin mx-auto" />
          <p className="text-sm text-muted-foreground">
            {admin.isLoading ? 'Checking editor access…' : 'Redirecting…'}
          </p>
        </div>
      </div>
    );
  }

  if (isMobile) return <MobileEditorFallback id={id} />;

  return <ReactFlowProviderWithInner />;
}

function UniverseTimelineEditor() {
  // /universe/$id/watch, /gallery, /style, /lineage, /gen-config are child
  // routes — TanStack Router still mounts this parent component for them, so
  // without an Outlet the child page never renders and the admin gate's
  // redirect loops on "Redirecting…". Render Outlet for any nested path and
  // only run the gate at the editor's exact path.
  const { id } = useParams({ from: '/universe/$id' });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const editorPath = `/universe/${id}`;
  const isEditorRoute = pathname === editorPath || pathname === `${editorPath}/`;
  if (!isEditorRoute) return <Outlet />;
  return <EditorAdminGate />;
}

export const Route = createFileRoute('/universe/$id')({
  component: UniverseTimelineEditor,
});
