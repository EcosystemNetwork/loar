/** Wiki "Activity" tab, also the Global tab of /activity: generated items in the order they were generated, latest first. */
import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Activity, Box, Clock, Film, ImageIcon, Music } from 'lucide-react';
import { trpcClient } from '@/utils/trpc';
import { proxiedImage } from '@/utils/img-proxy';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { MediaLightbox } from '@/components/gallery/MediaLightbox';
import { generatedInOrder, type GeneratedItem } from './activity';

const KINDS = {
  image: { label: 'Image', icon: ImageIcon },
  video: { label: 'Video', icon: Film },
  audio: { label: 'Audio', icon: Music },
  '3d': { label: '3D model', icon: Box },
};

function kindOf(mediaType?: string) {
  return KINDS[(mediaType ?? '').replace('ai-', '') as keyof typeof KINDS] ?? KINDS.image;
}

function formatTime(createdAt?: string | null): string {
  const date = createdAt ? new Date(createdAt) : null;
  if (!date || isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function ItemThumb({ item }: { item: GeneratedItem }) {
  const [failed, setFailed] = useState(false);
  const { label, icon: Icon } = kindOf(item.mediaType);
  const still = item.thumbnailUrl || (label === 'Image' ? item.mediaUrl : null);
  return (
    <div className="h-14 w-14 flex-shrink-0 rounded-md overflow-hidden bg-muted flex items-center justify-center">
      {still && !failed ? (
        <img
          src={proxiedImage(still) || still}
          alt=""
          loading="lazy"
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <Icon className="h-5 w-5 text-muted-foreground" />
      )}
    </div>
  );
}

export function ActivityTab({ universeAddress }: { universeAddress?: string }) {
  const [openItem, setOpenItem] = useState<any>(null);
  const { data, isLoading, isError, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useInfiniteQuery({
      queryKey: ['wiki', 'activity', universeAddress],
      queryFn: ({ pageParam }) =>
        trpcClient.gallery.browse.query({
          universeId: universeAddress,
          sortBy: 'newest',
          limit: 50,
          cursor: pageParam,
        }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    });

  const items = generatedInOrder((data?.pages ?? []).map((p) => p.items as GeneratedItem[]));

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        {universeAddress ? 'Generated in this universe' : 'Generated across all public universes'},
        latest first
      </p>

      {isLoading && <div className="text-center py-12 text-muted-foreground">Loading…</div>}

      {isError && items.length === 0 && (
        <div className="text-center py-12 text-muted-foreground">Couldn't load activity.</div>
      )}

      {!isLoading && !isError && !hasNextPage && items.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <Activity className="h-8 w-8 mx-auto mb-3 text-muted-foreground/50" />
          <p>Nothing generated yet.</p>
        </div>
      )}

      <div className="space-y-2">
        {items.map((item) => (
          <Card key={item.id} className="overflow-hidden p-0">
            <button
              type="button"
              onClick={() => setOpenItem(item)}
              className="w-full text-left flex items-center gap-3 p-3 hover:bg-muted/30 transition-colors"
            >
              <ItemThumb item={item} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{item.title || 'Untitled'}</p>
                <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-muted-foreground">
                  <Badge variant="outline" className="text-[10px] py-0 h-4">
                    {kindOf(item.mediaType).label}
                  </Badge>
                  {!universeAddress && item.universeName && (
                    <span className="truncate">{item.universeName}</span>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {formatTime(item.createdAt)}
                  </span>
                </div>
              </div>
            </button>
          </Card>
        ))}
      </div>

      {hasNextPage && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
            {isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}

      <MediaLightbox
        content={openItem}
        onClose={() => setOpenItem(null)}
        onNavigate={(item) => setOpenItem(item)}
      />
    </div>
  );
}
