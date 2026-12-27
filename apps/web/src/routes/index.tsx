/**
 * Home: the create prompt on top, then two tabs. Generations (default) is the
 * grid of finished work; Universes (`/?tab=universes`) holds the catalog.
 */

import { createFileRoute, Link } from '@tanstack/react-router';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { resolveIpfsUrl } from '@/utils/ipfs-url';

import {
  Play,
  Plus,
  Search,
  TrendingUp,
  Users,
  ChevronLeft,
  ChevronRight,
  Flame,
  Sparkles,
  Clock,
  Star,
  X,
  Tv,
  BookOpen,
  Zap,
  Eye,
} from 'lucide-react';
import { GettingStartedPopup } from '@/components/GettingStartedBanner';
import { useQuery } from '@tanstack/react-query';
import {
  ponderGql,
  ponderQueryDefaults,
  type Universe,
  type Token,
  type Node,
  type NodeContent,
  type Swap,
  type TokenHolder,
} from '@/utils/ponder-api';
import type { FirestoreUniverse } from '@/types/firestore';
import type { EnrichedUniverse } from '@/components/home/types';
import { useFeaturedConfig } from '@/hooks/useFeaturedConfig';
import { trpc, trpcClient } from '@/utils/trpc';
import { useMemo, useState, useEffect, useRef, useCallback } from 'react';

export const Route = createFileRoute('/')({
  component: HomeComponent,
  validateSearch: z.object({
    tab: z.enum(['universes']).optional().catch(undefined),
  }),
});

import {
  HeroSkeleton,
  HeroBillboard,
  ActivityTicker,
  TrendingRow,
  SearchOverlay,
  ContinueWatchingRow,
  ForYouRow,
  Top10Strip,
  TokenPoweredRow,
  NewArrivalsRow,
  MostEpisodesRow,
  AllUniversesRow,
  RecentEpisodes,
} from '../components/home/HomeSections';
import { HomeComposer } from '../components/home/HomeComposer';
import { GenerationsFeed } from '../components/home/GenerationsFeed';
import { LoarLogo } from '@/components/LoarLogo';
import { WalletConnectButton } from '@/components/wallet-connect-button';
import { VisitorLanding } from '../components/home/VisitorLanding';
import { useWalletAuth } from '@/lib/wallet-auth';

/**
 * Below this catalog size the secondary universe rails (New Arrivals,
 * Token-Powered, Binge-Worthy) would just re-list the same handful of
 * posters already shown in Top 10 and the browse grid.
 */
const SECONDARY_RAILS_MIN_UNIVERSES = 20;

/** Below this, the Top 10 rail would mostly re-list the browse grid below it. */
const TOP10_MIN_UNIVERSES = 20;

/* ──────────────────────────────────────────
 * Main Home Component
 * ────────────────────────────────────────── */
function HomeComponent() {
  const [searchOpen, setSearchOpen] = useState(false);
  const { isAuthenticated, sessionReady } = useWalletAuth();
  const isVisitor = sessionReady && !isAuthenticated;
  const showUniverses = Route.useSearch().tab === 'universes';
  // The catalog only feeds the Universes tab and the search overlay.
  const needsCatalog = showUniverses || searchOpen;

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

  // ─── Primary: Firestore universes (always available) ───
  const { data: firestoreUniverses, isLoading: universesLoading } = useQuery({
    queryKey: ['universes', 'all'],
    queryFn: () => trpcClient.universes.getAll.query().then((r) => r.data as FirestoreUniverse[]),
    staleTime: 30_000,
    enabled: needsCatalog,
  });

  // ─── Optional: Ponder blockchain enrichment (silent fail) ───
  const { data: ponderUniverses } = useQuery({
    queryKey: ['ponder', 'universes', 'top-50'],
    queryFn: () =>
      ponderGql<{ universes: { items: Universe[] } }>(`{
        universes(orderBy: "createdAt", orderDirection: "desc", limit: 50) {
          items { id universeId creator createdAt name description imageURL tokenAddress governorAddress nodeCount }
        }
      }`).then((d) => d.universes.items),
    ...ponderQueryDefaults,
    enabled: needsCatalog,
  });

  const { data: tokensData } = useQuery({
    queryKey: ['ponder', 'tokens'],
    queryFn: () =>
      ponderGql<{ tokens: { items: Token[] } }>(`{
        tokens(limit: 1000) {
          items { id universeAddress deployer tokenAdmin name symbol imageURL metadata context startingTick poolHook poolId pairedToken locker createdAt }
        }
      }`).then((d) => d.tokens.items),
    ...ponderQueryDefaults,
    enabled: needsCatalog,
  });

  const { data: swapsData } = useQuery({
    queryKey: ['ponder', 'swaps'],
    queryFn: () =>
      ponderGql<{ swaps: { items: Swap[] } }>(`{
        swaps(orderBy: "timestamp", orderDirection: "desc", limit: 1000) {
          items { id poolId sender amount0 amount1 sqrtPriceX96 liquidity tick timestamp blockNumber }
        }
      }`).then((d) => d.swaps.items),
    ...ponderQueryDefaults,
    enabled: needsCatalog,
  });

  const { data: holdersData } = useQuery({
    queryKey: ['ponder', 'tokenHolders'],
    queryFn: () =>
      ponderGql<{ tokenHolders: { items: TokenHolder[] } }>(`{
        tokenHolders(limit: 1000) {
          items { id tokenAddress holderAddress balance }
        }
      }`).then((d) => d.tokenHolders.items),
    ...ponderQueryDefaults,
    enabled: needsCatalog,
  });

  const ponderOnline = !!ponderUniverses;

  // ─── Admin-curated featured universes (hero billboard + activity ticker) ───
  const { featuredUniverseIds } = useFeaturedConfig();

  // ─── Merge: Firestore base + optional Ponder enrichment ───
  const universes = useMemo(() => {
    // Normalize Firestore docs into the shape UI cards expect
    const base = (firestoreUniverses || []).map((u: FirestoreUniverse) => ({
      id: u.id,
      name: u.name || u.description?.slice(0, 40) || '',
      description: u.description || '',
      imageURL: u.image_url || u.imageURL || '',
      portraitImageURL: u.portrait_image_url || '',
      creator: u.creator || '',
      tokenAddress: u.tokenAddress || null,
      governorAddress: u.governanceAddress || null,
      nodeCount: 0,
      createdAt: u.created_at?._seconds || 0,
    }));

    // Build lookup from Ponder data
    const ponderMap = new Map<string, Universe>();
    if (ponderUniverses) {
      ponderUniverses.forEach((u) => ponderMap.set(u.id.toLowerCase(), u));
    }

    const tokenMap = new Map<string, Token>();
    if (tokensData) {
      tokensData.forEach((t) => tokenMap.set(t.universeAddress.toLowerCase(), t));
    }

    const now = Date.now() / 1000;
    const dayAgo = now - 86400;
    const volumeMap = new Map<string, number>();
    if (swapsData) {
      swapsData.forEach((s) => {
        if (s.timestamp >= dayAgo) {
          const current = volumeMap.get(s.poolId) || 0;
          volumeMap.set(s.poolId, current + Math.abs(Number(s.amount0)));
        }
      });
    }

    const holderCountMap = new Map<string, number>();
    if (holdersData) {
      holdersData.forEach((h) => {
        const current = holderCountMap.get(h.tokenAddress.toLowerCase()) || 0;
        holderCountMap.set(h.tokenAddress.toLowerCase(), current + 1);
      });
    }

    // Enrich base with Ponder data where available
    const enriched = base.map((u) => {
      const ponder = ponderMap.get(u.id.toLowerCase());
      let tokenData = tokenMap.get(u.id.toLowerCase());
      // Fallback: if Ponder doesn't have the token but Firestore has a non-zero tokenAddress,
      // create a minimal tokenData so the universe shows in Token-Powered section
      if (
        !tokenData &&
        u.tokenAddress &&
        u.tokenAddress !== '0x0000000000000000000000000000000000000000'
      ) {
        tokenData = {
          id: u.tokenAddress,
          universeAddress: u.id,
          name: u.name,
          symbol: '',
          imageURL: u.imageURL,
        } as Token;
      }
      const poolId = tokenData?.poolId;
      const swapVolume = poolId ? volumeMap.get(poolId) || 0 : 0;
      const holderCount = tokenData ? holderCountMap.get(tokenData.id.toLowerCase()) || 0 : 0;
      return {
        ...u,
        // Override with Ponder fields when available
        name: ponder?.name || u.name,
        description: ponder?.description || u.description,
        imageURL: ponder?.imageURL || u.imageURL,
        nodeCount: ponder?.nodeCount || u.nodeCount,
        tokenData,
        swapVolume,
        holderCount,
      };
    });

    // Firestore is the authoritative set — Ponder only enriches universes that
    // already have a Firestore doc. Orphan on-chain universes (no Firestore
    // doc) are skipped so a private-universe flag can't be bypassed via Ponder.
    return enriched;
  }, [firestoreUniverses, ponderUniverses, tokensData, swapsData, holdersData]);

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <SearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} universes={universes} />

      {/* One-time onboarding popup after first login */}
      <GettingStartedPopup />

      {/* Phones have no sidebar, so the brand and sign-in sit in the page itself. */}
      <div className="flex items-center justify-between px-4 pt-4 md:hidden">
        <LoarLogo />
        <WalletConnectButton size="sm" />
      </div>

      <HomeComposer />

      <div className="mb-6 flex items-center justify-between gap-4 border-b border-border/60 px-4 md:px-12">
        <nav aria-label="Home sections" className="flex gap-6">
          {(
            [
              { label: 'Generations', search: {}, active: !showUniverses },
              {
                label: 'Universes',
                search: { tab: 'universes' as const },
                active: showUniverses,
              },
            ] as const
          ).map(({ label, search, active }) => (
            <Link
              key={label}
              to="/"
              search={search}
              resetScroll={false}
              aria-current={active ? 'page' : undefined}
              className={`-mb-px border-b-2 py-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                active
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
            </Link>
          ))}
        </nav>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSearchOpen(true)}
          aria-label="Search universes"
          className="gap-2 text-muted-foreground"
        >
          <Search className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">Search</span>
        </Button>
      </div>

      {!showUniverses ? (
        <div className="px-4 pb-12 md:px-12">
          <GenerationsFeed signedIn={isAuthenticated} />
        </div>
      ) : universesLoading || !sessionReady ? (
        <HeroSkeleton />
      ) : isVisitor ? (
        <div className="pb-12">
          <VisitorLanding universes={universes} featuredUniverseIds={featuredUniverseIds} />
        </div>
      ) : (
        /* Each row self-hides when it has no items (see HomeSections). */
        <div className="flex flex-col pb-12">
          {ponderOnline && <ActivityTicker featuredUniverseIds={featuredUniverseIds} />}
          <HeroBillboard universes={universes} featuredUniverseIds={featuredUniverseIds} />
          <ContinueWatchingRow />
          {/* A "Top 10" of three is a stub that repeats the browse grid. */}
          {universes.length >= TOP10_MIN_UNIVERSES && <Top10Strip universes={universes} />}
          <RecentEpisodes />
          <TrendingRow universes={universes} />
          <ForYouRow />
          {universes.length >= SECONDARY_RAILS_MIN_UNIVERSES && (
            <>
              <NewArrivalsRow universes={universes} />
              <TokenPoweredRow universes={universes} />
              <MostEpisodesRow universes={universes} />
            </>
          )}
          <AllUniversesRow universes={universes} />
        </div>
      )}
    </div>
  );
}
