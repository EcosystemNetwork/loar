/**
 * A character, place, image or sound on the universe canvas, or a file still
 * uploading to it. Drag from its right edge to a scene to link the two.
 */
import { memo } from 'react';
import { Handle, Position } from 'reactflow';
import { Clapperboard, ImageOff, Loader2, Mic2, Music, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SmartImage } from '@/components/SmartImage';
import { resolveIpfsUrlPreferred } from '@/utils/ipfs-url';
import type { CanvasItem } from '@/lib/canvasItems';
import type { CanvasUpload } from '@/hooks/useCanvasItems';

export interface CanvasItemNodeData {
  item?: CanvasItem;
  upload?: CanvasUpload;
  /** Minimap colour. */
  timelineColor: string;
  scenes?: { id: string; title: string }[];
  /** `<itemId>:<sceneId>` of the lip-sync that is running. */
  lipsyncing?: string | null;
  onNewScene?: (item: CanvasItem) => void;
  onLipsync?: (item: CanvasItem, sceneId: string) => void;
  onRemove?: (item: CanvasItem) => void;
  onUnlink?: (itemId: string, sceneId: string) => void;
}

const KIND_LABEL: Record<string, string> = {
  person: 'Character',
  place: 'Place',
  thing: 'Item',
  lore: 'Lore',
};

function CanvasItemNodeImpl({ data }: { data: CanvasItemNodeData }) {
  const { item, upload, scenes = [] } = data;

  if (upload)
    return (
      <div
        role="status"
        className="w-52 rounded-lg border-2 border-dashed border-violet-500/70 bg-card p-3"
      >
        <p className="flex items-center gap-2 text-xs font-medium">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-400" />
          <span className="truncate">{upload.name}</span>
        </p>
        <div className="mt-2 h-1.5 overflow-hidden rounded bg-muted">
          <div className="h-full bg-violet-500" style={{ width: `${upload.progress}%` }} />
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {upload.progress < 100 ? `Uploading ${upload.progress}%` : 'Storing…'}
        </p>
      </div>
    );

  if (!item) return null;
  const isAudio = item.kind === 'audio';

  return (
    <div className="group w-52 rounded-lg border-2 border-violet-500/60 bg-card shadow-sm">
      <div className="flex items-center gap-1 px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={item.name}>
          {item.name}
        </span>
        <span className="text-[10px] text-muted-foreground">
          {item.kind === 'entity'
            ? (KIND_LABEL[item.entityKind ?? ''] ?? item.entityKind)
            : isAudio
              ? 'Audio'
              : 'Image'}
        </span>
        <button
          type="button"
          className="nodrag text-muted-foreground hover:text-foreground"
          aria-label={`Remove ${item.name} from the canvas`}
          onClick={() => data.onRemove?.(item)}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {isAudio ? (
        <div className="px-2">
          <Music className="mx-auto my-2 h-6 w-6 text-violet-400" />
          <audio
            controls
            preload="none"
            src={item.url ? resolveIpfsUrlPreferred(item.url) : undefined}
            className="nodrag h-8 w-full"
          />
        </div>
      ) : item.url ? (
        <SmartImage
          src={item.url}
          alt={item.name}
          draggable={false}
          className="h-32 w-full bg-muted object-cover object-top"
        />
      ) : (
        <div className="flex h-20 flex-col items-center justify-center gap-1 bg-muted text-muted-foreground">
          <ImageOff className="h-5 w-5" />
          <span className="text-[11px]">No picture to generate from</span>
        </div>
      )}

      <div className="space-y-1.5 p-2">
        {scenes.map((s) => (
          <div key={s.id} className="flex items-center gap-1 rounded bg-violet-500/10 px-1.5 py-1">
            <span className="min-w-0 flex-1 truncate text-[11px]">{s.title}</span>
            {isAudio && (
              <button
                type="button"
                className="nodrag flex items-center gap-1 text-[11px] text-violet-400 hover:underline disabled:opacity-50"
                disabled={!!data.lipsyncing}
                title="Move the characters’ mouths to this audio. Costs credits."
                onClick={() => data.onLipsync?.(item, s.id)}
              >
                {data.lipsyncing === `${item.id}:${s.id}` ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Mic2 className="h-3 w-3" />
                )}
                Lip-sync
              </button>
            )}
            <button
              type="button"
              className="nodrag text-muted-foreground hover:text-foreground"
              aria-label={`Unlink ${item.name} from ${s.title}`}
              onClick={() => data.onUnlink?.(item.id, s.id)}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
        {!isAudio && item.url && (
          <Button
            size="sm"
            variant="outline"
            className="nodrag h-7 w-full text-xs"
            onClick={() => data.onNewScene?.(item)}
          >
            <Clapperboard className="mr-1.5 h-3.5 w-3.5" />
            {item.kind === 'image' ? 'Animate' : 'New scene with this'}
          </Button>
        )}
        {scenes.length === 0 && (isAudio || item.url) && (
          <p className="text-[10px] leading-tight text-muted-foreground">
            {isAudio
              ? 'Drag from the dot to a scene to lip-sync it.'
              : 'Drag from the dot to a scene to use this when it’s regenerated.'}
          </p>
        )}
      </div>

      <Handle
        type="source"
        position={Position.Right}
        className="!h-4 !w-4 !border-2 !border-background !bg-violet-500"
      />
    </div>
  );
}

export const CanvasItemNode = memo(CanvasItemNodeImpl);
