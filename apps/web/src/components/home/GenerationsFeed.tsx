/**
 * The generations grid under the homepage prompt: everyone's public work, or
 * the signed-in user's own, newest first.
 */
import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ContentCard } from '@/components/home/HomeSections';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { FilterBar, FilterGroup, FilterPill } from '@/components/ui/filter-pill';
import { Skeleton } from '@/components/ui/skeleton';
import { trpcClient } from '@/utils/trpc';
import { Sparkles } from 'lucide-react';

const PAGE_SIZE = 30;

const MEDIA = [
  { id: undefined, label: 'All' },
  { id: 'ai-video', label: 'Video' },
  { id: 'ai-image', label: 'Image' },
  { id: '3d', label: '3D' },
] as const;

type Page = { items: any[]; nextCursor?: string | null };

const GRID =
  'grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6';

export function GenerationsFeed({ signedIn }: { signedIn: boolean }) {
  const [scope, setScope] = useState<'community' | 'mine'>('community');
  const [media, setMedia] = useState<(typeof MEDIA)[number]['id']>();
  const mine = signedIn && scope === 'mine';

  const {
    data,
    isLoading,
    isError,
    error,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    // 'my-content' prefix: deletes on /my-works invalidate this list too.
    queryKey: mine ? ['my-content', 'home'] : ['content', 'feed', 'home', media ?? 'all'],
    queryFn: ({ pageParam }): Promise<Page> =>
      mine
        ? trpcClient.content.myContent.query({ limit: PAGE_SIZE, cursor: pageParam })
        : trpcClient.content.feed.query({
            limit: PAGE_SIZE,
            cursor: pageParam,
            mediaType: media,
          }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 60_000,
  });

  const items = data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div>
      <FilterBar className="mb-5">
        {signedIn && (
          <FilterGroup>
            <FilterPill active={!mine} onClick={() => setScope('community')}>
              Community
            </FilterPill>
            <FilterPill active={mine} onClick={() => setScope('mine')}>
              Yours
            </FilterPill>
          </FilterGroup>
        )}
        {!mine && (
          <FilterGroup>
            {MEDIA.map((m) => (
              <FilterPill key={m.label} active={media === m.id} onClick={() => setMedia(m.id)}>
                {m.label}
              </FilterPill>
            ))}
          </FilterGroup>
        )}
      </FilterBar>

      {isLoading ? (
        <div className={GRID} aria-busy="true" aria-label="Loading generations">
          {Array.from({ length: 12 }, (_, i) => (
            <Skeleton key={i} className="aspect-[3/4] rounded-xl" />
          ))}
        </div>
      ) : isError && items.length === 0 ? (
        <ErrorState
          title="Couldn’t load generations"
          description="The server didn’t answer. Try again in a moment."
          error={error}
          onRetry={() => void refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Sparkles}
          title={mine ? 'You haven’t made anything yet' : 'Nothing here yet'}
          description="Describe something in the prompt above to get started."
        />
      ) : (
        <>
          <div className={GRID}>
            {items.map((item) => (
              <ContentCard key={item.id} item={item} className="w-full md:w-full" />
            ))}
          </div>
          {hasNextPage && (
            <div className="mt-8 flex justify-center">
              <Button
                variant="outline"
                className="rounded-full"
                disabled={isFetchingNextPage}
                onClick={() => void fetchNextPage()}
              >
                {isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
