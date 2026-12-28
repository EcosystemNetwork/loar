/**
 * Home / Landing Page — Netflix × Webtoons hybrid
 *
 * Full-bleed hero billboard, horizontal scroll content rows,
 * tall portrait cards, genre discovery, dark cinematic vibe.
 */

import { createFileRoute } from '@tanstack/react-router';

import { Search } from 'lucide-react';
import { GettingStartedPopup } from '@/components/GettingStartedBanner';
import { useQuery } from '@tanstack/react-query';
import type { FirestoreUniverse } from '@/types/firestore';
import type { EnrichedUniverse } from '@/components/home/types';
import { useFeaturedConfig } from '@/hooks/useFeaturedConfig';
import { trpcClient } from '@/utils/trpc';
import { useMemo, useState, useEffect } from 'react';

export const Route = createFileRoute('/')({
  component: HomeComponent,
});

import {
  HeroSkeleton,
  HeroBillboard,
  ActivityTicker,
  TrendingRow,
  SearchOverlay,
  ContinueWatchingRow,
  FeaturedUniversesRow,
  RecentEpisodes,
  CreateBanner,
} from '../components/home/HomeSections';
import { VisitorLanding } from '../components/home/VisitorLanding';
import { useWalletAuth } from '@/lib/wallet-auth';

/* ──────────────────────────────────────────
 * Main Home Component
 * ────────────────────────────────────────── */
function HomeComponent() {
  const [searchOpen, setSearchOpen] = useState(false);
  const { isAuthenticated, sessionReady } = useWalletAuth();
  const isVisitor = sessionReady && !isAuthenticated;

  // Keyboard shortcut: Cmd/Ctrl + K to open search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const { data: firestoreUniverses, isLoading: universesLoading } = useQuery({
    queryKey: ['universes', 'all'],
    queryFn: () => trpcClient.universes.getAll.query().then((r) => r.data as FirestoreUniverse[]),
    staleTime: 30_000,
  });

  // Published episodes per universe, for the counts on cards.
  const { data: episodeCounts } = useQuery({
    queryKey: ['episodes', 'topUniverses', 50],
    queryFn: () => trpcClient.episodes.topUniverses.query({ limit: 50 }),
    staleTime: 60_000,
    retry: false,
    meta: { silent: true },
  });

  // ─── Admin-curated universes: the only ones this page shows ───
  const { featuredUniverseIds, isLoading: featuredLoading } = useFeaturedConfig();

  const universes = useMemo<EnrichedUniverse[]>(() => {
    const counts = new Map((episodeCounts ?? []).map((c) => [c.universeId.toLowerCase(), c.count]));
    return (firestoreUniverses ?? []).map((u) => ({
      id: u.id,
      name: u.name || u.description?.slice(0, 40) || '',
      description: u.description || '',
      imageURL: u.image_url || u.imageURL || '',
      portraitImageURL: u.portrait_image_url || '',
      creator: u.creator || '',
      nodeCount: counts.get(u.id.toLowerCase()) ?? 0,
      createdAt: u.created_at?._seconds || 0,
    }));
  }, [firestoreUniverses, episodeCounts]);

  // The page shows curated universes only (search still covers the whole
  // catalog). Never fall back to `universes`: an empty list shows none.
  const curated = useMemo(() => {
    const byId = new Map(universes.map((u) => [u.id.toLowerCase(), u]));
    return (featuredUniverseIds ?? [])
      .map((id) => byId.get(id.toLowerCase()))
      .filter((u): u is NonNullable<typeof u> => !!u);
  }, [universes, featuredUniverseIds]);

  return (
    <div className="min-h-[calc(100svh-3.5rem)] flex flex-col bg-background">
      {isAuthenticated && (
        <div className="shrink-0">
          <ActivityTicker universes={curated} />
        </div>
      )}

      {/* Floating search button — sits above the mobile bottom nav. Members only:
          for visitors it would cover the hero, and the Discover tab has search. */}
      {isAuthenticated && (
        <button
          onClick={() => setSearchOpen(true)}
          aria-label="Open search"
          className="fixed right-4 z-40 w-12 h-12 rounded-full bg-primary text-white shadow-lg shadow-primary/30 flex items-center justify-center active:scale-95 transition-transform md:hidden"
          style={{ bottom: 'calc(56px + env(safe-area-inset-bottom, 0px) + 1rem)' }}
        >
          <Search className="h-5 w-5" />
        </button>
      )}

      {/* Desktop: Cmd/Ctrl+K opens search. The old floating "Search" pill was
          pinned at a fixed offset over the header and collided with its
          controls (it was only hidden before by a global z-index hack). */}

      <SearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} universes={universes} />

      {/* One-time onboarding popup after first login */}
      <GettingStartedPopup />

      {/*
        Hero. Visitors get the whole pitch page (VisitorLanding); signed-in users go straight to the featured
        billboard. Skeleton until both the catalog and the session are known.
      */}
      <div className="shrink-0">
        {universesLoading || featuredLoading || !sessionReady ? (
          <HeroSkeleton />
        ) : isVisitor ? (
          <VisitorLanding universes={curated} />
        ) : (
          <HeroBillboard universes={curated} />
        )}
      </div>

      {/*
        Content rows for members: curated universes plus their own watch history. Each row
        self-hides when it has no items (see HomeSections), so the layout stays
        gap-free. Visitors get the curated VisitorLanding sections instead.
      */}
      {!universesLoading && !featuredLoading && sessionReady && (
        <div className="flex flex-col">
          {!isVisitor && (
            <>
              <ContinueWatchingRow />
              <RecentEpisodes />
              <TrendingRow universes={curated} />
              <FeaturedUniversesRow universes={curated} />
            </>
          )}
          <CreateBanner universes={curated} />
        </div>
      )}
    </div>
  );
}
