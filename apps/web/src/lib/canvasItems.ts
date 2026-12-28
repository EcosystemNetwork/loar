/**
 * Canvas items: characters, places, images and audio placed on the universe
 * canvas next to the scenes. An item linked to a scene is a reference for it.
 *
 * They share the scene event map (see useUniverseEvents), so they sync the same
 * way, but under `item-` keys and without a `videoUrl`, which is what keeps
 * them from being read as scenes.
 */

export const ITEM_ID_PREFIX = 'item-';
/** Drag payload for something already in LOAR (a character card, a sidebar row). */
export const ITEM_DRAG_MIME = 'application/x-loar-item';
/** `image.imageToImage` accepts two reference images. */
export const MAX_FRAME_REFERENCES = 2;
/** The upload endpoint allows 10 a minute and 200 MB each. */
export const MAX_DROP_FILES = 10;
export const MAX_DROP_BYTES = 200 * 1024 * 1024;

export type CanvasItemKind = 'entity' | 'image' | 'audio';

export interface CanvasItem {
  id: string;
  kind: CanvasItemKind;
  name: string;
  /** The picture, or the sound file. Entities may have neither. */
  url: string | null;
  entityId?: string;
  /** 'person', 'place', 'lore', … */
  entityKind?: string;
  description?: string;
  position: { x: number; y: number };
  /** Event ids of the scenes this is linked to. */
  sceneIds: string[];
  timestamp: number;
}

export interface EntityDrag {
  entityId: string;
  name: string;
  entityKind: string;
  imageUrl: string | null;
  description?: string;
}

type EventMap = Record<string, any>;

export const isItemId = (id: string | null | undefined): boolean =>
  !!id && id.startsWith(ITEM_ID_PREFIX);

export function readItems(events: EventMap): CanvasItem[] {
  return Object.entries(events)
    .filter(
      ([id, e]) =>
        isItemId(id) && Number.isFinite(e?.position?.x) && Number.isFinite(e?.position?.y)
    )
    .map(([id, e]) => ({ ...e, id, sceneIds: Array.isArray(e.sceneIds) ? e.sceneIds : [] }))
    .sort((a, b) => a.timestamp - b.timestamp);
}

/** Pictures linked to a scene, oldest link first, capped at what the API takes. */
export function sceneReferences(items: CanvasItem[], sceneId: string): CanvasItem[] {
  return items
    .filter((i) => i.kind !== 'audio' && i.url && i.sceneIds.includes(sceneId))
    .slice(0, MAX_FRAME_REFERENCES);
}

interface EntityLike {
  id: string;
  name: string;
  kind: string;
  imageUrl?: string | null;
  description?: string;
}

export function toEntityDrag(e: EntityLike): EntityDrag {
  return {
    entityId: e.id,
    name: e.name,
    entityKind: e.kind,
    imageUrl: e.imageUrl || null,
    description: e.description?.slice(0, 1000),
  };
}

export function setEntityDrag(dataTransfer: DataTransfer, e: EntityLike): void {
  dataTransfer.setData(ITEM_DRAG_MIME, JSON.stringify(toEntityDrag(e)));
  dataTransfer.effectAllowed = 'copy';
}

export function decodeEntityDrag(raw: string): EntityDrag | null {
  try {
    const e = JSON.parse(raw);
    return typeof e?.entityId === 'string' && typeof e?.name === 'string' ? e : null;
  } catch {
    return null;
  }
}

export type DropKind = 'video' | 'image' | 'audio';

const EXTENSIONS: Record<string, DropKind> = {
  mp4: 'video',
  m4v: 'video',
  webm: 'video',
  mov: 'video',
  jpg: 'image',
  jpeg: 'image',
  png: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  flac: 'audio',
  aac: 'audio',
  m4a: 'audio',
};

/** What a dropped file becomes, or why it can't be used. */
export function classifyFile(
  file: Pick<File, 'name' | 'size'>
): { kind: DropKind } | { error: string } {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (['glb', 'gltf', 'obj', 'stl', 'fbx'].includes(ext))
    return { error: '3D models go in the Character studio' };
  if (['avi', 'mkv', 'wmv'].includes(ext))
    return { error: 'Browsers can’t play this format. Convert it to MP4 first' };
  if (['heic', 'heif', 'svg', 'tif', 'tiff'].includes(ext))
    return { error: 'Convert it to JPG or PNG first' };
  const kind = EXTENSIONS[ext];
  if (!kind) return { error: 'Only video, image and audio files can be dropped here' };
  if (file.size === 0) return { error: 'The file is empty' };
  if (file.size > MAX_DROP_BYTES) return { error: 'The file is over 200 MB' };
  return { kind };
}

export function titleFromFilename(name: string): string {
  const title = name
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return title.slice(0, 80) || 'Untitled';
}

/** Point scenes and items that referenced `from` at `to`. */
function repoint(events: EventMap, from: string, to: string): EventMap {
  return Object.fromEntries(
    Object.entries(events).map(([id, e]) => {
      if (isItemId(id) && e?.sceneIds?.includes(from))
        return [id, { ...e, sceneIds: e.sceneIds.map((s: string) => (s === from ? to : s)) }];
      if (e?.sourceNodeId != null && String(e.sourceNodeId) === from)
        return [id, { ...e, sourceNodeId: to }];
      return [id, e];
    })
  );
}

function rename(events: EventMap, from: string, to: string): EventMap {
  const { [from]: moved, ...rest } = events;
  return { ...repoint(rest, from, to), [to]: { ...moved, eventId: to } };
}

/**
 * The server just gave a saved scene the number `savedId`. If an unsaved scene
 * was using that number locally, move it to `freeId`; otherwise its video would
 * show up on the saved scene and the unsaved one would vanish.
 */
export function vacateSceneId(events: EventMap, savedId: string, freeId: string): EventMap {
  return events[savedId] ? rename(events, savedId, freeId) : events;
}

/** An unsaved scene was saved as `savedId`: move its data and links across. */
export function promoteDraft(
  events: EventMap,
  draftId: string,
  savedId: string,
  freeId: string
): EventMap {
  if (draftId === savedId) return events;
  return rename(vacateSceneId(events, savedId, freeId), draftId, savedId);
}
