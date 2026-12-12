/**
 * Remix — reopen /create with an asset's recipe (prompt, model, reference
 * image, universe) preloaded, so anyone can recreate or riff on it in one click.
 *
 * Two entry points:
 *   - <RemixLinkButton event={…} />  when the caller already has the lineage event.
 *   - <RemixAssetButton assetId={…} /> for feed cards: resolves the recipe from
 *     lineage on click (a published content item's own event has no model, so
 *     we walk up to the nearest generation that does).
 */
import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Loader2, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import { trpcClient } from '@/utils/trpc';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  PROMPT_MAX,
  buildRemixSearch,
  canRemix,
  remixSearchFromChain,
  type RemixEvent,
  type RemixSearch,
} from '@/lib/remix';

export function RemixLinkButton({ event, className }: { event: RemixEvent; className?: string }) {
  if (!canRemix(event)) return null;
  return (
    <Link to="/create" search={buildRemixSearch(event)}>
      <Button size="sm" variant="secondary" className={cn('h-7 gap-1 text-xs', className)}>
        <Wand2 className="h-3 w-3" /> Remix
      </Button>
    </Link>
  );
}

type MediaType = string | null | undefined;

function modeFromMediaType(mediaType: MediaType): 'image' | 'video' | null {
  if (!mediaType) return null;
  if (mediaType.includes('image')) return 'image';
  if (mediaType.includes('video')) return 'video';
  return null;
}

/**
 * Feed-card Remix. Stops propagation so the surrounding clickable card does
 * not also open. Falls back to the item's description when no lineage exists
 * (assets generated before lineage shipped).
 */
export function RemixAssetButton({
  assetId,
  mediaType,
  fallbackPrompt,
  className,
}: {
  assetId: string | null | undefined;
  mediaType: MediaType;
  fallbackPrompt?: string | null;
  className?: string;
}) {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const fallbackMode = modeFromMediaType(mediaType);
  if (!assetId || !fallbackMode) return null;

  const onClick = async (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    try {
      let search: RemixSearch | null = null;
      try {
        const chain = (await trpcClient.lineage.ancestors.query({ assetId })) as RemixEvent[];
        search = remixSearchFromChain(chain ?? []);
      } catch {
        // No visible lineage — fall through to the description fallback.
      }
      if (!search) {
        search = {
          mode: fallbackMode,
          ...(fallbackPrompt ? { prompt: fallbackPrompt.slice(0, PROMPT_MAX) } : {}),
        };
        if (!fallbackPrompt) toast.info('No recipe recorded for this one — starting fresh.');
      }
      await navigate({ to: '/create', search });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      size="sm"
      variant="secondary"
      className={cn('h-7 gap-1 text-xs', className)}
      onClick={onClick}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label="Remix this"
    >
      {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wand2 className="h-3 w-3" />} Remix
    </Button>
  );
}
