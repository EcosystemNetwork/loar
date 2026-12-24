/**
 * Market — Mobile-first discovery hub
 *
 * Browse all listings across the LOAR ecosystem:
 * trending, categories, search, universe storefronts.
 */
import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import {
  Search,
  Sparkles,
  Film,
  Users,
  Package,
  Crown,
  Gavel,
  ShoppingBag,
  Megaphone,
  FileText,
  SlidersHorizontal,
  Store,
  Plus,
  ArrowRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FilterBar, FilterGroup, FilterPill } from '@/components/ui/filter-pill';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useListingsBrowse } from '@/hooks/useListings';
import { useTrending, usePlatformStats } from '@/hooks/useRevenue';
import { useWalletAuth } from '@/lib/wallet-auth';
import { WikiGridSkeleton } from '@/components/wiki/WikiGridSkeleton';
import { SmartImage } from '@/components/SmartImage';
import { ListingPrice } from '@/components/Price';

export const Route = createFileRoute('/market')({
  component: MarketPage,
});

const PRODUCT_TYPE_LABELS: Record<string, { label: string; icon: React.ReactNode }> = {
  ALL: { label: 'All', icon: <Sparkles className="w-4 h-4" /> },
  EPISODE_NFT: { label: 'Episodes', icon: <Film className="w-4 h-4" /> },
  CHARACTER_NFT: { label: 'Characters', icon: <Users className="w-4 h-4" /> },
  ARTIFACT: { label: 'Artifacts', icon: <Package className="w-4 h-4" /> },
  SUBSCRIPTION_TIER: { label: 'Subscriptions', icon: <Crown className="w-4 h-4" /> },
  CANON_LICENSE: { label: 'Canon', icon: <Gavel className="w-4 h-4" /> },
  MERCH: { label: 'Merch', icon: <ShoppingBag className="w-4 h-4" /> },
  SPONSORED_SLOT: { label: 'Ads', icon: <Megaphone className="w-4 h-4" /> },
  IP_LICENSE: { label: 'Licenses', icon: <FileText className="w-4 h-4" /> },
};

const RIGHTS_LABELS: Record<string, string> = {
  all: 'All Rights',
  original: 'Creator-Owned',
  licensed: 'Rights-Cleared',
  fan: 'Fan Works',
};

function MarketPage() {
  const { isAuthenticated } = useWalletAuth();
  const [search, setSearch] = useState('');
  const [productType, setProductType] = useState('ALL');
  const [rightsLane, setRightsLane] = useState('all');
  const [sortBy, setSortBy] = useState<'newest' | 'price_asc' | 'price_desc' | 'popular'>('newest');

  const { data: stats } = usePlatformStats();
  const { data: trending } = useTrending(6);

  const { data: listingsData, isLoading } = useListingsBrowse({
    productType: productType !== 'ALL' ? (productType as any) : undefined,
    rightsLane: rightsLane !== 'all' ? (rightsLane as any) : undefined,
    search: search || undefined,
    sortBy,
  });

  const listings = listingsData?.listings ?? [];

  const statChips = [
    { label: 'universes', value: stats?.universeCount ?? 0 },
    { label: 'mints', value: stats?.totalMints ?? 0 },
  ];

  return (
    <div className="min-h-screen bg-background pb-bottom-nav md:pb-12">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        {/* Page header */}
        <header className="flex flex-col gap-4 pt-8 pb-6 sm:flex-row sm:items-end sm:justify-between sm:pt-12">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.25em] text-primary mb-2">
              Marketplace
            </p>
            <h1 className="font-display text-3xl sm:text-5xl font-semibold tracking-[-0.02em] leading-[1.05]">
              Market
            </h1>
            <div className="mt-3 flex flex-wrap gap-2">
              {statChips.map((c) => (
                <span
                  key={c.label}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/60 px-3 py-1 text-xs text-muted-foreground"
                >
                  <span className="font-semibold text-foreground tabular-nums">
                    {c.value.toLocaleString()}
                  </span>
                  {c.label}
                </span>
              ))}
            </div>
          </div>
          {isAuthenticated && (
            <Button asChild className="rounded-full gap-1.5 self-start sm:self-auto">
              <Link to="/sell">
                <Plus className="w-4 h-4" />
                Sell
              </Link>
            </Button>
          )}
        </header>

        {/* Toolbar — one row, shared left edge */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              placeholder="Search listings…"
              aria-label="Search listings"
              className="h-11 rounded-full bg-card/70 pl-11"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <Select value={rightsLane} onValueChange={setRightsLane}>
              <SelectTrigger
                aria-label="Rights"
                className="h-11 flex-1 gap-2 rounded-full bg-card/70 px-4 text-[13px] sm:w-44 sm:flex-none [&>span]:flex-1 [&>span]:text-left"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(RIGHTS_LABELS).map(([v, l]) => (
                  <SelectItem key={v} value={v}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={sortBy} onValueChange={(v) => setSortBy(v as any)}>
              <SelectTrigger
                aria-label="Sort"
                className="h-11 flex-1 rounded-full bg-card/70 px-4 text-[13px] sm:w-44 sm:flex-none [&>span]:text-left"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newest">Newest</SelectItem>
                <SelectItem value="popular">Most Popular</SelectItem>
                <SelectItem value="price_asc">Price: Low → High</SelectItem>
                <SelectItem value="price_desc">Price: High → Low</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Category pills */}
        <FilterBar className="mt-4 mb-8">
          <FilterGroup label="Category">
            {Object.entries(PRODUCT_TYPE_LABELS).map(([type, { label, icon }]) => (
              <FilterPill
                key={type}
                active={productType === type}
                onClick={() => setProductType(type)}
              >
                {icon}
                {label}
              </FilterPill>
            ))}
          </FilterGroup>
        </FilterBar>

        {/* Trending universes */}
        {!search && productType === 'ALL' && ((trending as any)?.universes?.length ?? 0) > 0 && (
          <section className="mb-10">
            <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight mb-4">
              Trending storefronts
            </h2>
            <div className="flex gap-4 overflow-x-auto scrollbar-none -mx-4 sm:-mx-6 px-4 sm:px-6">
              {((trending as any)?.universes ?? []).slice(0, 6).map((u: any) => (
                <Link
                  key={u.id}
                  to="/shop/$universeId"
                  params={{ universeId: u.id }}
                  className="group shrink-0 w-32"
                >
                  <div className="w-32 h-32 rounded-xl bg-card ring-1 ring-border flex items-center justify-center overflow-hidden mb-2 transition-all group-hover:ring-primary/50">
                    {u.thumbnailUrl ? (
                      <SmartImage
                        src={u.thumbnailUrl}
                        alt={u.name}
                        sizes="128px"
                        className="w-full h-full"
                      />
                    ) : (
                      <Store className="w-8 h-8 text-muted-foreground" />
                    )}
                  </div>
                  <p className="text-sm font-medium truncate group-hover:text-primary transition-colors">
                    {u.name}
                  </p>
                  <p className="text-xs text-muted-foreground">{u.views ?? 0} views</p>
                </Link>
              ))}
            </div>
          </section>
        )}

        {/* Listings grid */}
        <section>
          <div className="flex items-baseline justify-between mb-4">
            <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight">
              {productType === 'ALL' ? 'All listings' : PRODUCT_TYPE_LABELS[productType]?.label}
            </h2>
            <span className="text-xs text-muted-foreground tabular-nums">
              {listings.length} {listings.length === 1 ? 'item' : 'items'}
            </span>
          </div>

          {isLoading ? (
            <WikiGridSkeleton count={8} aspect="square" />
          ) : listings.length === 0 ? (
            <div className="flex flex-col items-center rounded-2xl border border-dashed border-border bg-card/30 px-6 py-16 text-center">
              <span className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-primary/20">
                <Package className="w-6 h-6 text-primary" />
              </span>
              <h3 className="font-display text-2xl font-semibold">Nothing here yet</h3>
              <p className="mt-2 max-w-sm text-sm text-muted-foreground">
                {search || productType !== 'ALL' || rightsLane !== 'all'
                  ? 'No listings match these filters. Try a different category or clear your search.'
                  : 'Be the first to list a character, episode or artifact from your universe.'}
              </p>
              {isAuthenticated ? (
                <Button asChild className="mt-6 rounded-full">
                  <Link to="/sell/new">
                    <Plus className="w-4 h-4 mr-1.5" />
                    Create a listing
                  </Link>
                </Button>
              ) : (
                <Button asChild variant="outline" className="mt-6 rounded-full">
                  <Link to="/discover">
                    Browse universes
                    <ArrowRight className="w-4 h-4 ml-1.5" />
                  </Link>
                </Button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {listings.map((listing: any) => (
                <ListingCard key={listing.id} listing={listing} />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function ListingCard({ listing }: { listing: any }) {
  const typeInfo = PRODUCT_TYPE_LABELS[listing.productType] ?? PRODUCT_TYPE_LABELS.ALL;

  return (
    <Link
      to="/product/$id"
      params={{ id: listing.id }}
      className="group block overflow-hidden rounded-xl border border-border bg-card transition-all duration-200 hover:border-primary/50 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <div className="aspect-square bg-muted flex items-center justify-center relative overflow-hidden">
        {listing.thumbnailUrl ? (
          <SmartImage
            src={listing.thumbnailUrl}
            alt={listing.title}
            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
            className="w-full h-full transition-transform duration-500 group-hover:scale-[1.04]"
          />
        ) : (
          <div className="text-muted-foreground opacity-30 [&_svg]:size-8">{typeInfo.icon}</div>
        )}
        <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-md border border-white/15 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur-sm [&_svg]:size-3">
          {typeInfo.icon}
          {typeInfo.label}
        </span>
      </div>
      <div className="p-3">
        <p className="text-sm font-medium truncate group-hover:text-primary transition-colors">
          {listing.title}
        </p>
        <div className="flex items-end justify-between mt-2">
          <ListingPrice
            amount={listing.price}
            currency={listing.currency}
            className="text-base font-semibold tabular-nums text-foreground"
          />
          {listing.sold > 0 && (
            <span className="text-xs text-muted-foreground">{listing.sold} sold</span>
          )}
        </div>
      </div>
    </Link>
  );
}
