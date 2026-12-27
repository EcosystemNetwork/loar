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
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { useWalletAuth } from '@/lib/wallet-auth';
import { z } from 'zod';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Search, Plus, Users, Box, UserCircle, Rotate3d, Music, Maximize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { UserText } from '@/components/user-text';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { ModelViewer } from '@/components/ModelViewerLazy';
import { InteractiveModelTile } from '@/components/wiki/InteractiveModelTile';
import { WorldHub, WorldUniversePicker } from '@/components/world/WorldHub';
import { resolveIpfsUrl, resolveIpfsUrlPreferred } from '@/utils/ipfs-url';
import { SmartImage } from '@/components/SmartImage';
import { useResolvedIpfsUrl } from '@/hooks/useResolvedIpfsUrl';

// New wiki components
import { EntityCard } from '@/components/wiki/EntityCard';
import { WikiGridSkeleton } from '@/components/wiki/WikiGridSkeleton';
import { GalleryGrid } from '@/components/gallery/GalleryGrid';
import { MediaLightbox } from '@/components/gallery/MediaLightbox';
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
import { safeHttpUrl } from '@/lib/safe-url';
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
        <Button asChild size="sm" variant="outline">
          <Link
            to="/create/$kind"
            params={{ kind }}
            search={universeAddress ? { universe: universeAddress } : undefined}
          >
            <Plus className="h-4 w-4 mr-1" />
            New
          </Link>
        </Button>
      </div>

      {isLoading && <WikiGridSkeleton count={8} aspect="video" />}
      {error && <div className="text-center py-12 text-red-500 text-sm">{error.message}</div>}

      {!isLoading && !error && sorted.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <p className="mb-4">Nothing here yet.</p>
          <Link
            to="/create/$kind"
            params={{ kind }}
            search={universeAddress ? { universe: universeAddress } : undefined}
          >
            <Button variant="outline">Create the first one</Button>
          </Link>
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

      <div className="flex justify-end">
        <Button asChild size="sm" variant="outline">
          <Link to="/create" search={{ universe: universeAddress }}>
            <Plus className="h-4 w-4 mr-1" />
            Create
          </Link>
        </Button>
      </div>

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
    return 'No AI-generated content yet. Try the studio.';
  }
  switch (mediaType) {
    case '3d':
      return 'No 3D models yet — generate one from the studio.';
    case 'audio':
      return 'No audio yet — try voice synthesis or music generation.';
    case 'video':
      return 'No videos yet — try image-to-video in the studio.';
    case 'image':
      return 'No images yet — try text-to-image in the studio.';
    default:
      return 'No content yet. Be the first to create something!';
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
        <Button asChild size="sm" variant="outline">
          <Link
            to="/create/$kind"
            params={{ kind: 'person' }}
            search={universeAddress ? { universe: universeAddress } : undefined}
          >
            <Plus className="h-4 w-4 mr-1" />
            New Character
          </Link>
        </Button>
      </div>

      {isLoading && <WikiGridSkeleton count={6} layout="row" />}

      {!isLoading && filtered.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <UserCircle className="h-8 w-8 mx-auto mb-3 text-muted-foreground/50" />
          <p className="mb-2">No character profiles yet.</p>
          <p className="text-xs mb-4">
            Create a person entity and generate a bio to build a full character profile.
          </p>
          <Link
            to="/create/$kind"
            params={{ kind: 'person' }}
            search={universeAddress ? { universe: universeAddress } : undefined}
          >
            <Button variant="outline">Create Character</Button>
          </Link>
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
          <p className="mb-2">No 3D models yet.</p>
          <p className="text-xs mb-4">
            Create a character entity and use "Generate 3D Character" to produce 2D art, 3D models,
            and textured assets.
          </p>
          <Link to="/create/$kind" params={{ kind: 'person' }}>
            <Button variant="outline">Create a Character</Button>
          </Link>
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
                title="Open in viewer (animations, rigging, lighting)"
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

      <Model3DTestbenchDialog
        item={selectedItem}
        onOpenChange={(open) => !open && setSelectedItem(null)}
      />
    </div>
  );
}

/**
 * Rig types exposed in the 3D testbench. Mirror the server enum
 * (apps/server/src/routers/generation/threed.routes.ts). Tripo3D rigs every
 * type, humanoids and monsters included; `biped` falls back to Meshy auto-rig
 * only when the user has no Tripo key. `auto` (picker only — never a tag on
 * a rigged item) lets Tripo's rig-check pick the skeleton.
 */
type RigTypeId =
  | 'biped'
  | 'quadruped'
  | 'hexapod'
  | 'octopod'
  | 'avian'
  | 'serpentine'
  | 'aquatic'
  | 'others';

const RIG_TYPES: RigTypeId[] = [
  'biped',
  'quadruped',
  'hexapod',
  'octopod',
  'avian',
  'serpentine',
  'aquatic',
  'others',
];

const RIG_TYPE_LABELS: Record<RigTypeId, string> = {
  biped: 'Humanoid',
  quadruped: 'Quadruped',
  hexapod: 'Insect (6 legs)',
  octopod: 'Spider (8 legs)',
  avian: 'Bird',
  serpentine: 'Snake / serpent',
  aquatic: 'Fish / aquatic',
  others: 'Vehicle / other',
};

type RigChoice = RigTypeId | 'auto';
const RIG_CHOICES: RigChoice[] = ['auto', ...RIG_TYPES];

const RIG_CHOICE_LABELS: Record<RigChoice, string> = {
  auto: 'Auto-detect',
  ...RIG_TYPE_LABELS,
};

const RIG_TYPE_HINTS: Record<RigChoice, string> = {
  auto: 'Tripo3D inspects the mesh and picks the skeleton — humanoid, monster, beast, bug, bird…',
  biped: 'People, orcs, demons, two-legged monsters — Tripo3D (Meshy if you only have a Meshy key)',
  quadruped: 'Dogs, horses, lions, dinosaurs — uses Tripo3D',
  hexapod: 'Insects, beetles, ants — uses Tripo3D',
  octopod: 'Spiders, crabs — uses Tripo3D',
  avian: 'Birds, dragons with wings — uses Tripo3D',
  serpentine: 'Snakes, eels, serpents — uses Tripo3D',
  aquatic: 'Fish, sharks, sea creatures — uses Tripo3D',
  others: 'Planes, cars, boats, mechs — uses Tripo3D generic',
};

/**
 * Modal preview for a single 3D model. Wraps the testbench-mode ModelViewer
 * and pulls lineage (source 2D image, turntable video, rigged + animated
 * derivatives) so creators can preview, rig, and play animation presets
 * without leaving the wiki.
 */
function Model3DTestbenchDialog({
  item,
  onOpenChange,
}: {
  item: any | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { address } = useWalletAuth();
  const queryClient = useQueryClient();
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const [pendingRig, setPendingRig] = useState(false);
  const [pendingActionRef, setPendingActionRef] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [chosenRigType, setChosenRigType] = useState<RigChoice>('auto');

  const isCreator =
    !!address &&
    (item?.creatorUid?.toLowerCase?.() === address.toLowerCase() ||
      item?.creatorAddress?.toLowerCase?.() === address.toLowerCase());

  const { data: lineage } = useQuery({
    queryKey: ['gallery', 'lineage', item?.id],
    queryFn: () => trpcClient.gallery.lineage.query({ contentId: item!.id }),
    enabled: !!item?.id,
    // Poll while an action is in flight so the new derivative shows up
    // automatically when the provider finishes (1–5 min typical for rigging,
    // 30s–3min for an animation retarget).
    refetchInterval: pendingRig || pendingActionRef !== null ? 5000 : false,
    staleTime: pendingRig || pendingActionRef !== null ? 0 : WIKI_LIST_STALE_TIME,
  });

  const derivatives = (lineage?.derivatives ?? []) as any[];
  const riggedItem = derivatives.find(
    (d) => typeof d.generationId === 'string' && d.generationId.startsWith('rig:')
  );
  const animatedItems = derivatives.filter(
    (d) => typeof d.generationId === 'string' && d.generationId.startsWith('anim:')
  );
  const turntable = derivatives.find(
    (d) => d.mediaType === 'video' && Array.isArray(d.tags) && d.tags.includes('turntable')
  );

  // Pull rig provider + rig type out of the rigged derivative so we filter the
  // preset grid correctly (Meshy biped vs Tripo quadruped etc.).
  const riggedProvider: 'meshy' | 'tripo' | null = riggedItem?.generationId?.startsWith(
    'rig:meshy:'
  )
    ? 'meshy'
    : riggedItem?.generationId?.startsWith('rig:tripo:')
      ? 'tripo'
      : null;
  const riggedRigType: RigTypeId | null = riggedItem
    ? (RIG_TYPES.find((t) => riggedItem.tags?.includes(t)) ?? null)
    : null;

  const { data: presets } = useQuery({
    queryKey: ['threed', 'animationPresets'],
    queryFn: () => trpcClient.threed.animationPresets.query(),
    staleTime: Infinity,
  });

  // Presets filtered to those compatible with the *existing* rigged item's
  // provider + rig type. If no rigged item yet, this is empty.
  const visiblePresets = (presets ?? []).filter(
    (p) =>
      riggedProvider === p.provider && (riggedRigType ? p.rigTypes.includes(riggedRigType) : true)
  );

  // Clear pending flags as soon as the expected derivative appears.
  useEffect(() => {
    if (pendingRig && riggedItem) setPendingRig(false);
  }, [pendingRig, riggedItem]);
  useEffect(() => {
    if (pendingActionRef === null) return;
    const arrived = animatedItems.some(
      (d) =>
        typeof d.generationModel === 'string' &&
        (d.generationModel === `meshy-animation:${pendingActionRef}` ||
          d.generationModel === `tripo-animation:${pendingActionRef}`)
    );
    if (arrived) setPendingActionRef(null);
  }, [pendingActionRef, animatedItems]);

  // Reset transient state when switching items.
  useEffect(() => {
    setViewerUrl(null);
    setPendingRig(false);
    setPendingActionRef(null);
    setActionError(null);
    setChosenRigType('auto');
  }, [item?.id]);

  const sourceImageUrl = item?.sourceImageUrl
    ? resolveIpfsUrl(item.sourceImageUrl)
    : lineage?.parent?.mediaUrl
      ? resolveIpfsUrl(lineage.parent.mediaUrl)
      : null;

  const rigMutation = useMutation({
    mutationFn: ({ contentId, rigType }: { contentId: string; rigType: RigChoice }) =>
      trpcClient.threed.rig.mutate({ contentId, rigType }),
    onMutate: () => {
      setActionError(null);
      setPendingRig(true);
    },
    onError: (err: any) => {
      setPendingRig(false);
      setActionError(err?.message ?? 'Rigging failed to start');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gallery', 'lineage', item?.id] });
    },
  });

  const animateMutation = useMutation({
    mutationFn: ({ riggedContentId, actionRef }: { riggedContentId: string; actionRef: string }) =>
      trpcClient.threed.animate.mutate({ riggedContentId, actionRef }),
    onMutate: (vars) => {
      setActionError(null);
      setPendingActionRef(vars.actionRef);
    },
    onError: (err: any) => {
      setPendingActionRef(null);
      setActionError(err?.message ?? 'Animation failed to start');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gallery', 'lineage', item?.id] });
    },
  });

  const activeUrl = viewerUrl ?? (item?.mediaUrl ? resolveIpfsUrl(item.mediaUrl) : null);
  const itemPosterUrl = useResolvedIpfsUrl(item?.thumbnailUrl);
  const turntablePosterUrl = useResolvedIpfsUrl(turntable?.thumbnailUrl);

  return (
    <Dialog open={!!item} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl">
        <DialogHeader>
          <DialogTitle>{item?.title ?? '3D Model'}</DialogTitle>
          {item?.description && <DialogDescription>{item.description}</DialogDescription>}
        </DialogHeader>
        {item?.mediaUrl && activeUrl ? (
          <div className="grid gap-4 md:grid-cols-[1fr_260px]">
            <div className="flex flex-col gap-2">
              <div className="h-[60vh] w-full">
                <ModelViewer
                  src={activeUrl}
                  poster={itemPosterUrl}
                  alt={item.title || '3D Model'}
                  className="h-full"
                  testbench
                />
              </div>
              {/* Variant switcher: static / rigged base / each animated take */}
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewerUrl(resolveIpfsUrl(item.mediaUrl))}
                  className={`px-2 py-1 rounded border ${
                    activeUrl === resolveIpfsUrl(item.mediaUrl)
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Static
                </button>
                {riggedItem && (
                  <button
                    type="button"
                    onClick={() => setViewerUrl(resolveIpfsUrl(riggedItem.mediaUrl))}
                    className={`px-2 py-1 rounded border ${
                      activeUrl === resolveIpfsUrl(riggedItem.mediaUrl)
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    Rigged
                  </button>
                )}
                {animatedItems.map((d) => {
                  const presetName =
                    (presets ?? []).find(
                      (p) =>
                        d.generationModel === `meshy-animation:${p.actionRef}` ||
                        d.generationModel === `tripo-animation:${p.actionRef}`
                    )?.name ??
                    d.tags?.find(
                      (t: string) =>
                        !['character', '3d', 'animated', ...RIG_TYPES].includes(t as RigTypeId)
                    ) ??
                    'Animation';
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setViewerUrl(resolveIpfsUrl(d.mediaUrl))}
                      className={`px-2 py-1 rounded border capitalize ${
                        activeUrl === resolveIpfsUrl(d.mediaUrl)
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {presetName}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-4 overflow-y-auto max-h-[65vh] pr-1">
              {/* Rigging + animation testbench — creator-only */}
              {isCreator && (
                <div className="rounded-md border p-3 space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">Animate</p>
                  {!riggedItem ? (
                    <>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Rig this mesh once (~1–5 min) to unlock the animation library. Tripo3D rigs
                        humanoids, monsters and creatures; Auto-detect picks the skeleton for you.
                      </p>
                      <div className="space-y-1.5">
                        <label className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Rig type
                        </label>
                        <Select
                          value={chosenRigType}
                          onValueChange={(v) => setChosenRigType(v as RigChoice)}
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {RIG_CHOICES.map((t) => (
                              <SelectItem key={t} value={t} className="text-xs">
                                {RIG_CHOICE_LABELS[t]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-[10px] text-muted-foreground italic">
                          {RIG_TYPE_HINTS[chosenRigType]}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        className="w-full"
                        disabled={pendingRig || rigMutation.isPending}
                        onClick={() =>
                          rigMutation.mutate({ contentId: item.id, rigType: chosenRigType })
                        }
                      >
                        {pendingRig || rigMutation.isPending
                          ? 'Rigging…'
                          : chosenRigType === 'auto'
                            ? 'Detect skeleton & rig'
                            : `Rig as ${RIG_TYPE_LABELS[chosenRigType].toLowerCase()}`}
                      </Button>
                    </>
                  ) : (
                    <>
                      <p className="text-[11px] text-muted-foreground">
                        Rigged as{' '}
                        <span className="font-medium">
                          {riggedRigType ? RIG_TYPE_LABELS[riggedRigType] : 'unknown'}
                        </span>{' '}
                        ({riggedProvider}). Pick a preset — each adds a new GLB to the switcher.
                      </p>
                      {visiblePresets.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground italic">
                          No presets available for this rig type yet.
                        </p>
                      ) : (
                        <div className="grid grid-cols-2 gap-1.5">
                          {visiblePresets.map((p) => {
                            const already = animatedItems.some(
                              (d) =>
                                d.generationModel === `meshy-animation:${p.actionRef}` ||
                                d.generationModel === `tripo-animation:${p.actionRef}`
                            );
                            const isPending = pendingActionRef === p.actionRef;
                            return (
                              <Button
                                key={p.actionRef}
                                size="sm"
                                variant={already ? 'secondary' : 'outline'}
                                className="text-xs h-8"
                                disabled={already || isPending || animateMutation.isPending}
                                onClick={() =>
                                  animateMutation.mutate({
                                    riggedContentId: riggedItem.id,
                                    actionRef: p.actionRef,
                                  })
                                }
                                title={p.category}
                              >
                                {isPending ? '…' : already ? `✓ ${p.name}` : p.name}
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                  {actionError && (
                    <p className="text-[11px] text-red-500 leading-snug">{actionError}</p>
                  )}
                </div>
              )}

              {sourceImageUrl && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-1.5">Source concept</p>
                  <div className="aspect-square rounded-md overflow-hidden bg-muted">
                    <img
                      src={sourceImageUrl}
                      alt="Source concept"
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
              )}
              {turntable?.mediaUrl && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-1.5">
                    Turntable preview
                  </p>
                  <div className="aspect-square rounded-md overflow-hidden bg-black">
                    <video
                      src={resolveIpfsUrlPreferred(turntable.mediaUrl)}
                      poster={turntablePosterUrl}
                      className="w-full h-full object-cover"
                      controls
                      muted
                      loop
                      playsInline
                    />
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Assets</p>
                <a
                  href={safeHttpUrl(activeUrl)}
                  target="_blank"
                  rel="noreferrer"
                  download
                  className="block"
                >
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    Download active GLB
                  </Button>
                </a>
                {item.generationModel && (
                  <p className="text-[11px] text-muted-foreground pt-1">
                    Generated by {item.generationModel}
                  </p>
                )}
                {Array.isArray(item.tags) && item.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {item.tags.map((tag: string) => (
                      <Badge key={tag} variant="secondary" className="text-[10px]">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="h-[40vh] flex items-center justify-center text-muted-foreground text-sm">
            No 3D asset URL available for this item.
          </div>
        )}
      </DialogContent>
    </Dialog>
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
            <ActivityTab universeAddress={universeAddress} />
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
