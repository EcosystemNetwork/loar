/**
 * World Encyclopedia — the wiki hub.
 *
 * Tabbed interface covering all entity kinds (creator + structural) plus a
 * suite of synthesised views: episodes, audio, relationship graph, event
 * timeline, places map, A-Z index, activity feed, stats, creators,
 * bookmarks, gallery, 3D models and the legacy character collection.
 *
 * Universe scoping is preserved via the ?universe= search param.
 */
import { createFileRoute, Link, useSearch, useNavigate } from '@tanstack/react-router';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useVideoLoad } from '@/hooks/useVideoLoad';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { z } from 'zod';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Search, Users, Box, UserCircle, Rotate3d, Music, Maximize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { UserText } from '@/components/user-text';
import { InteractiveModelTile } from '@/components/wiki/InteractiveModelTile';
import { WorldHub, WorldUniversePicker } from '@/components/world/WorldHub';
import { resolveIpfsUrlPreferred } from '@/utils/ipfs-url';
import { SmartImage } from '@/components/SmartImage';
import { useResolvedIpfsUrl } from '@/hooks/useResolvedIpfsUrl';

// New wiki components
import { EntityCard } from '@/components/wiki/EntityCard';
import { WikiGridSkeleton } from '@/components/wiki/WikiGridSkeleton';
import { GalleryGrid } from '@/components/gallery/GalleryGrid';
import { MediaLightbox } from '@/components/gallery/MediaLightbox';
import { Model3DDialog } from '@/components/gallery/Model3DDialog';
import { GalleryFilters } from '@/components/gallery/GalleryFilters';
import { useGalleryTrending } from '@/hooks/useGallery';
import { TrendingUp } from 'lucide-react';
import { SortMenu } from '@/components/wiki/SortMenu';
import { sortEntities } from '@/components/wiki/sort';
import { WikiHero, type ScopedUniverse } from '@/components/wiki/WikiHero';
import type { SwitcherUniverse } from '@/components/wiki/UniverseSwitcher';
import { WikiNav } from '@/components/wiki/WikiNav';
import { UniverseUnavailable } from '@/components/UniverseUnavailable';
import { buildWikiSearch, findWikiTab, resolveWikiTab } from '@/components/wiki/nav';
import { EpisodesTab } from '@/components/wiki/EpisodesTab';
import { AudioTab } from '@/components/wiki/AudioTab';
import { RelationshipGraphTab } from '@/components/wiki/RelationshipGraphTab';
import { EventTimelineTab } from '@/components/wiki/EventTimelineTab';
import { PlacesMapTab } from '@/components/wiki/PlacesMapTab';
import { AZIndexTab } from '@/components/wiki/AZIndexTab';
import { ActivityTab } from '@/components/wiki/ActivityTab';
import { StatsTab } from '@/components/wiki/StatsTab';
import { CreatorsTab } from '@/components/wiki/CreatorsTab';
import { BookmarksTab } from '@/components/wiki/BookmarksTab';
import { AskTab } from '@/components/wiki/AskTab';
import { WikiFrontPage } from '@/components/wiki/WikiFrontPage';
import { AgencyFront } from '@/components/wiki/AgencyFront';
import { TalentRoster } from '@/components/wiki/TalentRoster';
import { useRoster } from '@/components/wiki/useRoster';
import {
  STRUCTURAL_KIND_DESCRIPTIONS,
  type EntityKind,
  type WikiEntity,
  type WikiTab,
  type WikiSort,
} from '@/components/wiki/types';
import { pageHead } from '@/lib/page-head';

// Wiki entity/gallery lists rarely change mid-session. Caching for 5 minutes
// makes tab switches back to a previously-viewed tab instant (no refetch),
// matching the feel of YouTube's cached home/subscriptions rows.
const WIKI_LIST_STALE_TIME = 5 * 60 * 1000;

interface Character {
  id: string;
  character_name: string;
  collection: string;
  token_id: string;
  traits: Record<string, string>;
  rarity_rank: number;
  rarity_percentage?: number;
  image_url: string;
  description: string;
  created_at: string;
}

function EntityTab({ kind, universeAddress }: { kind: EntityKind; universeAddress?: string }) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<WikiSort>('newest');
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  // Single pagination model for both views so a 5-entity and a 500-entity
  // universe render at the same speed and with the same load-more behavior.
  const query = useInfiniteQuery({
    queryKey: universeAddress
      ? ['entities', 'list', universeAddress, kind]
      : ['entities', 'listByKind', kind],
    queryFn: ({ pageParam }) =>
      universeAddress
        ? trpcClient.entities.list.query({
            universeAddress,
            kind,
            limit: 40,
            cursor: pageParam ?? undefined,
          })
        : trpcClient.entities.listByKind.query({
            kind,
            limit: 40,
            cursor: pageParam ?? undefined,
          }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: WIKI_LIST_STALE_TIME,
  });

  const entities: WikiEntity[] = (query.data?.pages.flatMap((p) => p.entities) ??
    []) as WikiEntity[];
  const isLoading = query.isLoading;
  const error = query.error;
  const hasMore = query.hasNextPage ?? false;
  const isFetchingNextPage = query.isFetchingNextPage;

  const deferredSearch = useDeferredValue(search);
  const searchTerm = deferredSearch.trim();
  // Client filtering only sees pages already loaded; hit the server search so
  // matches beyond the first page are found too.
  const searchQuery = useQuery({
    queryKey: ['wiki', 'entity-search', universeAddress ?? 'global', kind, searchTerm],
    queryFn: () =>
      trpcClient.entities.search.query({
        query: searchTerm,
        kind,
        universeAddress,
        limit: 100,
      }),
    enabled: searchTerm.length >= 2,
    staleTime: 30_000,
  });
  const filtered = useMemo(() => {
    const q = searchTerm.toLowerCase();
    if (!q) return entities;
    if (q.length >= 2 && searchQuery.data) return searchQuery.data.entities as WikiEntity[];
    return entities.filter((e) => e.name.toLowerCase().includes(q));
  }, [entities, searchTerm, searchQuery.data]);
  const sorted = useMemo(() => sortEntities(filtered, sort), [filtered, sort]);

  useEffect(() => {
    if (!hasMore) return;
    const node = loadMoreRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingNextPage) {
          query.fetchNextPage();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, isFetchingNextPage, query]);

  const structuralBlurb =
    kind in STRUCTURAL_KIND_DESCRIPTIONS
      ? STRUCTURAL_KIND_DESCRIPTIONS[kind as keyof typeof STRUCTURAL_KIND_DESCRIPTIONS]
      : null;

  return (
    <div className="space-y-4">
      {structuralBlurb && (
        <div className="rounded-md border border-violet-500/20 bg-violet-500/5 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">In the hierarchy:</span> Universe → Timeline
          → Reality → Dimension → Plane → Realm → Domain.
          <div className="mt-1">{structuralBlurb}</div>
        </div>
      )}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search..."
            className="pl-9"
          />
        </div>
        <SortMenu value={sort} onChange={setSort} />
      </div>

      {isLoading && <WikiGridSkeleton count={8} aspect="video" />}
      {error && <div className="text-center py-12 text-red-500 text-sm">{error.message}</div>}

      {!isLoading && !error && sorted.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <p>Nothing here yet.</p>
        </div>
      )}

      {!isLoading && !error && sorted.length > 0 && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {sorted.map((entity) => (
              <EntityCard key={entity.id} entity={entity} showUniverse={!universeAddress} />
            ))}
          </div>
          {hasMore && (
            <div ref={loadMoreRef} className="flex justify-center py-4">
              {isFetchingNextPage ? (
                <span className="text-xs text-muted-foreground">Loading more…</span>
              ) : (
                <Button variant="ghost" size="sm" onClick={() => query.fetchNextPage()}>
                  Load more
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * TrendingTile — one card in the wiki's trending strip. Pulled out so each
 * video instance can own its load state (queue slot + fade-in) instead of
 * all of them firing their src at once and causing a flash of empty tiles.
 */
function TrendingTile({ item, onOpen }: { item: any; onOpen: (item: any) => void }) {
  const isVideo = item.mediaType === 'video' || item.mediaType === 'ai-video';
  const isAudio = item.mediaType === 'audio';
  const is3D = item.mediaType === '3d' || item.mediaType === 'ai-3d';
  const visualThumbnail =
    isAudio || is3D
      ? item.thumbnailUrl || item.imageUrl || null
      : item.thumbnailUrl || item.imageUrl || item.mediaUrl || '/placeholder.jpg';
  const { videoRef, ready, resolvedSrc, onLoaded } = useVideoLoad(
    isVideo ? item.mediaUrl : undefined
  );
  const [loaded, setLoaded] = useState(false);
  const posterUrl = useResolvedIpfsUrl(item.thumbnailUrl || item.imageUrl);
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      aria-label={`Open ${item.title || 'trending item'}`}
      className="relative aspect-video w-full rounded-lg overflow-hidden group cursor-pointer text-left bg-gradient-to-br from-card via-card/95 to-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {isVideo && item.mediaUrl ? (
        <>
          <video
            ref={videoRef}
            src={
              ready ? `${resolvedSrc || resolveIpfsUrlPreferred(item.mediaUrl)}#t=0.5` : undefined
            }
            className={`w-full h-full object-cover transition-opacity duration-500 ${loaded ? 'opacity-100' : 'opacity-0'}`}
            muted
            loop
            playsInline
            preload="metadata"
            poster={posterUrl}
            onLoadedData={() => {
              setLoaded(true);
              onLoaded();
            }}
            onError={() => onLoaded()}
            onMouseEnter={(e) => {
              const p = e.currentTarget.play();
              if (p) p.catch(() => {});
            }}
            onMouseLeave={(e) => {
              e.currentTarget.pause();
              e.currentTarget.currentTime = 0;
            }}
          />
          {!loaded && (
            <div className="absolute inset-0 bg-[linear-gradient(110deg,transparent_25%,rgba(255,255,255,0.04)_50%,transparent_75%)] bg-[length:200%_100%] animate-shimmer pointer-events-none" />
          )}
        </>
      ) : visualThumbnail ? (
        <SmartImage
          src={visualThumbnail}
          alt={item.title || 'Trending'}
          decoding="async"
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center">
          {is3D ? (
            <Box className="h-8 w-8 text-violet-200/70" />
          ) : (
            <Music className="h-8 w-8 text-emerald-200/70" />
          )}
        </div>
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
      <div className="absolute bottom-2 left-2 text-white text-xs font-medium truncate max-w-[90%]">
        {item.title || 'Untitled'}
      </div>
    </button>
  );
}

type GalleryMediaType = 'all' | 'video' | 'image' | 'audio' | '3d';
type GalleryOrigin = 'all' | 'generated' | 'uploaded';
type GallerySort = 'newest' | 'trending' | 'price_asc' | 'price_desc';

function GalleryTab({ universeAddress }: { universeAddress?: string }) {
  const [search, setSearch] = useState('');
  const [mediaType, setMediaType] = useState<GalleryMediaType>('all');
  const [sortBy, setSortBy] = useState<GallerySort>('newest');
  const [originFilter, setOriginFilter] = useState<GalleryOrigin>('all');
  const [trendingItem, setTrendingItem] = useState<any>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['wiki', 'gallery', universeAddress, mediaType, sortBy, originFilter],
    queryFn: () =>
      trpcClient.gallery.browse.query({
        universeId: universeAddress,
        mediaType,
        origin: originFilter,
        sortBy,
        limit: 40,
      }),
    staleTime: WIKI_LIST_STALE_TIME,
  });

  const { data: trending } = useGalleryTrending(universeAddress, 8);

  const items = data?.items ?? [];
  const filtered = search.trim()
    ? items.filter(
        (item: any) =>
          item.title?.toLowerCase().includes(search.toLowerCase()) ||
          item.description?.toLowerCase().includes(search.toLowerCase())
      )
    : items;

  return (
    <div className="space-y-6">
      {/* Trending row — hidden while searching to keep the page calm */}
      {trending && trending.length > 0 && !search.trim() && (
        <Card>
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <TrendingUp className="h-4 w-4 text-orange-500" />
              Trending
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {trending.slice(0, 4).map((item: any) => (
                <TrendingTile key={item.id} item={item} onOpen={setTrendingItem} />
              ))}
            </div>
          </CardContent>
        </Card>
      )}
      <MediaLightbox
        content={trendingItem}
        onClose={() => setTrendingItem(null)}
        onNavigate={(item) => setTrendingItem(item)}
      />

      {/* Shared filter bar: search + media pills + sort + origin */}
      <GalleryFilters
        mediaType={mediaType}
        onMediaTypeChange={(v) => setMediaType(v as GalleryMediaType)}
        sortBy={sortBy}
        onSortByChange={(v) => setSortBy(v as GallerySort)}
        searchQuery={search}
        onSearchChange={setSearch}
        originFilter={originFilter}
        onOriginFilterChange={(v) => setOriginFilter(v as GalleryOrigin)}
      />

      <GalleryGrid
        items={filtered}
        isLoading={isLoading}
        emptyMessage={galleryEmptyMessage(mediaType, originFilter)}
      />

      {/* The gallery only lists generations made through /create — a universe
          seeded with wiki entities directly (script-built, imported, etc.)
          reads as fully empty here even though its wiki is populated. Point
          people at the one view that always covers every entity kind. */}
      {!isLoading && filtered.length === 0 && universeAddress && (
        <p className="text-center text-sm text-muted-foreground">
          Looking for this universe's wiki instead of generations?{' '}
          <Link
            to="/wiki"
            search={{ universe: universeAddress, tab: 'az-index' }}
            className="underline underline-offset-2 hover:text-foreground"
          >
            Browse the full A–Z index
          </Link>
          .
        </p>
      )}
    </div>
  );
}

/**
 * MediaType-aware empty state. Generic "no content" is misleading when a
 * filter is on — users think the gallery is empty when really the filtered
 * kind just hasn't been generated yet.
 */
function galleryEmptyMessage(mediaType: GalleryMediaType, origin: GalleryOrigin): string {
  if (origin === 'uploaded') return 'No uploaded content matches this filter yet.';
  if (origin === 'generated' && mediaType === 'all') {
    return 'No AI-generated content yet.';
  }
  switch (mediaType) {
    case '3d':
      return 'No 3D models yet.';
    case 'audio':
      return 'No audio yet.';
    case 'video':
      return 'No videos yet.';
    case 'image':
      return 'No images yet.';
    default:
      return 'No content yet.';
  }
}

function CollectionTab() {
  const [search, setSearch] = useState('');
  const { data, isLoading } = useQuery({
    queryKey: ['wiki', 'characters'],
    queryFn: () => trpcClient.wiki.characters.query(),
    staleTime: WIKI_LIST_STALE_TIME,
  });

  const characters: Character[] = data?.characters ?? [];
  const filtered = search.trim()
    ? characters.filter(
        (c) =>
          c.character_name.toLowerCase().includes(search.toLowerCase()) ||
          c.collection.toLowerCase().includes(search.toLowerCase())
      )
    : characters;

  return (
    <div className="space-y-4">
      <div className="relative max-w-xs">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search characters..."
          className="pl-9"
        />
      </div>

      {isLoading && <WikiGridSkeleton count={8} aspect="square" />}

      {!isLoading && filtered.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">No characters found.</div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {filtered.map((char) => (
          <Link key={char.id} to="/wiki/character/$id" params={{ id: char.id }} className="block">
            <Card className="hover:shadow-lg transition-shadow cursor-pointer h-full">
              <div className="aspect-square w-full overflow-hidden rounded-t-lg relative bg-muted">
                <div className="absolute inset-0 flex items-center justify-center">
                  <Users className="h-10 w-10 text-muted-foreground/30" />
                </div>
                {char.image_url && (
                  <SmartImage
                    src={char.image_url}
                    alt={char.character_name}
                    decoding="async"
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                )}
              </div>
              <CardContent className="p-3">
                <p className="font-semibold">{char.character_name}</p>
                <p className="text-xs text-muted-foreground">
                  {char.collection} #{char.token_id}
                </p>
                <p className="text-sm text-muted-foreground line-clamp-2 mt-1 break-words">
                  <UserText>{char.description}</UserText>
                </p>
                <div className="flex flex-wrap gap-1 mt-2">
                  {Object.entries(char.traits)
                    .slice(0, 3)
                    .map(([k, v]) => (
                      <Badge key={k} variant="secondary" className="text-xs">
                        {v}
                      </Badge>
                    ))}
                </div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}

function CharacterProfilesTab({ universeAddress }: { universeAddress?: string }) {
  const [search, setSearch] = useState('');
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const query = useInfiniteQuery({
    queryKey: universeAddress
      ? ['entities', 'list', universeAddress, 'person']
      : ['entities', 'listByKind', 'person'],
    queryFn: ({ pageParam }) =>
      universeAddress
        ? trpcClient.entities.list.query({
            universeAddress,
            kind: 'person',
            limit: 40,
            cursor: pageParam ?? undefined,
          })
        : trpcClient.entities.listByKind.query({
            kind: 'person',
            limit: 40,
            cursor: pageParam ?? undefined,
          }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: WIKI_LIST_STALE_TIME,
  });

  const isLoading = query.isLoading;
  const hasMore = query.hasNextPage ?? false;
  const isFetchingNextPage = query.isFetchingNextPage;
  const allEntities = (query.data?.pages.flatMap((p) => p.entities) ?? []) as WikiEntity[];
  const entities = allEntities.filter(
    (e) => e.description || e.imageUrl || Object.keys(e.metadata ?? {}).length > 0
  );

  useEffect(() => {
    if (!hasMore) return;
    const node = loadMoreRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingNextPage) {
          query.fetchNextPage();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, isFetchingNextPage, query]);
  const deferredSearch = useDeferredValue(search);
  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return entities;
    return entities.filter(
      (e) => e.name.toLowerCase().includes(q) || e.description?.toLowerCase().includes(q)
    );
  }, [entities, deferredSearch]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search character profiles..."
            className="pl-9"
          />
        </div>
      </div>

      {isLoading && <WikiGridSkeleton count={6} layout="row" />}

      {!isLoading && filtered.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <UserCircle className="h-8 w-8 mx-auto mb-3 text-muted-foreground/50" />
          <p>No character profiles yet.</p>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {filtered.map((entity) => (
          <Link key={entity.id} to="/wiki/entity/$id" params={{ id: entity.id }} className="block">
            <Card className="hover:shadow-lg transition-shadow cursor-pointer h-full">
              <div className="flex gap-4 p-4">
                <div className="w-20 h-20 rounded-full overflow-hidden bg-muted flex-shrink-0 relative">
                  <div className="absolute inset-0 flex items-center justify-center">
                    <UserCircle className="h-10 w-10 text-muted-foreground/30" />
                  </div>
                  {entity.imageUrl && (
                    <SmartImage
                      src={entity.imageUrl}
                      alt={entity.name}
                      decoding="async"
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-semibold text-base truncate">{entity.name}</h3>
                  {(entity.metadata as Record<string, unknown>)?.role ? (
                    <p className="text-xs text-primary mt-0.5">
                      {String((entity.metadata as Record<string, unknown>).role)}
                    </p>
                  ) : null}
                  {entity.description && (
                    <p className="text-sm text-muted-foreground line-clamp-2 mt-1 break-words">
                      <UserText>{entity.description}</UserText>
                    </p>
                  )}
                  <div className="flex gap-1 mt-2 flex-wrap">
                    {Object.entries(entity.metadata ?? {})
                      .filter(([k]) => ['abilities', 'affiliations', 'homePlace'].includes(k))
                      .slice(0, 2)
                      .map(([k, v]) => (
                        <Badge key={k} variant="secondary" className="text-[10px]">
                          {String(v).slice(0, 20)}
                        </Badge>
                      ))}
                  </div>
                </div>
              </div>
            </Card>
          </Link>
        ))}
      </div>
      {hasMore && (
        <div ref={loadMoreRef} className="flex justify-center py-4">
          {isFetchingNextPage ? (
            <span className="text-xs text-muted-foreground">Loading more…</span>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => query.fetchNextPage()}>
              Load more
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function ThreeDModelsTab({ universeAddress }: { universeAddress?: string }) {
  const [search, setSearch] = useState('');
  const [selectedItem, setSelectedItem] = useState<any | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const galleryQuery = useInfiniteQuery({
    queryKey: ['wiki', '3d-gallery', universeAddress],
    queryFn: ({ pageParam }) =>
      trpcClient.gallery.browse.query({
        universeId: universeAddress,
        mediaType: '3d',
        sortBy: 'newest',
        limit: 40,
        cursor: pageParam ?? undefined,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: WIKI_LIST_STALE_TIME,
  });

  const galleryLoading = galleryQuery.isLoading;
  const hasMore = galleryQuery.hasNextPage ?? false;
  const isFetchingNextPage = galleryQuery.isFetchingNextPage;
  const galleryItems = galleryQuery.data?.pages.flatMap((p) => p.items) ?? [];
  // Hide legacy untextured intermediates — the pipeline now publishes only
  // the final textured model, but old records remain in the collection.
  const texturedOnly = galleryItems.filter(
    (item: any) => !(Array.isArray(item.tags) && item.tags.includes('untextured'))
  );
  const filteredGallery = search.trim()
    ? texturedOnly.filter(
        (item: any) =>
          item.title?.toLowerCase().includes(search.toLowerCase()) ||
          item.description?.toLowerCase().includes(search.toLowerCase())
      )
    : texturedOnly;

  useEffect(() => {
    if (!hasMore) return;
    const node = loadMoreRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingNextPage) {
          galleryQuery.fetchNextPage();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, isFetchingNextPage, galleryQuery]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search 3D models..."
            className="pl-9"
          />
        </div>
      </div>

      {galleryLoading && <WikiGridSkeleton count={8} aspect="square" />}

      {!galleryLoading && filteredGallery.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <Rotate3d className="h-8 w-8 mx-auto mb-3 text-muted-foreground/50" />
          <p>No 3D models yet.</p>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {filteredGallery.map((item: any) => (
          <Card
            key={item.id}
            className="overflow-hidden hover:shadow-lg hover:ring-2 hover:ring-primary/40 transition-all"
          >
            <div className="aspect-square bg-muted relative">
              {/* Live viewport: drag to orbit. `mediaUrl` is the raw GLB;
                  `thumbnailUrl` is only the poster shown until it renders.
                  .fbx can't be rendered in-browser, so those stay static. */}
              {item.mediaUrl && !/\.fbx(\?|$)/i.test(item.mediaUrl) ? (
                <InteractiveModelTile
                  src={item.mediaUrl}
                  poster={item.thumbnailUrl}
                  alt={item.title || '3D model'}
                />
              ) : item.thumbnailUrl ? (
                <SmartImage
                  src={item.thumbnailUrl}
                  alt={item.title}
                  decoding="async"
                  className="absolute inset-0 w-full h-full object-cover"
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Rotate3d className="h-6 w-6 text-muted-foreground/30" />
                </div>
              )}
              <Badge className="pointer-events-none absolute top-2 left-2 bg-black/60 text-white border-0 text-[10px]">
                <Rotate3d className="h-2.5 w-2.5 mr-1" />
                3D
              </Badge>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                className="absolute top-2 right-2 h-7 w-7 bg-background/80 backdrop-blur-sm"
                onClick={() => setSelectedItem(item)}
                aria-label={`Open ${item.title || '3D model'} in the viewer`}
                title="Open in viewer"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
            </div>
            <button
              type="button"
              onClick={() => setSelectedItem(item)}
              className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <CardContent className="p-3">
                <p className="text-sm font-medium truncate">{item.title}</p>
                {item.description && (
                  <p className="text-xs text-muted-foreground truncate mt-0.5 break-words">
                    <UserText>{item.description}</UserText>
                  </p>
                )}
              </CardContent>
            </button>
          </Card>
        ))}
      </div>
      {hasMore && (
        <div ref={loadMoreRef} className="flex justify-center py-4">
          {isFetchingNextPage ? (
            <span className="text-xs text-muted-foreground">Loading more…</span>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => galleryQuery.fetchNextPage()}>
              Load more
            </Button>
          )}
        </div>
      )}

      <Model3DDialog item={selectedItem} onOpenChange={(open) => !open && setSelectedItem(null)} />
    </div>
  );
}

function GlobalSearchResults({
  query,
  universeAddress,
}: {
  query: string;
  universeAddress?: string;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ['entity-search', query, universeAddress],
    queryFn: () =>
      trpcClient.entities.search.query({
        query,
        universeAddress,
        limit: 30,
      }),
    enabled: query.length >= 2,
  });

  if (query.length < 2) return null;
  if (isLoading) return <div className="text-center py-8 text-muted-foreground">Searching...</div>;

  const entities = (data?.entities ?? []) as WikiEntity[];
  if (entities.length === 0) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <p>No results for "{query}"</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {entities.length} result{entities.length !== 1 ? 's' : ''} for "{query}"
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {entities.map((entity) => (
          <EntityCard key={entity.id} entity={entity} showUniverse={!universeAddress} />
        ))}
      </div>
    </div>
  );
}

function WikiPage() {
  const { universe: universeAddress, tab: urlTab } = useSearch({ from: '/wiki/' });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [globalSearch, setGlobalSearch] = useState('');

  // The URL is the single source of truth for the active view.
  const activeTab = resolveWikiTab(urlTab);
  const activeTabDef = findWikiTab(activeTab);

  // Prefetch a tab's primary query when the user hovers the tab button so the
  // click feels instant. We only prefetch tabs whose queries live in this file
  // — sub-tab components (episodes/audio/graph/etc.) manage their own fetching.
  const prefetchTab = (tab: WikiTab) => {
    const runInfinite = (key: readonly unknown[], fn: () => Promise<unknown>) =>
      queryClient.prefetchInfiniteQuery({
        queryKey: key as unknown[],
        queryFn: fn,
        initialPageParam: undefined,
        staleTime: WIKI_LIST_STALE_TIME,
      });
    const run = (key: readonly unknown[], fn: () => Promise<unknown>) =>
      queryClient.prefetchQuery({
        queryKey: key as unknown[],
        queryFn: fn,
        staleTime: WIKI_LIST_STALE_TIME,
      });

    const tabDef = findWikiTab(tab);
    if (tabDef.kind) {
      const kind = tabDef.kind;
      if (universeAddress) {
        void runInfinite(['entities', 'list', universeAddress, kind], () =>
          trpcClient.entities.list.query({ universeAddress, kind, limit: 40 })
        );
      } else {
        void runInfinite(['entities', 'listByKind', kind], () =>
          trpcClient.entities.listByKind.query({ kind, limit: 40 })
        );
      }
      return;
    }
    if (tab === 'character-profiles') {
      if (universeAddress) {
        void runInfinite(['entities', 'list', universeAddress, 'person'], () =>
          trpcClient.entities.list.query({ universeAddress, kind: 'person', limit: 40 })
        );
      } else {
        void runInfinite(['entities', 'listByKind', 'person'], () =>
          trpcClient.entities.listByKind.query({ kind: 'person', limit: 40 })
        );
      }
      return;
    }
    if (tab === '3d-models') {
      void runInfinite(['wiki', '3d-gallery', universeAddress], () =>
        trpcClient.gallery.browse.query({
          universeId: universeAddress,
          mediaType: '3d',
          sortBy: 'newest',
          limit: 40,
        })
      );
      return;
    }
    if (tab === 'gallery') {
      void run(['wiki', 'gallery', universeAddress, 'all', 'newest', 'all'], () =>
        trpcClient.gallery.browse.query({
          universeId: universeAddress,
          mediaType: 'all',
          origin: 'all',
          sortBy: 'newest',
          limit: 40,
        })
      );
      return;
    }
    if (tab === 'collection') {
      void run(['wiki', 'characters'], () => trpcClient.wiki.characters.query());
      return;
    }
  };

  const selectTab = (tab: WikiTab) => {
    navigate({ to: '/wiki', search: buildWikiSearch(tab, universeAddress) });
  };

  const selectUniverse = (universe: string | undefined) => {
    navigate({ to: '/wiki', search: buildWikiSearch(activeTab, universe) });
  };

  const { data: universeResult, isError: universeUnavailable } = useQuery({
    queryKey: ['universe', universeAddress],
    queryFn: () => trpcClient.universes.get.query({ id: universeAddress! }),
    enabled: !!universeAddress,
    // 404 = missing or private: show the inline notice below instead of a toast.
    meta: { silent: true },
    retry: false,
  });
  const universeInfo = universeResult?.data as ScopedUniverse | undefined;
  const roster = useRoster(universeAddress);

  const { data: allUniverses } = useQuery({
    queryKey: ['all-universes'],
    queryFn: () => trpcClient.universes.getAll.query(),
  });
  const universes = ((allUniverses as any)?.data ?? allUniverses ?? []) as any[];

  const publicUniverses: SwitcherUniverse[] = Array.isArray(universes)
    ? universes.filter((u: any) => u.accessModel !== 'private' && u.accessModel !== 'token_gate')
    : [];

  return (
    <div className="container mx-auto px-4 py-6 md:py-8 max-w-7xl pb-bottom-nav md:pb-12">
      {universeAddress && universeUnavailable && <UniverseUnavailable compact />}
      <WikiHero
        universeAddress={universeAddress}
        universe={universeInfo}
        universes={publicUniverses}
        search={globalSearch}
        onSearchChange={setGlobalSearch}
        onUniverseChange={selectUniverse}
      />

      {/* Global search replaces the browse views while a query is active. */}
      {globalSearch.trim().length >= 2 ? (
        <GlobalSearchResults query={globalSearch.trim()} universeAddress={universeAddress} />
      ) : (
        <>
          <WikiNav activeTab={activeTab} onSelect={selectTab} onPrefetch={prefetchTab} />
          {roster.isRoster && universeAddress && activeTab === 'person' ? (
            <TalentRoster
              universeAddress={universeAddress}
              entries={roster.entries}
              isLoading={roster.isLoading}
              error={roster.error}
            />
          ) : roster.isRoster && !roster.error && universeAddress && activeTab === 'home' ? (
            <AgencyFront
              universeAddress={universeAddress}
              description={universeInfo?.description ?? undefined}
              entries={roster.entries}
              isLoading={roster.isLoading}
            />
          ) : activeTabDef.kind ? (
            <EntityTab kind={activeTabDef.kind} universeAddress={universeAddress} />
          ) : activeTab === 'character-profiles' ? (
            <CharacterProfilesTab universeAddress={universeAddress} />
          ) : activeTab === '3d-models' ? (
            <ThreeDModelsTab universeAddress={universeAddress} />
          ) : activeTab === 'world' ? (
            universeAddress ? (
              <WorldHub
                universeId={universeAddress}
                universeName={publicUniverses.find((u) => u.id === universeAddress)?.name}
                readOnly
              />
            ) : (
              <WorldUniversePicker universes={publicUniverses} onSelect={selectUniverse} />
            )
          ) : activeTab === 'gallery' ? (
            <GalleryTab universeAddress={universeAddress} />
          ) : activeTab === 'collection' ? (
            <CollectionTab />
          ) : activeTab === 'episodes' ? (
            <EpisodesTab universeAddress={universeAddress} />
          ) : activeTab === 'audio' ? (
            <AudioTab universeAddress={universeAddress} />
          ) : activeTab === 'graph' ? (
            <RelationshipGraphTab universeAddress={universeAddress} />
          ) : activeTab === 'event-timeline' ? (
            <EventTimelineTab universeAddress={universeAddress} />
          ) : activeTab === 'places-map' ? (
            <PlacesMapTab universeAddress={universeAddress} />
          ) : activeTab === 'az-index' ? (
            <AZIndexTab universeAddress={universeAddress} />
          ) : activeTab === 'activity' ? (
            <ActivityTab />
          ) : activeTab === 'stats' ? (
            <StatsTab universeAddress={universeAddress} />
          ) : activeTab === 'creators' ? (
            <CreatorsTab />
          ) : activeTab === 'ask' ? (
            <AskTab universeAddress={universeAddress} />
          ) : activeTab === 'bookmarks' ? (
            <BookmarksTab />
          ) : activeTab === 'home' ? (
            <WikiFrontPage
              universeAddress={universeAddress}
              universes={publicUniverses}
              onSelectTab={selectTab}
              onSelectUniverse={selectUniverse}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

const wikiSearchSchema = z.object({
  universe: z.string().optional(),
  tab: z.string().optional(),
  // Roster browser filters (TalentRoster). A bad value is dropped, not an error.
  q: z.string().optional().catch(undefined),
  category: z.string().optional().catch(undefined),
  platform: z.string().optional().catch(undefined),
  max: z.number().positive().optional().catch(undefined),
  look: z.string().optional().catch(undefined),
  sort: z.string().optional().catch(undefined),
});

export const Route = createFileRoute('/wiki/')({
  head: () =>
    pageHead(
      'World encyclopedia',
      'Characters, places and lore from every LOAR universe, kept in one canon wiki.'
    ),
  component: WikiPage,
  validateSearch: wikiSearchSchema,
});
