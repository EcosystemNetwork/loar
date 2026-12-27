/**
 * Discover Page
 *
 * Tabs: Universes (default) · Creators · Content · Videos
 * Top: Trending hero section with global trending content.
 * All cards are clickable with proper routing.
 * Content cards show universe context.
 */
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery, useInfiniteQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { UserText } from '@/components/user-text';

import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { FilterBar, FilterGroup, FilterPill } from '@/components/ui/filter-pill';
import { ContentLaneBadge } from '@/components/ContentLaneBadge';
import { RemixAssetButton } from '@/components/RemixButton';
import { QueryState } from '@/components/QueryState';
import { resolveIpfsUrlPreferred } from '@/utils/ipfs-url';
import { SmartImage } from '@/components/SmartImage';
import { useResolvedIpfsUrl } from '@/hooks/useResolvedIpfsUrl';
import { ModelViewer } from '@/components/ModelViewerLazy';
import { Model3DThumbnail } from '@/components/Model3DThumbnailLazy';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { createContext, useContext, useState, useRef, useEffect, useCallback } from 'react';
import {
  Search,
  Users,
  Play,
  Sparkles,
  DollarSign,
  Image as ImageIcon,
  Film,
  Grid3X3,
  Clapperboard,
  Loader2,
  Volume2,
  VolumeX,
  ChevronLeft,
  ChevronRight,
  Globe,
  TrendingUp,
  Flame,
  Star,
  Eye,
  Lock,
  Crown,
  Box,
  Rotate3d,
  BookOpen,
} from 'lucide-react';
import { pageHead } from '@/lib/page-head';
import { HomeEpisodeVideo } from '@/components/home/HomeEpisodeVideo';

/** "1 view" / "1.2K views". Zero-view items show nothing — an empty count reads as a dead product. */
function formatViews(n: number | null | undefined): string {
  const v = n ?? 0;
  const num =
    v >= 1_000_000
      ? `${(v / 1_000_000).toFixed(1)}M`
      : v >= 1_000
        ? `${(v / 1_000).toFixed(1)}K`
        : String(v);
  return `${num} ${v === 1 ? 'view' : 'views'}`;
}

export const Route = createFileRoute('/discover')({
  head: () =>
    pageHead(
      'Discover universes',
      'Browse AI-made cinematic universes, creators, episodes and 3D models on LOAR.'
    ),
  component: DiscoverPage,
});

function DiscoverPage() {
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState('universes');
  const [contentFilter, setContentFilter] = useState<'all' | 'fan' | 'original' | 'licensed'>(
    'all'
  );
  const [mediaFilter, setMediaFilter] = useState<string | undefined>();
  // Item opened from any card — shown in place instead of routing to /gallery or /wiki.
  const [viewing, setViewing] = useState<any | null>(null);

  const {
    data: profilesData,
    isLoading: profilesLoading,
    isError: profilesError,
    refetch: profilesRefetch,
  } = useQuery({
    queryKey: ['discover-profiles', search],
    queryFn: () => trpcClient.profiles.discover.query({ search: search || undefined, limit: 30 }),
    enabled: activeTab === 'creators',
  });

  const {
    data: contentData,
    isLoading: contentLoading,
    isError: contentError,
    refetch: contentRefetch,
  } = useQuery({
    queryKey: ['discover-content', search, contentFilter, mediaFilter],
    queryFn: () =>
      trpcClient.content.feed.query({
        search: search || undefined,
        classification: contentFilter === 'all' ? undefined : contentFilter,
        mediaType: mediaFilter as any,
        limit: 30,
      }),
    enabled: activeTab === 'content',
  });

  const { data: trendingData, isLoading: trendingLoading } = useQuery({
    queryKey: ['discover-trending'],
    queryFn: () => trpcClient.feed.getGlobalTrending.query({ limit: 6 }),
  });

  const profiles = profilesData?.profiles || [];
  const contentItems = contentData?.items || [];
  const trendingItems = trendingData?.items || [];

  return (
    <DiscoverViewerContext.Provider value={setViewing}>
      <div className="min-h-screen bg-background">
        {/* Hero — Trending Section */}
        <div className="relative isolate border-b border-border/60">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_10%_0%,color-mix(in_oklch,var(--primary)_12%,transparent),transparent_55%)]"
          />
          <div className="container mx-auto px-4 sm:px-6 pt-8 pb-8 sm:pt-12 sm:pb-10">
            <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between mb-8 sm:mb-10">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.25em] text-primary mb-2">
                  Discover
                </p>
                <h1 className="font-display text-3xl sm:text-4xl md:text-5xl font-semibold tracking-[-0.02em] leading-[1.05] text-balance">
                  Worlds worth getting lost in
                </h1>
                <p className="text-muted-foreground text-sm sm:text-base mt-2">
                  Explore universes, creators, and AI-generated stories.
                </p>
              </div>

              {/* Search */}
              <div className="relative w-full md:max-w-md">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search universes, creators, content…"
                  aria-label="Search Discover"
                  className="pl-11 h-12 rounded-full bg-card/70 text-base border-border focus-visible:border-primary/60"
                />
              </div>
            </div>

            {(trendingLoading || trendingItems.length > 0) && (
              <div className="flex items-baseline justify-between mb-4">
                <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight">
                  Trending now
                </h2>
                <Link
                  to="/leaderboard"
                  className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                >
                  Leaderboard →
                </Link>
              </div>
            )}

            {/* Trending Cards */}
            {trendingItems.length > 0 && (
              <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-1 snap-x scrollbar-none sm:mx-0 sm:px-0 md:grid md:grid-cols-3 md:overflow-visible lg:grid-cols-6 [&>*]:w-[42vw] [&>*]:shrink-0 [&>*]:snap-start md:[&>*]:w-auto">
                {trendingItems.map((item: any, i: number) => (
                  <TrendingCard
                    key={item.id || item.contentId || i}
                    item={item}
                    // Admin-pinned items lead the row; rank the rest from #1.
                    rank={i - trendingItems.filter((t: any) => t.pinned).length}
                  />
                ))}
              </div>
            )}
            {trendingLoading && (
              <div className="flex gap-3 overflow-hidden md:grid md:grid-cols-3 lg:grid-cols-6 [&>*]:w-[42vw] [&>*]:shrink-0 md:[&>*]:w-auto">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="rounded-xl bg-muted animate-pulse aspect-[3/4]" />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Main Content */}
        <div className="container mx-auto px-4 sm:px-6 py-6 sm:py-8">
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <div className="flex items-center justify-between mb-4 sm:mb-6 flex-wrap gap-3 sm:gap-4">
              <div className="-mx-4 sm:mx-0 px-4 sm:px-0 overflow-x-auto scrollbar-none">
                <TabsList className="w-max">
                  <TabsTrigger value="universes" className="gap-1">
                    <Globe className="h-4 w-4" /> Universes
                  </TabsTrigger>
                  <TabsTrigger value="creators" className="gap-1">
                    <Users className="h-4 w-4" /> Creators
                  </TabsTrigger>
                  <TabsTrigger value="content" className="gap-1">
                    <Grid3X3 className="h-4 w-4" /> Content
                  </TabsTrigger>
                  <TabsTrigger value="videos" className="gap-1">
                    <Film className="h-4 w-4" /> Videos
                  </TabsTrigger>
                  <TabsTrigger value="3d" className="gap-1">
                    <Rotate3d className="h-4 w-4" /> 3D Models
                  </TabsTrigger>
                </TabsList>
              </div>

              {/* Content sub-filters */}
              {activeTab === 'content' && (
                <FilterBar className="w-full">
                  <FilterGroup label="Rights">
                    {(
                      [
                        { value: 'all', label: 'All', icon: Grid3X3 },
                        { value: 'fan', label: 'Fan', icon: Sparkles },
                        { value: 'original', label: 'Original', icon: DollarSign },
                        { value: 'licensed', label: 'Licensed', icon: Lock },
                      ] as const
                    ).map((opt) => (
                      <FilterPill
                        key={opt.value}
                        active={contentFilter === opt.value}
                        onClick={() => setContentFilter(opt.value)}
                      >
                        <opt.icon />
                        {opt.label}
                      </FilterPill>
                    ))}
                  </FilterGroup>
                  <FilterGroup label="Media">
                    {[
                      { value: undefined, label: 'All', icon: Grid3X3 },
                      { value: 'video', label: 'Video', icon: Film },
                      { value: 'ai-video', label: 'AI Video', icon: Play },
                      { value: 'image', label: 'Image', icon: ImageIcon },
                    ].map((opt) => (
                      <FilterPill
                        key={opt.label}
                        active={mediaFilter === opt.value}
                        onClick={() => setMediaFilter(opt.value)}
                      >
                        <opt.icon />
                        {opt.label}
                      </FilterPill>
                    ))}
                  </FilterGroup>
                </FilterBar>
              )}
            </div>

            {/* Universes Tab */}
            <TabsContent value="universes">
              <UniversesTabContent search={search} />
            </TabsContent>

            {/* Creators Tab */}
            <TabsContent value="creators">
              <QueryState
                isLoading={profilesLoading}
                isError={profilesError}
                isEmpty={profiles.length === 0}
                onRetry={() => profilesRefetch()}
                errorMessage="Failed to load creators. Please try again."
                skeletonCount={8}
                skeletonAspect="aspect-[4/5]"
                emptyState={
                  <div className="text-center py-16">
                    <Users className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
                    <h3 className="text-lg font-medium mb-2">No creators found</h3>
                    <p className="text-muted-foreground">
                      {search
                        ? `No results for "${search}"`
                        : 'Be the first to create a public profile!'}
                    </p>
                  </div>
                }
              >
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                  {profiles.map((profile: any) => (
                    <CreatorCard key={profile.id} profile={profile} />
                  ))}
                </div>
              </QueryState>
            </TabsContent>

            {/* Content Tab */}
            <TabsContent value="content">
              <QueryState
                isLoading={contentLoading}
                isError={contentError}
                isEmpty={contentItems.length === 0}
                onRetry={() => contentRefetch()}
                errorMessage="Failed to load content. Please try again."
                skeletonCount={8}
                skeletonAspect="aspect-video"
                emptyState={
                  <div className="text-center py-16">
                    <Grid3X3 className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
                    <h3 className="text-lg font-medium mb-2">No content found</h3>
                    <p className="text-muted-foreground">
                      {search ? `No results for "${search}"` : 'No public content yet.'}
                    </p>
                  </div>
                }
              >
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                  {contentItems.map((item: any) => (
                    <ContentFeedCard key={item.id} item={item} />
                  ))}
                </div>
              </QueryState>
            </TabsContent>

            {/* Videos Tab */}
            <TabsContent value="videos">
              <VideosTabContent search={search} />
            </TabsContent>

            {/* 3D Models Tab */}
            <TabsContent value="3d">
              <ThreeDModelsTabContent search={search} />
            </TabsContent>
          </Tabs>
        </div>
        <DiscoverItemViewerDialog
          item={viewing}
          onOpenChange={(open) => !open && setViewing(null)}
        />
      </div>
    </DiscoverViewerContext.Provider>
  );
}

/* ─── Universes Tab ────────────────────────────────────────────── */

function UniversesTabContent({ search }: { search: string }) {
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'name'>('newest');
  const [accessFilter, setAccessFilter] = useState<string | undefined>();
  const [typeFilter, setTypeFilter] = useState<'fun' | 'monetized' | undefined>();

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['discover-universes', search, sortBy, accessFilter, typeFilter],
    queryFn: () =>
      trpcClient.universes.discover.query({
        search: search || undefined,
        sortBy,
        accessModel: accessFilter as any,
        universeType: typeFilter,
        limit: 40,
      }),
  });

  const universes = data?.items || [];

  return (
    <div>
      {/* Sort & Filter Bar — one scrollable row, never a wall of buttons */}
      <FilterBar
        className="mb-6"
        trailing={
          (sortBy !== 'newest' || accessFilter || typeFilter) && (
            <button
              type="button"
              onClick={() => {
                setSortBy('newest');
                setAccessFilter(undefined);
                setTypeFilter(undefined);
              }}
              className="text-[13px] text-muted-foreground hover:text-foreground transition-colors"
            >
              Clear
            </button>
          )
        }
      >
        <FilterGroup label="Sort">
          {(['newest', 'oldest', 'name'] as const).map((s) => (
            <FilterPill key={s} active={sortBy === s} onClick={() => setSortBy(s)}>
              {s.charAt(0).toUpperCase() + s.slice(1)}
            </FilterPill>
          ))}
        </FilterGroup>
        <FilterGroup label="Access">
          {[
            { value: undefined, label: 'All' },
            { value: 'open', label: 'Open' },
            { value: 'token_gate', label: 'Token-Gated' },
            { value: 'subscription', label: 'Subscription' },
          ].map((opt) => (
            <FilterPill
              key={opt.label}
              active={accessFilter === opt.value}
              onClick={() => setAccessFilter(opt.value)}
            >
              {opt.value === 'token_gate' && <Lock />}
              {opt.value === 'subscription' && <Crown />}
              {opt.label}
            </FilterPill>
          ))}
        </FilterGroup>
        <FilterGroup label="Type">
          {(
            [
              { value: undefined, label: 'All', icon: null },
              { value: 'fun', label: 'Fun', icon: Sparkles },
              { value: 'monetized', label: 'Monetized', icon: DollarSign },
            ] as const
          ).map((opt) => (
            <FilterPill
              key={opt.label}
              active={typeFilter === opt.value}
              onClick={() => setTypeFilter(opt.value)}
            >
              {opt.icon && <opt.icon />}
              {opt.label}
            </FilterPill>
          ))}
        </FilterGroup>
      </FilterBar>

      <QueryState
        isLoading={isLoading}
        isError={isError}
        isEmpty={universes.length === 0}
        onRetry={() => refetch()}
        errorMessage="Failed to load universes. Please try again."
        skeletonCount={8}
        skeletonAspect="aspect-[4/5]"
        skeletonGrid="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-5"
        emptyState={
          <div className="text-center py-16">
            <Globe className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
            <h3 className="text-lg font-medium mb-2">No universes found</h3>
            <p className="text-muted-foreground">
              {search ? `No results for "${search}"` : 'No universes created yet.'}
            </p>
            <Link to="/create">
              <Button className="mt-4">Create a Universe</Button>
            </Link>
          </div>
        }
      >
        <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-5">
          {universes.map((universe: any) => (
            <UniverseCard key={universe.id} universe={universe} />
          ))}
        </div>
      </QueryState>
    </div>
  );
}

/* ─── Universe Card ────────────────────────────────────────────── */

function UniverseCard({ universe }: { universe: any }) {
  const imageUrl = universe.portrait_image_url || universe.image_url;
  const accessModel = universe.accessModel || 'open';
  const universeType = (universe.universeType || 'monetized') as 'fun' | 'monetized';
  const hasToken =
    universe.tokenAddress && universe.tokenAddress !== '0x0000000000000000000000000000000000000000';
  const chip =
    'inline-flex items-center gap-1 rounded-md border border-white/15 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur-sm [&_svg]:size-3';

  return (
    <Link
      to="/universe/$id/watch"
      params={{ id: universe.id }}
      className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <div className="relative aspect-[3/4] overflow-hidden rounded-xl bg-card ring-1 ring-border/70 transition-all duration-300 group-hover:ring-primary/50 group-hover:-translate-y-0.5 group-hover:shadow-2xl group-hover:shadow-black/50">
        {imageUrl ? (
          <SmartImage
            src={imageUrl}
            alt={universe.name || 'Universe'}
            className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-primary/15 via-card to-card">
            <Globe className="h-12 w-12 text-muted-foreground/40" />
          </div>
        )}

        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-transparent" />

        {/* Chips: type + access, one consistent style */}
        <div className="absolute top-3 left-3 right-3 flex flex-wrap items-start gap-1.5">
          <span className={chip}>
            {universeType === 'fun' ? <Sparkles /> : <DollarSign className="text-primary" />}
            {universeType === 'fun' ? 'Fun' : 'Monetized'}
          </span>
          {accessModel === 'token_gate' && (
            <span className={chip}>
              <Lock /> Token-Gated
            </span>
          )}
          {accessModel === 'subscription' && (
            <span className={chip}>
              <Crown /> Subscription
            </span>
          )}
          {accessModel === 'both' && (
            <span className={chip}>
              <Lock /> Gated
            </span>
          )}
          {universe.isMultiSig && (
            <span className={chip}>
              <Users /> Multi-Sig
            </span>
          )}
        </div>

        <div className="absolute bottom-0 inset-x-0 p-4">
          <h3 className="font-display text-white font-semibold text-lg sm:text-xl leading-tight line-clamp-2">
            {universe.name || 'Untitled Universe'}
          </h3>
          {universe.description && (
            <p className="text-white/60 text-[13px] mt-1.5 line-clamp-2 leading-snug break-words">
              <UserText>{universe.description}</UserText>
            </p>
          )}
          <div className="flex items-center justify-between gap-3 mt-3 pt-3 border-t border-white/10">
            <span className="text-white/45 text-xs font-mono truncate">
              {universe.id?.slice(0, 6)}…{universe.id?.slice(-4)}
            </span>
            {hasToken && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                <span className="h-1.5 w-1.5 rounded-full bg-primary" /> Token
              </span>
            )}
          </div>
        </div>
      </div>
    </Link>
  );
}

/* ─── Videos Tab ─────────────────────────────────────────────── */

function VideosTabContent({ search }: { search: string }) {
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setDebouncedSearch(search), 350);
    return () => clearTimeout(timerRef.current);
  }, [search]);

  const shortQuery = useInfiniteQuery({
    queryKey: ['videos-short', debouncedSearch],
    queryFn: ({ pageParam }: { pageParam?: string }) =>
      trpcClient.content.feed.query({
        mediaType: 'ai-video',
        format: 'short',
        search: debouncedSearch || undefined,
        limit: 20,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: any) => last.nextCursor ?? undefined,
  });

  const longQuery = useInfiniteQuery({
    queryKey: ['videos-long', debouncedSearch],
    queryFn: ({ pageParam }: { pageParam?: string }) =>
      trpcClient.content.feed.query({
        format: 'long',
        search: debouncedSearch || undefined,
        limit: 12,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: any) => last.nextCursor ?? undefined,
  });

  const allVideosQuery = useInfiniteQuery({
    queryKey: ['videos-all', debouncedSearch],
    queryFn: ({ pageParam }: { pageParam?: string }) =>
      trpcClient.content.feed.query({
        mediaType: 'video',
        search: debouncedSearch || undefined,
        limit: 12,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: any) => last.nextCursor ?? undefined,
    enabled: !debouncedSearch,
  });

  const shortItems = shortQuery.data?.pages.flatMap((p: any) => p.items) ?? [];
  const longItems = longQuery.data?.pages.flatMap((p: any) => p.items) ?? [];
  const allVideoItems = allVideosQuery.data?.pages.flatMap((p: any) => p.items) ?? [];

  const displayShort =
    shortItems.length > 0 ? shortItems : allVideoItems.filter((i: any) => !i.format);
  const displayLong = longItems;

  return (
    <div className="space-y-14">
      {/* Shorts section */}
      <section>
        <div className="flex items-center gap-2 mb-5">
          <div className="h-1 w-6 rounded-full bg-pink-500" />
          <h2 className="text-xl font-bold">Shorts</h2>
          <span className="text-xs text-muted-foreground ml-1">Clips &middot; Reels</span>
          {displayShort.length > 0 && (
            <span className="ml-auto text-sm text-muted-foreground">
              {displayShort.length} video{displayShort.length !== 1 ? 's' : ''}
            </span>
          )}
        </div>

        {shortQuery.isLoading ? (
          <ShortsLoadingSkeleton />
        ) : displayShort.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Play className="h-10 w-10 text-muted-foreground mb-3" />
            <p className="text-muted-foreground text-sm">
              {debouncedSearch ? `No shorts for "${debouncedSearch}"` : 'No shorts yet'}
            </p>
          </div>
        ) : (
          <>
            {/* Mobile: snap-scroll swipe gallery */}
            <div className="md:hidden">
              <MobileShortsGallery items={displayShort} />
            </div>
            {/* Desktop: YouTube Shorts-style player */}
            <div className="hidden md:block">
              <DesktopShortsPlayer items={displayShort} />
            </div>
            {shortQuery.hasNextPage && (
              <div className="flex justify-center mt-4">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => shortQuery.fetchNextPage()}
                  disabled={shortQuery.isFetchingNextPage}
                  className="gap-2"
                >
                  {shortQuery.isFetchingNextPage && <Loader2 className="h-3 w-3 animate-spin" />}
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Divider */}
      <div className="relative">
        <div className="absolute inset-0 flex items-center">
          <div className="w-full border-t border-border/50" />
        </div>
        <div className="relative flex justify-center">
          <span className="bg-background px-4 text-xs text-muted-foreground uppercase tracking-widest">
            Episodes &amp; Features
          </span>
        </div>
      </div>

      {/* Long-form section */}
      <section>
        <div className="flex items-center gap-2 mb-5">
          <div className="h-1 w-6 rounded-full bg-blue-500" />
          <h2 className="text-xl font-bold">Episodes &amp; Features</h2>
          <span className="text-xs text-muted-foreground ml-1">Series &middot; Cinema</span>
          {displayLong.length > 0 && (
            <span className="ml-auto text-sm text-muted-foreground">
              {displayLong.length} video{displayLong.length !== 1 ? 's' : ''}
            </span>
          )}
        </div>

        {longQuery.isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-5">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="rounded-xl bg-muted animate-pulse aspect-video" />
            ))}
          </div>
        ) : displayLong.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Clapperboard className="h-10 w-10 text-muted-foreground mb-3" />
            <p className="text-muted-foreground text-sm">
              {debouncedSearch ? `No results for "${debouncedSearch}"` : 'No episodes yet'}
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
              {displayLong.map((item: any) => (
                <LongCard key={item.id} item={item} />
              ))}
            </div>
            {longQuery.hasNextPage && (
              <div className="flex justify-center mt-6">
                <Button
                  variant="outline"
                  onClick={() => longQuery.fetchNextPage()}
                  disabled={longQuery.isFetchingNextPage}
                  className="gap-2"
                >
                  {longQuery.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" />}
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/* ─── Mobile Shorts Gallery (snap-scroll swipe) ─────────────── */

function MobileShortsGallery({ items }: { items: any[] }) {
  const [activeIndex, setActiveIndex] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const cards = Array.from(container.children) as HTMLElement[];

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const idx = cards.indexOf(entry.target as HTMLElement);
            if (idx !== -1) setActiveIndex(idx);
          }
        });
      },
      { root: container, threshold: 0.6 }
    );
    cards.forEach((c) => observer.observe(c));
    return () => observer.disconnect();
  }, [items]);

  return (
    <div className="relative">
      <div
        ref={scrollRef}
        className="flex overflow-x-auto scrollbar-none gap-3 pb-3"
        style={{ scrollSnapType: 'x mandatory', WebkitOverflowScrolling: 'touch' }}
      >
        {items.map((item, i) => (
          <MobileShortCard key={item.id} item={item} isActive={i === activeIndex} />
        ))}
      </div>
      {items.length > 1 && (
        <div className="flex justify-center gap-1.5 mt-2">
          {items.map((_, i) => (
            <div
              key={i}
              className={`h-1.5 rounded-full transition-all duration-200 ${
                i === activeIndex ? 'w-4 bg-primary' : 'w-1.5 bg-muted-foreground/30'
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function MobileShortCard({ item, isActive }: { item: any; isActive: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const posterUrl = useResolvedIpfsUrl(item.thumbnailUrl);

  useEffect(() => {
    if (!videoRef.current) return;
    if (isActive) {
      videoRef.current.play().catch(() => {});
    } else {
      videoRef.current.pause();
      videoRef.current.currentTime = 0;
    }
  }, [isActive]);

  const isVideo = item.mediaType === 'video' || item.mediaType === 'ai-video';

  const openItem = useOpenItem();

  return (
    <OpenableCard
      onOpen={() => openItem(item)}
      className="relative flex-shrink-0 rounded-2xl overflow-hidden bg-muted border border-border/40"
      style={{
        width: 'calc(85vw)',
        maxWidth: 320,
        scrollSnapAlign: 'center',
      }}
    >
      <div className="relative" style={{ aspectRatio: '9/16' }}>
        {isVideo && item.mediaUrl ? (
          <video
            ref={videoRef}
            src={resolveIpfsUrlPreferred(item.mediaUrl)}
            className="w-full h-full object-cover"
            muted={muted}
            loop
            playsInline
            preload="metadata"
            poster={posterUrl}
          />
        ) : item.thumbnailUrl ? (
          <SmartImage
            src={item.thumbnailUrl}
            alt={item.title}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <Play className="h-10 w-10 text-muted-foreground" />
          </div>
        )}

        {!isActive && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/30">
            <div className="h-12 w-12 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center">
              <Play className="h-6 w-6 text-white fill-white" />
            </div>
          </div>
        )}

        <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent p-3 pt-10">
          {item.universeId && (
            <p className="text-white/50 text-[10px] mb-0.5 truncate">
              <Globe className="h-2.5 w-2.5 inline mr-0.5" />
              {item.universeName || item.universeId.slice(0, 10) + '...'}
            </p>
          )}
          <p className="text-white text-sm font-semibold line-clamp-2 leading-tight">
            {item.title}
          </p>
          {(item.views ?? 0) > 0 && (
            <p className="text-white/60 text-xs mt-0.5">{formatViews(item.views)}</p>
          )}
        </div>

        <div className="absolute top-2 left-2">
          <ContentLaneBadge classification={item.classification} size="sm" />
        </div>
        {(item.mediaType === 'ai-video' || item.mediaType === 'ai-image') && (
          <div className="absolute top-2 right-2">
            <span className="text-[10px] bg-orange-600/80 text-white px-1.5 py-0.5 rounded backdrop-blur-sm">
              AI
            </span>
          </div>
        )}

        <div className="absolute bottom-14 right-14">
          <RemixAssetButton
            assetId={item.id}
            mediaType={item.mediaType}
            fallbackPrompt={item.description}
            className="rounded-full"
          />
        </div>

        {isActive && (
          <button
            className="absolute bottom-14 right-3 p-2 rounded-full bg-black/50 text-white"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMuted((m) => !m);
            }}
            aria-label={muted ? 'Unmute' : 'Mute'}
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
        )}
      </div>
    </OpenableCard>
  );
}

/* ─── Desktop Shorts Player (YouTube Shorts-style) ──────────── */

function DesktopShortsPlayer({ items }: { items: any[] }) {
  const [index, setIndex] = useState(0);
  const [muted, setMuted] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  const openItem = useOpenItem();
  const item = items[index];
  const posterUrl = useResolvedIpfsUrl(item?.thumbnailUrl);
  const isVideo = item && (item.mediaType === 'video' || item.mediaType === 'ai-video');

  const go = useCallback(
    (dir: 1 | -1) => {
      setIndex((i) => Math.max(0, Math.min(items.length - 1, i + dir)));
    },
    [items.length]
  );

  useEffect(() => {
    if (!videoRef.current) return;
    videoRef.current.load();
    videoRef.current.play().catch(() => {});
  }, [index]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') go(1);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  if (!item) return null;

  return (
    <div className="flex items-center justify-center gap-6">
      <button
        onClick={() => go(-1)}
        disabled={index === 0}
        className="h-12 w-12 rounded-full border bg-background/80 backdrop-blur shadow-md flex items-center justify-center hover:bg-muted disabled:opacity-30 transition-all shrink-0"
        aria-label="Previous video"
      >
        <ChevronLeft className="h-6 w-6" />
      </button>

      <OpenableCard
        onOpen={() => openItem(item)}
        className="relative rounded-2xl overflow-hidden bg-black shadow-2xl border border-border/30"
        style={{ width: 360, aspectRatio: '9/16' }}
      >
        {isVideo && item.mediaUrl ? (
          <video
            ref={videoRef}
            src={resolveIpfsUrlPreferred(item.mediaUrl)}
            className="w-full h-full object-cover"
            muted={muted}
            loop
            playsInline
            autoPlay
            poster={posterUrl}
          />
        ) : item.thumbnailUrl ? (
          <SmartImage
            src={item.thumbnailUrl}
            alt={item.title}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-muted">
            <Play className="h-16 w-16 text-muted-foreground" />
          </div>
        )}

        <div className="absolute top-3 left-3 flex gap-1.5">
          <ContentLaneBadge classification={item.classification} size="sm" />
          {(item.mediaType === 'ai-video' || item.mediaType === 'ai-image') && (
            <span className="text-[10px] bg-orange-600/80 text-white px-1.5 py-0.5 rounded backdrop-blur-sm">
              AI
            </span>
          )}
        </div>

        <div className="absolute top-3 right-3">
          <span className="text-xs bg-black/50 text-white px-2 py-1 rounded-full backdrop-blur-sm">
            {index + 1} / {items.length}
          </span>
        </div>

        <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-4 py-5 pt-16">
          {item.universeId && (
            <p className="text-white/50 text-xs mb-1 truncate">
              <Globe className="h-3 w-3 inline mr-1" />
              {item.universeName || item.universeId.slice(0, 10) + '...'}
            </p>
          )}
          <h3 className="text-white font-semibold text-base line-clamp-2 leading-snug">
            {item.title}
          </h3>
          {item.description && (
            <p className="text-white/60 text-xs mt-1 line-clamp-2">{item.description}</p>
          )}
          <div className="flex items-center justify-between mt-2">
            <div className="flex gap-1 flex-wrap">
              {Array.isArray(item.tags) &&
                item.tags.slice(0, 2).map((tag: string) => (
                  <span
                    key={tag}
                    className="text-[10px] bg-white/10 text-white/80 px-2 py-0.5 rounded-full backdrop-blur-sm"
                  >
                    {tag}
                  </span>
                ))}
            </div>
            {(item.views ?? 0) > 0 && (
              <span className="text-white/50 text-xs">{formatViews(item.views)}</span>
            )}
          </div>
        </div>

        <button
          className="absolute bottom-20 right-3 p-2.5 rounded-full bg-black/50 text-white hover:bg-black/70 transition-colors backdrop-blur-sm"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMuted((m) => !m);
          }}
          aria-label={muted ? 'Unmute' : 'Mute'}
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
      </OpenableCard>

      <button
        onClick={() => go(1)}
        disabled={index === items.length - 1}
        className="h-12 w-12 rounded-full border bg-background/80 backdrop-blur shadow-md flex items-center justify-center hover:bg-muted disabled:opacity-30 transition-all shrink-0"
        aria-label="Next video"
      >
        <ChevronRight className="h-6 w-6" />
      </button>
    </div>
  );
}

/* ─── Long-form card (16:9) — clickable with universe context ── */

function LongCard({ item }: { item: any }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);
  const posterUrl = useResolvedIpfsUrl(item.thumbnailUrl);
  const openItem = useOpenItem();

  const isVideo = item.mediaType === 'video' || item.mediaType === 'ai-video';

  return (
    <OpenableCard
      onOpen={() => openItem(item)}
      className="rounded-xl overflow-hidden bg-muted border border-border/50 hover:border-primary/40 transition-all duration-200 hover:shadow-xl hover:-translate-y-1 cursor-pointer group block"
      onMouseEnter={() => {
        setPlaying(true);
        videoRef.current?.play().catch(() => {});
      }}
      onMouseLeave={() => {
        setPlaying(false);
        if (videoRef.current) {
          videoRef.current.pause();
          videoRef.current.currentTime = 0;
        }
      }}
    >
      <div className="relative aspect-video">
        {isVideo && item.mediaUrl ? (
          <video
            ref={videoRef}
            src={resolveIpfsUrlPreferred(item.mediaUrl)}
            className="w-full h-full object-cover"
            muted={muted}
            loop
            playsInline
            preload="metadata"
            poster={posterUrl}
          />
        ) : item.thumbnailUrl ? (
          <SmartImage
            src={item.thumbnailUrl}
            alt={item.title}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-muted-foreground">
            <Clapperboard className="h-10 w-10" />
          </div>
        )}

        <div
          className={`absolute inset-0 flex items-center justify-center bg-black/30 transition-opacity ${
            playing ? 'opacity-0' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          <div className="h-12 w-12 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center">
            <Play className="h-6 w-6 text-white fill-white" />
          </div>
        </div>

        {playing && (
          <button
            className="absolute bottom-2 right-2 p-1.5 rounded-full bg-black/50 text-white hover:bg-black/70 transition-colors"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMuted((m) => !m);
            }}
          >
            {muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
          </button>
        )}

        <div className="absolute top-2 left-2 flex gap-1.5">
          <ContentLaneBadge classification={item.classification} size="sm" />
        </div>
        {(item.mediaType === 'ai-video' || item.mediaType === 'ai-image') && (
          <div className="absolute top-2 right-2">
            <span className="text-xs bg-orange-600/80 text-white px-2 py-0.5 rounded backdrop-blur-sm">
              AI
            </span>
          </div>
        )}
      </div>

      <div className="p-3">
        {item.universeId && (
          <p className="text-[10px] text-muted-foreground mb-1 truncate">
            <Globe className="h-2.5 w-2.5 inline mr-0.5" />
            {item.universeName || item.universeId.slice(0, 10) + '...'}
          </p>
        )}
        <h3 className="font-semibold text-sm line-clamp-1">{item.title}</h3>
        {item.description && (
          <p className="text-xs text-muted-foreground line-clamp-2 mt-1">{item.description}</p>
        )}
        <div className="flex items-center justify-between mt-2">
          <div className="flex flex-wrap gap-1">
            {Array.isArray(item.tags) &&
              item.tags.slice(0, 2).map((tag: string) => (
                <Badge key={tag} variant="outline" className="text-[10px] px-1.5 py-0">
                  {tag}
                </Badge>
              ))}
          </div>
          {(item.views ?? 0) > 0 && (
            <span className="text-[10px] text-muted-foreground">{formatViews(item.views)}</span>
          )}
        </div>
      </div>
    </OpenableCard>
  );
}

/* ─── Shorts loading skeleton ────────────────────────────────── */

function ShortsLoadingSkeleton() {
  return (
    <div className="flex gap-3 overflow-hidden md:justify-center">
      {Array.from({ length: 3 }).map((_, i) => (
        <div
          key={i}
          className="flex-shrink-0 rounded-2xl bg-muted animate-pulse"
          style={{ width: 200, aspectRatio: '9/16' }}
        />
      ))}
    </div>
  );
}

/* ─── Creator card — links to profile ──────────────────────── */

function CreatorCard({ profile }: { profile: any }) {
  const accentColor = profile.layout?.accentColor || '#8b5cf6';

  return (
    <Link to="/profile/$username" params={{ username: profile.username }}>
      <Card className="overflow-hidden hover:shadow-lg transition-all duration-300 group cursor-pointer">
        <CardContent className="p-0">
          <div
            className="h-20 relative"
            style={{ background: `linear-gradient(135deg, ${accentColor}60, ${accentColor}20)` }}
          >
            <div className="absolute -bottom-6 left-4">
              <div className="w-12 h-12 rounded-full border-2 border-background bg-muted flex items-center justify-center text-lg font-bold overflow-hidden">
                {profile.avatarUrl ? (
                  <img
                    src={profile.avatarUrl}
                    alt={profile.displayName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  profile.displayName.charAt(0).toUpperCase()
                )}
              </div>
            </div>
          </div>

          <div className="p-4 pt-8">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold truncate group-hover:text-primary transition-colors">
                {profile.displayName}
              </h3>
            </div>
            <p className="text-sm text-muted-foreground">@{profile.username}</p>

            {profile.bio && (
              <p className="text-sm text-muted-foreground mt-2 line-clamp-2 break-words">
                <UserText>{profile.bio}</UserText>
              </p>
            )}

            <div className="flex flex-wrap gap-1 mt-3">
              {Array.isArray(profile.tags) &&
                profile.tags.slice(0, 4).map((tag: string) => (
                  <Badge key={tag} variant="outline" className="text-xs">
                    {tag}
                  </Badge>
                ))}
            </div>

            <div className="flex items-center justify-between mt-3 pt-3 border-t">
              <span className="text-xs text-muted-foreground">
                {profile.contentCount || 0} works
              </span>
              <Badge
                variant="secondary"
                className="text-xs"
                style={{ backgroundColor: `${accentColor}20`, color: accentColor }}
              >
                {profile.layout?.theme || 'default'}
              </Badge>
            </div>
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

/* ─── Content feed card — clickable with universe context ───── */

function ContentFeedCard({ item }: { item: any }) {
  const openItem = useOpenItem();
  const isVideo = item.mediaType === 'video' || item.mediaType === 'ai-video';
  // 3D: `mediaUrl` is a .glb/.fbx binary, never a decodable image — only ever
  // render `thumbnailUrl` (or a client-side screenshot) in the card itself.
  const is3D = item.mediaType === '3d';

  const cubeFallback = (
    <div className="w-full h-full flex items-center justify-center relative">
      <div className="absolute inset-0 bg-gradient-to-br from-violet-500/15 to-rose-500/15" />
      <Box className="relative h-10 w-10 text-violet-200/70" />
    </div>
  );

  const media = is3D ? (
    item.thumbnailUrl ? (
      <SmartImage src={item.thumbnailUrl} alt={item.title} className="w-full h-full object-cover" />
    ) : item.mediaUrl ? (
      <Model3DThumbnail
        src={item.mediaUrl}
        alt={item.title}
        className="w-full h-full object-cover"
        fallback={cubeFallback}
      />
    ) : (
      cubeFallback
    )
  ) : item.thumbnailUrl ? (
    <SmartImage src={item.thumbnailUrl} alt={item.title} className="w-full h-full object-cover" />
  ) : isVideo ? (
    <video
      src={resolveIpfsUrlPreferred(item.mediaUrl)}
      className="w-full h-full object-cover"
      muted
      preload="metadata"
    />
  ) : (
    <SmartImage src={item.mediaUrl} alt={item.title} className="w-full h-full object-cover" />
  );

  const inner = (
    <Card className="overflow-hidden group cursor-pointer hover:shadow-lg transition-all duration-300">
      <CardContent className="p-0">
        <div className="relative aspect-video bg-muted">
          {media}
          {isVideo && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity">
              <Play className="h-10 w-10 text-white" />
            </div>
          )}
          {is3D && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/10 opacity-0 group-hover:opacity-100 transition-opacity">
              <Rotate3d className="h-9 w-9 text-white" />
            </div>
          )}
          <div className="absolute top-2 right-2">
            <ContentLaneBadge
              classification={
                item.classification === 'fan' || item.classification === 'licensed'
                  ? item.classification
                  : 'original'
              }
              reviewStatus={item.reviewStatus}
              size="sm"
            />
          </div>
          <div className="absolute bottom-2 left-2">
            <Badge variant="outline" className="text-xs bg-black/40 text-white border-0">
              {item.mediaType === 'ai-video'
                ? 'AI Video'
                : item.mediaType === 'ai-image'
                  ? 'AI Image'
                  : is3D
                    ? '3D'
                    : item.mediaType}
            </Badge>
          </div>
        </div>

        <div className="p-3">
          {item.universeId && (
            <p className="text-[10px] text-muted-foreground mb-1 truncate">
              <Globe className="h-2.5 w-2.5 inline mr-0.5" />
              {item.universeName || item.universeId.slice(0, 10) + '...'}
            </p>
          )}
          <h3 className="font-medium truncate">{item.title}</h3>
          {item.description && (
            <p className="text-sm text-muted-foreground line-clamp-2 mt-1">{item.description}</p>
          )}
          <div className="flex items-center justify-between mt-2">
            <div className="flex gap-1">
              {Array.isArray(item.tags) &&
                item.tags.slice(0, 2).map((tag: string) => (
                  <Badge key={tag} variant="outline" className="text-xs">
                    {tag}
                  </Badge>
                ))}
            </div>
            <div className="flex items-center gap-2">
              {(item.views ?? 0) > 0 && (
                <span className="text-xs text-muted-foreground">{formatViews(item.views)}</span>
              )}
              <RemixAssetButton
                assetId={item.id}
                mediaType={item.mediaType}
                fallbackPrompt={item.description}
              />
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );

  return <OpenableCard onOpen={() => openItem(item)}>{inner}</OpenableCard>;
}

/* ─── Trending hero card ───────────────────────────────────────── */

/** Image-decodable URL. Video and model binaries are not poster stills. */
function stillUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  if (/\.(mp4|webm|mov|m4v|glb|gltf|fbx)(\?|$)/i.test(url)) return undefined;
  return url;
}

function TrendingCard({ item, rank }: { item: any; rank: number }) {
  const openItem = useOpenItem();
  // 3D `mediaUrl` is a .glb/.fbx binary — never an <img> source. Route 3D
  // trending cards straight to the wiki's 3D-models tab (the only surface
  // that can actually render the model) instead of the generic gallery.
  const is3D = item.mediaType === '3d';
  const isVideo = item.mediaType === 'ai-video' || item.mediaType === 'video';

  const inner = (
    <>
      {is3D ? (
        stillUrl(item.thumbnailUrl) ? (
          <SmartImage
            src={stillUrl(item.thumbnailUrl)}
            alt={item.title || 'Trending'}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
        ) : item.mediaUrl ? (
          <Model3DThumbnail
            src={item.mediaUrl}
            alt={item.title || 'Trending'}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            fallback={
              <div className="w-full h-full flex items-center justify-center relative">
                <div className="absolute inset-0 bg-gradient-to-br from-violet-500/15 to-rose-500/15" />
                <Box className="relative h-8 w-8 text-violet-200/70" />
              </div>
            }
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center relative">
            <div className="absolute inset-0 bg-gradient-to-br from-violet-500/15 to-rose-500/15" />
            <Box className="relative h-8 w-8 text-violet-200/70" />
          </div>
        )
      ) : stillUrl(item.thumbnailUrl) || stillUrl(item.mediaUrl) ? (
        <SmartImage
          src={stillUrl(item.thumbnailUrl) || stillUrl(item.mediaUrl)}
          alt={item.title || 'Trending'}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
        />
      ) : isVideo && item.mediaUrl ? (
        // No poster image: show the clip's first frame instead of an icon.
        <HomeEpisodeVideo videoUrl={item.mediaUrl} thumbnailUrl={null} />
      ) : (
        <div className="w-full h-full flex items-center justify-center">
          <TrendingUp className="h-8 w-8 text-muted-foreground" />
        </div>
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
      <div className="absolute top-2 right-2 z-10 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity">
        <RemixAssetButton
          assetId={item.contentId || item.id}
          mediaType={item.mediaType}
          fallbackPrompt={item.description}
        />
      </div>
      <div className="absolute bottom-0 inset-x-0 p-2.5">
        {item.pinned ? (
          <div className="flex items-center gap-1 mb-1">
            <Star className="h-3 w-3 fill-violet-300 text-violet-300" />
            <span className="text-[10px] font-bold uppercase tracking-wide text-violet-300">
              Featured
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-1 mb-1">
            <span className="text-[10px] font-bold text-orange-400">#{rank + 1}</span>
            <Flame className="h-3 w-3 text-orange-400" />
          </div>
        )}
        <p className="text-white text-xs font-medium line-clamp-2 leading-tight">
          {item.title || 'Untitled'}
        </p>
        {(item.totalViews ?? item.views ?? 0) > 0 && (
          <p className="text-white/50 text-[10px] mt-0.5">
            {formatViews(item.totalViews ?? item.views)}
          </p>
        )}
      </div>
    </>
  );

  const className =
    'group relative rounded-xl overflow-hidden bg-muted aspect-[3/4] hover:ring-2 hover:ring-primary/50 transition-all';

  return (
    <OpenableCard onOpen={() => openItem(item)} className={className}>
      {inner}
    </OpenableCard>
  );
}

/* ─── 3D Models Tab ───────────────────────────────────────────── */

function ThreeDModelsTabContent({ search }: { search: string }) {
  const openItem = useOpenItem();

  const query = useInfiniteQuery({
    queryKey: ['discover-3d'],
    queryFn: ({ pageParam }: { pageParam?: string }) =>
      trpcClient.gallery.browse.query({
        mediaType: '3d',
        sortBy: 'newest',
        limit: 24,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: any) => last.nextCursor ?? undefined,
  });

  const allItems = query.data?.pages.flatMap((p: any) => p.items) ?? [];
  // Hide legacy untextured intermediates — mirrors wiki/index.tsx's ThreeDModelsTab.
  const textured = allItems.filter(
    (item: any) => !(Array.isArray(item.tags) && item.tags.includes('untextured'))
  );
  const s = search.trim().toLowerCase();
  const items = s
    ? textured.filter(
        (item: any) =>
          item.title?.toLowerCase().includes(s) || item.description?.toLowerCase().includes(s)
      )
    : textured;

  return (
    <>
      <QueryState
        isLoading={query.isLoading}
        isError={query.isError}
        isEmpty={items.length === 0}
        onRetry={() => query.refetch()}
        errorMessage="Failed to load 3D models. Please try again."
        skeletonCount={8}
        skeletonAspect="aspect-square"
        skeletonGrid="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4"
        emptyState={
          <div className="text-center py-16">
            <Rotate3d className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
            <h3 className="text-lg font-medium mb-2">No 3D models yet</h3>
            <p className="text-muted-foreground">
              {search ? `No results for "${search}"` : 'Generate one from a universe editor.'}
            </p>
          </div>
        }
      >
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {items.map((item: any) => (
            <ThreeDModelCard key={item.id} item={item} onSelect={() => openItem(item)} />
          ))}
        </div>
        {query.hasNextPage && (
          <div className="flex justify-center mt-6">
            <Button
              variant="outline"
              onClick={() => query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
              className="gap-2"
            >
              {query.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" />}
              Load more
            </Button>
          </div>
        )}
      </QueryState>
    </>
  );
}

function ThreeDModelCard({ item, onSelect }: { item: any; onSelect: () => void }) {
  return (
    <button type="button" onClick={onSelect} className="text-left w-full">
      <Card className="overflow-hidden group cursor-pointer hover:shadow-lg hover:ring-2 hover:ring-primary/40 transition-all">
        <CardContent className="p-0">
          <div className="relative aspect-square bg-muted">
            <div className="absolute inset-0 flex items-center justify-center">
              <Rotate3d className="h-8 w-8 text-muted-foreground/25" />
            </div>
            {/* `mediaUrl` is the raw .glb binary — never an <img> src. Prefer a
                real `thumbnailUrl`; otherwise screenshot the model client-side. */}
            {item.thumbnailUrl ? (
              <SmartImage
                src={item.thumbnailUrl}
                alt={item.title}
                className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
              />
            ) : item.mediaUrl ? (
              <Model3DThumbnail
                src={item.mediaUrl}
                alt={item.title}
                className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                fallback={<></>}
              />
            ) : null}
            <Badge className="absolute top-2 left-2 bg-black/60 text-white border-0 text-[10px] gap-1">
              <Rotate3d className="h-2.5 w-2.5" /> 3D
            </Badge>
            <div className="absolute inset-0 flex items-center justify-center bg-black/10 opacity-0 group-hover:opacity-100 transition-opacity">
              <Eye className="h-8 w-8 text-white" />
            </div>
          </div>
          <div className="p-3">
            {item.universeId && (
              <p className="text-[10px] text-muted-foreground mb-1 truncate">
                <Globe className="h-2.5 w-2.5 inline mr-0.5" />
                {item.universeName || `${item.universeId.slice(0, 6)}…${item.universeId.slice(-4)}`}
              </p>
            )}
            <h3 className="font-medium truncate">{item.title || 'Untitled'}</h3>
            {item.description && (
              <p className="text-sm text-muted-foreground line-clamp-2 mt-1 break-words">
                <UserText>{item.description}</UserText>
              </p>
            )}
          </div>
        </CardContent>
      </Card>
    </button>
  );
}

/* ─── In-place item viewer ────────────────────────────────────── */

const DiscoverViewerContext = createContext<(item: any) => void>(() => {});
const useOpenItem = () => useContext(DiscoverViewerContext);

/** A clickable card that opens the item in the viewer (div, so cards may hold buttons). */
function OpenableCard({
  onOpen,
  className,
  style,
  onMouseEnter,
  onMouseLeave,
  children,
}: {
  onOpen: () => void;
  className?: string;
  style?: React.CSSProperties;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`cursor-pointer text-left ${className ?? ''}`}
      style={style}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {children}
    </div>
  );
}

/**
 * Shows the clicked Discover item itself — video player, image, audio or 3D
 * viewer — without leaving the page. Rig/animate stays in the wiki's testbench.
 */
function DiscoverItemViewerDialog({
  item,
  onOpenChange,
}: {
  item: any | null;
  onOpenChange: (open: boolean) => void;
}) {
  const posterUrl = useResolvedIpfsUrl(item?.thumbnailUrl);
  const type: string = item?.mediaType ?? '';
  const isVideo = type === 'video' || type === 'ai-video';
  const isAudio = type === 'audio' || type === 'ai-audio';
  const is3D = type === '3d';

  // Link back to the wiki page of the entity this asset was generated for.
  const { data: wikiEntity } = useQuery({
    queryKey: ['discover-wiki-entity', item?.id],
    queryFn: () => trpcClient.gallery.wikiEntity.query({ contentId: item.id }),
    enabled: !!item?.id && !item?.entityId,
    staleTime: Infinity,
  });
  const entityId: string | null = item?.entityId ?? wikiEntity?.entityId ?? null;

  let body: React.ReactNode;
  if (!item) {
    body = null;
  } else if (is3D) {
    body = item.mediaUrl ? (
      <div className="h-[60vh] w-full">
        <ModelViewer
          src={item.mediaUrl}
          poster={posterUrl}
          alt={item.title || '3D Model'}
          className="h-full"
          testbench
        />
      </div>
    ) : (
      <div className="py-16 text-center text-muted-foreground">Model unavailable.</div>
    );
  } else if (isVideo && item.mediaUrl) {
    body = (
      <video
        key={item.mediaUrl}
        src={resolveIpfsUrlPreferred(item.mediaUrl)}
        poster={posterUrl}
        className="w-full max-h-[70vh] rounded-lg bg-black"
        controls
        autoPlay
        playsInline
      />
    );
  } else if (isAudio && item.mediaUrl) {
    body = (
      <audio
        key={item.mediaUrl}
        src={resolveIpfsUrlPreferred(item.mediaUrl)}
        className="w-full"
        controls
        autoPlay
      />
    );
  } else if (item.mediaUrl || item.thumbnailUrl) {
    body = (
      <SmartImage
        src={item.mediaUrl || item.thumbnailUrl}
        alt={item.title || 'Content'}
        className="w-full max-h-[70vh] object-contain rounded-lg"
      />
    );
  } else {
    body = <div className="py-16 text-center text-muted-foreground">Content unavailable.</div>;
  }

  return (
    <Dialog open={!!item} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{item?.title || 'Untitled'}</DialogTitle>
          {item?.description && (
            <DialogDescription className="line-clamp-3">{item.description}</DialogDescription>
          )}
        </DialogHeader>
        <div className="space-y-3">
          {body}
          {(item?.universeId || entityId) && (
            <div className="flex flex-wrap items-center gap-4">
              {entityId && (
                <Link
                  to="/wiki/entity/$id"
                  params={{ id: entityId }}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  <BookOpen className="h-3 w-3" />
                  Open in wiki
                </Link>
              )}
              {item?.universeId && (
                <Link
                  to="/universe/$id/watch"
                  params={{ id: item.universeId }}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Globe className="h-3 w-3" />
                  {item.universeName ? `Open ${item.universeName}` : 'Open universe'}
                </Link>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
