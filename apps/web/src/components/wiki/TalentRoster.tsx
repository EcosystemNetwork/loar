/**
 * Roster browser: the People tab of a universe whose people are bookable
 * creators. Filters live in the URL so a view can be shared and survives
 * going into a creator and back.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SmartImage } from '@/components/SmartImage';
import { cn } from '@/lib/utils';
import { WikiGridSkeleton } from './WikiGridSkeleton';
import {
  LOOKS,
  countBy,
  filterRoster,
  formatDollars,
  sortRoster,
  type LookId,
  type RosterEntry,
  type RosterSort,
} from './roster';
import { ShortlistButton, ShortlistTray } from './Shortlist';

export function RosterCard({
  entry,
  universeAddress,
  look = 'real',
}: {
  entry: RosterEntry;
  universeAddress: string;
  look?: LookId;
}) {
  const { entity } = entry;
  return (
    <article className="group relative overflow-hidden rounded-xl border bg-card transition-colors hover:border-primary/40">
      <Link
        to="/wiki/entity/$id"
        params={{ id: entity.id }}
        className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div className="relative aspect-[4/5] overflow-hidden bg-muted">
          <SmartImage
            src={entry.looks[look] ?? entity.imageUrl}
            resizeStorage
            sizes="(min-width: 1280px) 240px, (min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
            alt={entity.name}
            className="absolute inset-0 h-full w-full transition-transform duration-500 group-hover:scale-[1.03] [&_img]:object-top"
          />
        </div>
        <div className="space-y-1 p-3">
          <h3 className="truncate font-semibold">{entity.name}</h3>
          <p className="truncate text-xs font-medium text-primary">{entry.niche}</p>
          <p className="truncate text-xs text-muted-foreground">{entry.platforms.join(' · ')}</p>
          {entry.from !== null && (
            <p className="pt-1 text-sm">
              <span className="text-muted-foreground">from </span>
              <span className="font-semibold tabular-nums">{formatDollars(entry.from)}</span>
            </p>
          )}
        </div>
      </Link>
      <div className="absolute right-2 top-2">
        <ShortlistButton
          universeAddress={universeAddress}
          id={entity.id}
          name={entity.name}
          compact
        />
      </div>
    </article>
  );
}

const selectClass =
  'h-10 min-w-0 rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const pill = (on: boolean) =>
  cn(
    'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    on
      ? 'border-primary bg-primary/15 text-primary'
      : 'text-muted-foreground hover:border-primary/40 hover:text-foreground'
  );

export function TalentRoster({
  universeAddress,
  entries,
  isLoading,
  error,
}: {
  universeAddress: string;
  entries: RosterEntry[];
  isLoading: boolean;
  error: Error | null;
}) {
  const search = useSearch({ from: '/wiki/' });
  const navigate = useNavigate();
  const { category, platform, max } = search;
  const look = LOOKS.find((l) => l.id === search.look)?.id ?? 'real';
  const sort: RosterSort =
    search.sort === 'price-asc' || search.sort === 'price-desc' ? search.sort : 'name';

  type Patch = Partial<typeof search>;
  const patch = (p: Patch) =>
    navigate({
      to: '/wiki',
      search: (prev: Patch) => ({ ...prev, ...p }),
      replace: true,
      resetScroll: false,
    });

  // Typing filters at once; the URL catches up when typing pauses.
  const [q, setQ] = useState(search.q ?? '');
  useEffect(() => {
    if (q === (search.q ?? '')) return;
    const t = setTimeout(() => patch({ q: q || undefined }), 300);
    return () => clearTimeout(t);
    // Only typing schedules a write; `patch` is recreated every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const categories = useMemo(() => countBy(entries, (e) => e.category), [entries]);
  const platforms = useMemo(() => countBy(entries, (e) => e.platforms), [entries]);
  const prices = useMemo(
    () => [...new Set(entries.flatMap((e) => e.from ?? []))].sort((a, b) => a - b),
    [entries]
  );
  const shown = useMemo(
    () => sortRoster(filterRoster(entries, { q, category, platform, max }), sort),
    [entries, q, category, platform, max, sort]
  );
  const filtered = !!(q || category || platform || max !== undefined);
  const reset = () => {
    setQ('');
    patch({ q: undefined, category: undefined, platform: undefined, max: undefined });
  };

  if (isLoading) return <WikiGridSkeleton count={8} aspect="video" />;
  if (error) return <p className="py-12 text-center text-sm text-red-500">{error.message}</p>;

  return (
    <div className="space-y-5">
      <div
        className="flex gap-2 overflow-x-auto pb-1 lg:flex-wrap"
        role="group"
        aria-label="Category"
      >
        <button
          type="button"
          className={pill(!category)}
          aria-pressed={!category}
          onClick={() => patch({ category: undefined })}
        >
          Everyone <span className="text-xs tabular-nums opacity-70">{entries.length}</span>
        </button>
        {categories.map((c) => (
          <button
            key={c.name}
            type="button"
            className={pill(category === c.name)}
            aria-pressed={category === c.name}
            onClick={() => patch({ category: category === c.name ? undefined : c.name })}
          >
            {c.name} <span className="text-xs tabular-nums opacity-70">{c.count}</span>
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <div className="relative col-span-2 sm:w-64">
          <Search
            className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name, niche or city"
            aria-label="Search creators"
            className="h-10 pl-9"
          />
        </div>
        <select
          aria-label="Platform"
          className={selectClass}
          value={platform ?? ''}
          onChange={(e) => patch({ platform: e.target.value || undefined })}
        >
          <option value="">Any platform</option>
          {platforms.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name} ({p.count})
            </option>
          ))}
        </select>
        <select
          aria-label="Budget per video"
          className={selectClass}
          value={max ?? ''}
          onChange={(e) => patch({ max: e.target.value ? Number(e.target.value) : undefined })}
        >
          <option value="">Any budget</option>
          {prices.map((p) => (
            <option key={p} value={p}>
              Up to {formatDollars(p)} a video
            </option>
          ))}
        </select>
        <select
          aria-label="Sort"
          className={selectClass}
          value={sort}
          onChange={(e) => patch({ sort: e.target.value === 'name' ? undefined : e.target.value })}
        >
          <option value="name">Name A–Z</option>
          <option value="price-asc">Price, low to high</option>
          <option value="price-desc">Price, high to low</option>
        </select>
        <select
          aria-label="Art style"
          className={cn(selectClass, 'sm:hidden')}
          value={look}
          onChange={(e) => patch({ look: e.target.value === 'real' ? undefined : e.target.value })}
        >
          {LOOKS.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
        <div
          className="hidden rounded-md border p-1 sm:ml-auto sm:flex"
          role="group"
          aria-label="Art style"
        >
          {LOOKS.map((l) => (
            <button
              key={l.id}
              type="button"
              aria-pressed={look === l.id}
              onClick={() => patch({ look: l.id === 'real' ? undefined : l.id })}
              className={cn(
                'rounded px-2.5 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                look === l.id
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {l.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
        <p aria-live="polite">
          {shown.length} {shown.length === 1 ? 'creator' : 'creators'}
          {filtered && (
            <button type="button" onClick={reset} className="ml-3 text-primary hover:underline">
              Clear filters
            </button>
          )}
        </p>
        <Button asChild size="sm" variant="outline">
          <Link
            to="/create/$kind"
            params={{ kind: 'person' }}
            search={{ universe: universeAddress }}
          >
            <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
            New
          </Link>
        </Button>
      </div>

      {shown.length === 0 ? (
        <p className="rounded-xl border border-dashed py-16 text-center text-muted-foreground">
          No creator matches all of these filters.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
          {shown.map((e) => (
            <RosterCard key={e.entity.id} entry={e} universeAddress={universeAddress} look={look} />
          ))}
        </div>
      )}
      <ShortlistTray spacer universeAddress={universeAddress} entries={entries} />
    </div>
  );
}
