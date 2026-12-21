/** Front page for roster universes: who is on the books, by category, instead of the generic archive. */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SmartImage } from '@/components/SmartImage';
import { UserText } from '@/components/user-text';
import { cn } from '@/lib/utils';
import { localDayNumber, pickFeatured, recentlyAdded } from './frontPage';
import { LOOKS, countBy, formatDollars, type LookId, type RosterEntry } from './roster';
import { RosterCard } from './TalentRoster';
import { ShortlistButton, ShortlistTray } from './Shortlist';

export function AgencyFront({
  universeAddress,
  description,
  entries,
  isLoading,
}: {
  universeAddress: string;
  description?: string;
  entries: RosterEntry[];
  isLoading: boolean;
}) {
  if (isLoading || entries.length === 0) {
    return (
      <div className="space-y-8" aria-busy={isLoading}>
        <Skeleton className="h-[420px] rounded-2xl" />
        <Skeleton className="h-40 rounded-2xl" />
      </div>
    );
  }
  const people = entries.map((e) => e.entity);
  const featuredId = pickFeatured(people, localDayNumber())?.id;
  const featured = entries.find((e) => e.entity.id === featuredId) ?? entries[0];
  const recentIds = recentlyAdded(people, 5, featured.entity.id).map((e) => e.id);
  const recent = recentIds.flatMap((id) => entries.find((e) => e.entity.id === id) ?? []);
  const categories = countBy(entries, (e) => e.category);
  const prices = entries.flatMap((e) => e.from ?? []);
  const stats = [
    [String(entries.length), 'creators'],
    [String(categories.length), 'categories'],
    [String(countBy(entries, (e) => e.platforms).length), 'platforms'],
    ...(prices.length ? [[formatDollars(Math.min(...prices)), 'videos from']] : []),
  ];

  return (
    <div className="space-y-14">
      <section className="grid gap-8 lg:grid-cols-[1fr_1.1fr] lg:items-center">
        <div>
          <h2 className="font-lore text-4xl font-semibold leading-tight tracking-tight">
            Find the right creator for the brief
          </h2>
          {description && (
            <p className="mt-4 max-w-prose leading-relaxed text-muted-foreground">
              <UserText>{description}</UserText>
            </p>
          )}
          <dl className="mt-7 flex flex-wrap gap-x-9 gap-y-4">
            {stats.map(([value, label]) => (
              <div key={label} className="flex flex-col-reverse">
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="font-lore text-3xl font-semibold tabular-nums text-primary">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          <Button asChild size="lg" className="mt-8">
            <Link to="/wiki" search={{ universe: universeAddress, tab: 'person' }}>
              Browse the roster
              <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        </div>
        <Spotlight entry={featured} universeAddress={universeAddress} />
      </section>

      <section aria-labelledby="agency-categories">
        <h2 id="agency-categories" className="font-lore text-2xl font-semibold">
          Browse by category
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {categories.map((c) => (
            <CategoryTile
              key={c.name}
              name={c.name}
              universeAddress={universeAddress}
              members={entries.filter((e) => e.category === c.name)}
            />
          ))}
        </div>
      </section>

      <section aria-labelledby="agency-recent">
        <h2 id="agency-recent" className="font-lore text-2xl font-semibold">
          Newest on the roster
        </h2>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5">
          {recent.map((e) => (
            <RosterCard key={e.entity.id} entry={e} universeAddress={universeAddress} />
          ))}
        </div>
      </section>
      <ShortlistTray spacer universeAddress={universeAddress} entries={entries} />
    </div>
  );
}

function Spotlight({ entry, universeAddress }: { entry: RosterEntry; universeAddress: string }) {
  const [look, setLook] = useState<LookId>('real');
  const { entity } = entry;
  return (
    <article className="grid overflow-hidden rounded-2xl border bg-card sm:grid-cols-[1.2fr_1fr]">
      <div className="relative aspect-[4/5] bg-muted sm:aspect-auto sm:min-h-[440px]">
        <SmartImage
          src={entry.looks[look] ?? entity.imageUrl}
          resizeStorage
          sizes="(min-width: 1024px) 350px, (min-width: 640px) 55vw, 100vw"
          alt={entity.name}
          priority
          className="absolute inset-0 h-full w-full [&_img]:object-top"
        />
      </div>
      <div className="flex flex-col gap-4 p-5">
        <div>
          <p className="text-sm text-muted-foreground">Today's spotlight</p>
          <h3 className="mt-1 font-lore text-2xl font-semibold leading-tight">{entity.name}</h3>
          <p className="mt-1 text-sm font-medium text-primary">{entry.niche}</p>
        </div>
        <p className="line-clamp-5 text-sm leading-relaxed text-muted-foreground">
          <UserText>{entity.description}</UserText>
        </p>
        <div className="grid grid-cols-4 gap-2" role="group" aria-label="Art style">
          {LOOKS.filter((l) => entry.looks[l.id]).map((l) => (
            <button
              key={l.id}
              type="button"
              aria-pressed={look === l.id}
              aria-label={l.label}
              title={l.label}
              onClick={() => setLook(l.id)}
              className={cn(
                'relative aspect-square overflow-hidden rounded-md border-2 bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                look === l.id ? 'border-primary' : 'border-transparent opacity-70 hover:opacity-100'
              )}
            >
              <SmartImage
                src={entry.looks[l.id]}
                resizeStorage
                sizes="64px"
                alt=""
                className="absolute inset-0 h-full w-full [&_img]:object-top"
              />
            </button>
          ))}
        </div>
        <dl className="mt-auto space-y-1.5 text-sm">
          {entry.from !== null && (
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Videos from</dt>
              <dd className="font-semibold tabular-nums">{formatDollars(entry.from)}</dd>
            </div>
          )}
          {entry.home && (
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Based in</dt>
              <dd className="text-right">{entry.home}</dd>
            </div>
          )}
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm">
            <Link to="/wiki/entity/$id" params={{ id: entity.id }}>
              View profile
            </Link>
          </Button>
          <ShortlistButton universeAddress={universeAddress} id={entity.id} name={entity.name} />
        </div>
      </div>
    </article>
  );
}

function CategoryTile({
  name,
  members,
  universeAddress,
}: {
  name: string;
  members: RosterEntry[];
  universeAddress: string;
}) {
  return (
    <Link
      to="/wiki"
      search={{ universe: universeAddress, tab: 'person', category: name }}
      className="group flex items-center gap-4 rounded-xl border bg-card/60 p-3 transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* One face per tile: portraits are stored full size, so each extra one is a quarter megabyte. */}
      <span className="relative block h-16 w-14 shrink-0 overflow-hidden rounded-lg bg-muted">
        <SmartImage
          src={members[0]?.entity.imageUrl}
          resizeStorage
          sizes="56px"
          alt=""
          className="absolute inset-0 h-full w-full [&_img]:object-top"
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate font-semibold">{name}</span>
          <span className="text-sm tabular-nums text-muted-foreground">{members.length}</span>
        </span>
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {members.map((e) => e.niche).join(', ')}
        </span>
      </span>
    </Link>
  );
}
