/**
 * Drag and drop onto the universe canvas: files from the computer, characters
 * and places from the cast strip or sidebar, and past generations.
 *
 * On a scene, a video replaces its clip (the old one stays as a version) and
 * anything else is linked to it. On empty canvas, a video becomes a scene and
 * anything else an item, where it was dropped.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Node } from 'reactflow';
import { toast } from 'sonner';
import { isSelectableScene, nodeDisplayTitle } from '@/components/flow/selection';
import type { CanvasUpload } from '@/hooks/useCanvasItems';
import {
  classifyFile,
  decodeEntityDrag,
  ITEM_DRAG_MIME,
  MAX_DROP_FILES,
  titleFromFilename,
  type CanvasItem,
  type DropKind,
  type EntityDrag,
} from '@/lib/canvasItems';
import { uploadFile } from '@/lib/upload-file';

type XY = { x: number; y: number };

export interface DroppedClip {
  videoUrl: string;
  title: string;
  description?: string;
  position: XY;
  /** Uploaded here, so it is already in LOAR storage. */
  inStorage: boolean;
}

interface UseCanvasDropArgs {
  screenToFlowPosition: (p: XY) => XY;
  nodesRef: React.MutableRefObject<Node[]>;
  addClip: (clip: DroppedClip) => void;
  replaceClip: (eventId: string, videoUrl: string) => void;
  addItem: (item: Omit<CanvasItem, 'id' | 'timestamp'>) => string;
  placeEntity: (entity: EntityDrag, position: XY, sceneId?: string) => string;
  setUploads: React.Dispatch<React.SetStateAction<CanvasUpload[]>>;
  itemsRef: React.MutableRefObject<CanvasItem[]>;
}

const GENERATION_MIME = 'application/json';
/** Half of a scene card and of an item card, so they land under the pointer. */
const SCENE_CENTER = { x: 160, y: 144 };
const ITEM_CENTER = { x: 104, y: 90 };
const ITEM_SPACING = 230;

const hasFiles = (dt: DataTransfer) => dt.types.includes('Files');
const accepts = (dt: DataTransfer) =>
  hasFiles(dt) || dt.types.includes(ITEM_DRAG_MIME) || dt.types.includes(GENERATION_MIME);

export function useCanvasDrop(args: UseCanvasDropArgs) {
  const argsRef = useRef(args);
  argsRef.current = args;
  const [dropHint, setDropHint] = useState<{ sceneFlowId: string | null; text: string } | null>(
    null
  );

  const sceneUnder = (target: EventTarget | null): Node | undefined => {
    const id = (target as HTMLElement | null)
      ?.closest?.('.react-flow__node')
      ?.getAttribute('data-id');
    const node = id ? argsRef.current.nodesRef.current.find((n) => n.id === id) : undefined;
    return node && isSelectableScene(node) && node.data.eventId ? node : undefined;
  };

  // Missing the canvas with a file would otherwise open it in place of the editor.
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (e.dataTransfer && hasFiles(e.dataTransfer)) e.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  // Uploads outlive the editor only as a warning.
  const uploading = useRef(0);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (uploading.current > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const onDragOver = useCallback((event: React.DragEvent) => {
    const dt = event.dataTransfer;
    if (!accepts(dt)) return;
    event.preventDefault();
    dt.dropEffect = 'copy';

    const scene = sceneUnder(event.target);
    const isItem = dt.types.includes(ITEM_DRAG_MIME);
    const isVideo = !isItem && (hasFiles(dt) ? !!dt.items[0]?.type.startsWith('video/') : true);
    const text = scene
      ? isVideo
        ? `Replace the video in “${nodeDisplayTitle(scene)}”`
        : `Link to “${nodeDisplayTitle(scene)}”`
      : isVideo
        ? 'Drop to add a scene'
        : 'Drop to add to the canvas';
    const sceneFlowId = scene?.id ?? null;
    setDropHint((prev) =>
      prev?.text === text && prev.sceneFlowId === sceneFlowId ? prev : { text, sceneFlowId }
    );
  }, []);

  const onDragLeave = useCallback((event: React.DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as HTMLElement | null)) setDropHint(null);
  }, []);

  /**
   * Centre of the next free spot in a row above the scene. Branches stack
   * below, and the gaps beside it are narrower than an item.
   */
  const aboveScene = (scene: Node, index: number): XY => {
    const linked = argsRef.current.itemsRef.current.filter((i) =>
      i.sceneIds.includes(String(scene.data.eventId))
    ).length;
    return {
      x: scene.position.x + ITEM_CENTER.x + ITEM_SPACING * (linked + index),
      y: scene.position.y - 200,
    };
  };

  const placeFile = (kind: DropKind, url: string, name: string, at: XY, sceneId?: string) => {
    const { nodesRef, addClip, replaceClip, addItem } = argsRef.current;
    // The scene may have been deleted while the file uploaded.
    const scene = sceneId
      ? nodesRef.current.find((n) => n.data?.eventId === sceneId && isSelectableScene(n))
      : undefined;
    if (kind === 'video') {
      if (scene) {
        replaceClip(sceneId!, url);
        toast.success('Scene video replaced', {
          description: 'The previous video is still in this scene’s versions.',
        });
      } else {
        addClip({
          videoUrl: url,
          title: name,
          position: { x: at.x - SCENE_CENTER.x, y: at.y - SCENE_CENTER.y },
          inStorage: true,
        });
      }
      return;
    }
    addItem({
      kind,
      name,
      url,
      position: { x: at.x - ITEM_CENTER.x, y: at.y - ITEM_CENTER.y },
      sceneIds: scene ? [sceneId!] : [],
    });
  };

  const addFiles = useCallback(async (dropped: File[], point: XY, scene?: Node) => {
    const files: { file: File; kind: DropKind }[] = [];
    const rejected: string[] = [];
    for (const file of dropped) {
      const result = classifyFile(file);
      if ('error' in result) rejected.push(`${file.name}: ${result.error}`);
      else files.push({ file, kind: result.kind });
    }
    if (files.length > MAX_DROP_FILES) {
      rejected.push(`Only the first ${MAX_DROP_FILES} files were added`);
      files.length = MAX_DROP_FILES;
    }
    if (rejected.length > 0)
      toast.error('Some files were not added', { description: rejected.join('. ') });

    const { setUploads } = argsRef.current;
    let clipUsed = false;
    let clips = 0;
    let others = 0;
    const jobs = files.map(({ file, kind }) => {
      // Only one clip can replace the scene's video; the rest become scenes.
      const onScene = !!scene && (kind !== 'video' || !clipUsed);
      if (kind === 'video' && onScene) clipUsed = true;
      let at: XY;
      if (scene && kind !== 'video') at = aboveScene(scene, others++);
      else if (scene) at = { x: point.x + 380 * clips++, y: point.y + (onScene ? 0 : 320) };
      else if (kind === 'video') at = { x: point.x + 380 * clips++, y: point.y };
      else at = { x: point.x + ITEM_SPACING * others++, y: point.y + (clips > 0 ? 320 : 0) };
      return {
        id: `upload-${crypto.randomUUID()}`,
        file,
        kind,
        at,
        name: titleFromFilename(file.name),
        sceneId: onScene ? String(scene!.data.eventId) : undefined,
      };
    });

    setUploads((prev) => [
      ...prev,
      ...jobs.map((j) => ({
        id: j.id,
        name: j.name,
        progress: 0,
        position: { x: j.at.x - ITEM_CENTER.x, y: j.at.y - 30 },
      })),
    ]);
    uploading.current += jobs.length;
    for (const job of jobs) {
      try {
        const manifest = await uploadFile(job.file, (progress) =>
          setUploads((prev) => prev.map((u) => (u.id === job.id ? { ...u, progress } : u)))
        );
        const url = manifest.uploads[0]?.url;
        if (!url) throw new Error('Storage returned no link');
        placeFile(job.kind, url, job.name, job.at, job.sceneId);
      } catch (err) {
        toast.error(`Could not upload ${job.file.name}`, {
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        uploading.current -= 1;
        setUploads((prev) => prev.filter((u) => u.id !== job.id));
      }
    }
  }, []);

  const addEntity = useCallback((entity: EntityDrag, point: XY, scene?: Node) => {
    const center = scene ? aboveScene(scene, 0) : point;
    const position = { x: center.x - ITEM_CENTER.x, y: center.y - ITEM_CENTER.y };
    argsRef.current.placeEntity(entity, position, scene ? String(scene.data.eventId) : undefined);
  }, []);

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      setDropHint(null);
      const dt = event.dataTransfer;
      if (!accepts(dt)) return;
      event.preventDefault();
      const point = argsRef.current.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const scene = sceneUnder(event.target);

      // Before files: dragging a card by its picture also carries the picture.
      const rawEntity = dt.getData(ITEM_DRAG_MIME);
      if (rawEntity) {
        // Let go over the strip it came from.
        if ((event.target as HTMLElement).closest('.react-flow__panel')) return;
        const entity = decodeEntityDrag(rawEntity);
        if (entity) addEntity(entity, point, scene);
        return;
      }

      const rawGeneration = dt.getData(GENERATION_MIME);
      if (rawGeneration) {
        let gen: { videoUrl?: string; title?: string; description?: string };
        try {
          gen = JSON.parse(rawGeneration);
        } catch {
          return;
        }
        if (!gen?.videoUrl) return;
        if (scene) {
          argsRef.current.replaceClip(String(scene.data.eventId), gen.videoUrl);
          toast.success('Scene video replaced', {
            description: 'The previous video is still in this scene’s versions.',
          });
        } else
          argsRef.current.addClip({
            videoUrl: gen.videoUrl,
            title: gen.title || 'Untitled scene',
            description: gen.description,
            position: { x: point.x - SCENE_CENTER.x, y: point.y - SCENE_CENTER.y },
            inStorage: false,
          });
        return;
      }

      void addFiles([...dt.files], point, scene);
    },
    [addEntity, addFiles]
  );

  return { dropHint, onDragOver, onDragLeave, onDrop, addEntity };
}
