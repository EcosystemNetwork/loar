/**
 * /activity page: the full public history of the site ("Global"), and the same
 * history narrowed to people you follow ("Following").
 */
import { pageHead } from '@/lib/page-head';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { useWalletAuth } from '@/lib/wallet-auth';
import { Button } from '@/components/ui/button';
import { ActivityRow } from '@/components/ActivityRow';

export const Route = createFileRoute('/activity')({
  head: () => pageHead('Activity', 'See what creators are making on LOAR right now.'),
  component: ActivityPage,
});

const PAGE_SIZE = 50;

function ActivityPage() {
  const { isAuthenticated } = useWalletAuth();
  const [tab, setTab] = useState<'global' | 'following'>('global');
  const needsSignIn = tab === 'following' && !isAuthenticated;

  const feed = useInfiniteQuery({
    queryKey: ['activity', tab],
    queryFn: ({ pageParam }) => {
      const input = { limit: PAGE_SIZE, cursor: pageParam };
      return tab === 'following'
        ? trpcClient.social.getActivityFeed.query(input)
        : trpcClient.social.getGlobalFeed.query(input);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    enabled: !needsSignIn,
  });
  const events = feed.data?.pages.flatMap((page) => page.events) ?? [];

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="max-w-2xl mx-auto px-4 py-8">
        <h1 className="text-3xl font-bold mb-6">Activity</h1>

        <div className="flex gap-2 mb-6">
          {(['global', 'following'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              aria-pressed={tab === t}
              className={`px-4 py-2 rounded-lg text-sm font-medium capitalize transition-colors ${
                tab === t
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        {needsSignIn ? (
          <p className="text-center py-12 text-muted-foreground text-lg">
            Sign in to see activity from creators you follow
          </p>
        ) : feed.isLoading ? (
          <div className="space-y-4">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="flex gap-3 animate-pulse">
                <div className="w-9 h-9 rounded-full bg-muted" />
                <div className="flex-1">
                  <div className="h-4 bg-muted rounded w-3/4 mb-2" />
                  <div className="h-3 bg-muted rounded w-1/2" />
                </div>
              </div>
            ))}
          </div>
        ) : feed.isError && events.length === 0 ? (
          <div className="bg-red-900/20 border border-red-800 rounded-xl p-6 text-center">
            <p className="text-red-400 mb-3">Failed to load activity feed</p>
            <Button variant="outline" size="sm" onClick={() => feed.refetch()}>
              Try again
            </Button>
          </div>
        ) : events.length === 0 ? (
          <p className="text-center py-12 text-muted-foreground text-lg">
            {tab === 'following' ? 'No activity yet from creators you follow' : 'No activity yet'}
          </p>
        ) : (
          <>
            <div className="space-y-1">
              {events.map((event) => (
                <ActivityRow key={event.id} event={event} />
              ))}
            </div>
            {feed.hasNextPage && (
              <div className="text-center pt-6">
                <Button
                  variant="outline"
                  onClick={() => feed.fetchNextPage()}
                  disabled={feed.isFetchingNextPage}
                >
                  {feed.isFetchingNextPage ? 'Loading…' : 'Load older activity'}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
