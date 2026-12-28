/**
 * State for the characters, images and audio placed on the universe canvas.
 *
 * Their flow nodes are kept apart from the scene nodes: the editor rebuilds,
 * lays out, undoes and deletes scenes wholesale, and none of that should touch
 * these.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyNodeChanges, type Edge, type Node, type NodeChange } from 'reactflow';
import { ITEM_ID_PREFIX, readItems, type CanvasItem, type EntityDrag } from '@/lib/canvasItems';
import type { CanvasItemNodeData } from '@/components/flow/CanvasItemNode';

type XY = { x: number; y: number };

export interface CanvasUpload {
  id: string;
  name: string;
  progress: number;
  position: XY;
}

interface UseCanvasItemsArgs {
  getStoredEvents: () => Record<string, any>;
  setStoredEvents: (events: Record<string, any>) => void;
  /** Changes when the server copy has been loaded into the store. */
  hydratedAt: number;
  sceneNodes: Node[];
  actions: Pick<CanvasItemNodeData, 'onNewScene' | 'onLipsync' | 'onRemove'>;
  lipsyncing: string | null;
}

const LINK_COLOR = '#8b5cf6';

export function useCanvasItems({
  getStoredEvents,
  setStoredEvents,
  hydratedAt,
  sceneNodes,
  actions,
  lipsyncing,
}: UseCanvasItemsArgs) {
  const [items, setItems] = useState<CanvasItem[]>(() => readItems(getStoredEvents()));
  const [uploads, setUploads] = useState<CanvasUpload[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const reload = useCallback(() => setItems(readItems(getStoredEvents())), [getStoredEvents]);
  useEffect(reload, [reload, hydratedAt]);

  const write = useCallback(
    (change: (events: Record<string, any>) => void) => {
      const events = getStoredEvents();
      change(events);
      setStoredEvents(events);
      reload();
    },
    [getStoredEvents, setStoredEvents, reload]
  );

  const addItem = useCallback(
    (item: Omit<CanvasItem, 'id' | 'timestamp'>): string => {
      const id = `${ITEM_ID_PREFIX}${crypto.randomUUID()}`;
      write((events) => {
        events[id] = { ...item, timestamp: Date.now() };
      });
      return id;
    },
    [write]
  );

  /** One node per character or place: dropping it again moves it. */
  const placeEntity = useCallback(
    (entity: EntityDrag, position: XY, sceneId?: string): string => {
      const existing = itemsRef.current.find((i) => i.entityId === entity.entityId);
      if (!existing)
        return addItem({
          kind: 'entity',
          name: entity.name,
          url: entity.imageUrl,
          entityId: entity.entityId,
          entityKind: entity.entityKind,
          description: entity.description,
          position,
          sceneIds: sceneId ? [sceneId] : [],
        });
      write((events) => {
        const e = events[existing.id];
        events[existing.id] = {
          ...e,
          name: entity.name,
          url: entity.imageUrl,
          // Linking to another scene must not pull it away from the first.
          position: sceneId ? e.position : position,
          sceneIds: sceneId ? [...new Set([...existing.sceneIds, sceneId])] : existing.sceneIds,
          timestamp: Date.now(),
        };
      });
      return existing.id;
    },
    [addItem, write]
  );

  const link = useCallback(
    (itemIds: string[], sceneId: string) => {
      if (itemIds.length === 0) return;
      write((events) => {
        for (const id of itemIds) {
          const e = events[id];
          if (e && !(e.sceneIds ?? []).includes(sceneId))
            events[id] = {
              ...e,
              sceneIds: [...(e.sceneIds ?? []), sceneId],
              timestamp: Date.now(),
            };
        }
      });
    },
    [write]
  );

  const unlink = useCallback(
    (itemId: string, sceneId: string) =>
      write((events) => {
        const e = events[itemId];
        if (e)
          events[itemId] = {
            ...e,
            sceneIds: (e.sceneIds ?? []).filter((s: string) => s !== sceneId),
            timestamp: Date.now(),
          };
      }),
    [write]
  );

  /** Returns a function that puts the item back. */
  const removeItem = useCallback(
    (itemId: string) => {
      const saved = getStoredEvents()[itemId];
      write((events) => {
        delete events[itemId];
      });
      return () =>
        write((events) => {
          if (saved) events[itemId] = saved;
        });
    },
    [getStoredEvents, write]
  );

  const moveItems = useCallback(
    (moved: Pick<Node, 'id' | 'position'>[]) => {
      if (moved.length === 0) return;
      write((events) => {
        for (const n of moved)
          if (events[n.id])
            events[n.id] = { ...events[n.id], position: n.position, timestamp: Date.now() };
      });
    },
    [write]
  );

  // ── Flow nodes and edges ──────────────────────────────────────────

  // Keyed on ids and titles only: `sceneNodes` changes on every frame of a
  // drag, and rebuilding the item nodes then would snap them back mid-drag.
  const scenesKey = JSON.stringify(
    sceneNodes.flatMap((n) =>
      n.data?.nodeType === 'scene' && n.data.eventId
        ? [[String(n.data.eventId), n.id, n.data.label || `Scene ${n.data.eventId}`]]
        : []
    )
  );
  const sceneByEventId = useMemo(
    () =>
      new Map(
        (JSON.parse(scenesKey) as [string, string, string][]).map(([id, flowId, title]) => [
          id,
          { flowId, title },
        ])
      ),
    [scenesKey]
  );

  const [itemNodes, setItemNodes] = useState<Node<CanvasItemNodeData>[]>([]);
  useEffect(() => {
    setItemNodes((prev) => {
      const before = new Map(prev.map((n) => [n.id, n]));
      const nodes = items.map(
        (item): Node<CanvasItemNodeData> => ({
          // Keep what React Flow measured and selected.
          ...before.get(item.id),
          id: item.id,
          type: 'canvasItem',
          position: item.position,
          data: {
            item,
            timelineColor: LINK_COLOR,
            scenes: item.sceneIds.flatMap((id) => {
              const scene = sceneByEventId.get(id);
              return scene ? [{ id, title: scene.title }] : [];
            }),
            lipsyncing,
            onUnlink: unlink,
            ...actions,
          },
        })
      );
      const pending = uploads.map(
        (upload): Node<CanvasItemNodeData> => ({
          ...before.get(upload.id),
          id: upload.id,
          type: 'canvasItem',
          position: upload.position,
          draggable: false,
          selectable: false,
          data: { upload, timelineColor: LINK_COLOR },
        })
      );
      return [...nodes, ...pending];
    });
  }, [items, uploads, sceneByEventId, lipsyncing, unlink, actions]);

  const itemEdges = useMemo(
    (): Edge[] =>
      items.flatMap((item) =>
        item.sceneIds.flatMap((sceneId) => {
          const scene = sceneByEventId.get(sceneId);
          return scene
            ? [
                {
                  id: `link-${item.id}-${sceneId}`,
                  source: item.id,
                  target: scene.flowId,
                  style: { stroke: LINK_COLOR, strokeDasharray: '4,4' },
                },
              ]
            : [];
        })
      ),
    [items, sceneByEventId]
  );

  const onItemNodesChange = useCallback(
    (changes: NodeChange[]) => setItemNodes((nds) => applyNodeChanges(changes, nds)),
    []
  );

  return {
    items,
    itemsRef,
    itemNodes,
    itemEdges,
    onItemNodesChange,
    setUploads,
    addItem,
    placeEntity,
    link,
    removeItem,
    moveItems,
    reload,
  };
}
