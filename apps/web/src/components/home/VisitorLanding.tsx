/**
 * Signed-out homepage. Layout follows the "LOAR — Landing Page Redesign"
 * Stitch project: full-bleed still + prompt, three product rows, a feature
 * player with a side list, then a landscape mosaic of universes.
 *
 * Everything shown is live catalog data (universes, wiki entries, episodes).
 * Signed-in users get HeroBillboard and the content rails instead.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { SmartImage } from '@/components/SmartImage';
import { HomeEpisodeVideo } from '@/components/home/HomeEpisodeVideo';
import { PromptBar } from '@/components/home/PromptBar';
import {
  diversifyByUniverse,
  usePrefersReducedMotion,
  type FeedEpisode,
} from '@/components/home/HomeSections';
import type { EnrichedUniverse } from '@/components/home/types';
import { trpcClient } from '@/utils/trpc';

const HERO_COUNT = 3;

const wideArt = (u?: EnrichedUniverse) =>
  u?.imageURL || u?.portraitImageURL || u?.tokenData?.imageURL || undefined;

/** Descriptions often open with "<Name> is a…" — drop that, the title is right above. */
function logline(u: EnrichedUniverse): string {
  const text = u.description?.trim() ?? '';
  const lead = `${nameOf(u)} is `;
  if (!text.startsWith(lead)) return text;
  const rest = text.slice(lead.length);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

const nameOf = (u: EnrichedUniverse) => u.name || u.tokenData?.name || 'Untitled universe';

/** Universes with real art for the hero: admin-featured first, then by episodes. */
function pickHeroUniverses(
  universes: EnrichedUniverse[],
  featuredUniverseIds: string[] = []
): EnrichedUniverse[] {
  const rank = new Map(featuredUniverseIds.map((id, i) => [id.toLowerCase(), i]));
  const rankOf = (u: EnrichedUniverse) => rank.get(u.id.toLowerCase()) ?? rank.size;
  return universes
    .filter((u) => !!wideArt(u))
    .sort((a, b) => rankOf(a) - rankOf(b) || (b.nodeCount || 0) - (a.nodeCount || 0))
    .slice(0, HERO_COUNT);
}

export function VisitorLanding({
  universes,
  featuredUniverseIds,
}: {
  universes: EnrichedUniverse[];
  featuredUniverseIds?: string[];
}) {
  const heroes = useMemo(
    () => pickHeroUniverses(universes, featuredUniverseIds),
    [universes, featuredUniverseIds]
  );
  return (
    <>
      <LandingHero heroes={heroes} />
      <HowItWorks heroes={heroes} />
      <NowShowing heroes={heroes} />
      <UniverseMosaic universes={universes} heroes={heroes} />
    </>
  );
}

/* ── Hero ─────────────────────────────────── */

function LandingHero({ heroes }: { heroes: EnrichedUniverse[] }) {
  const [index, setIndex] = useState(0);
  const active = heroes[index] ?? heroes[0];

  return (
    // Always dark: the text sits on film stills whatever the site theme is.
    // The negative margin slides the still under the translucent header.
    <section className="dark relative isolate -mt-14 flex min-h-[calc(100svh-var(--mobile-nav-h))] flex-col justify-end overflow-hidden bg-background text-foreground md:min-h-[min(92svh,960px)]">
      {/* Phones: the still sits above the text. Wider screens: full bleed. */}
      <div className="absolute inset-x-0 top-0 -z-10 h-[52%] md:h-full">
        {active && (
          <SmartImage
            key={active.id}
            src={wideArt(active)}
            alt=""
            sizes="(min-width: 768px) 100vw, 200vw"
            priority
            resizeStorage
            className="h-full w-full motion-safe:animate-in motion-safe:fade-in motion-safe:duration-500"
          />
        )}
        <div
          aria-hidden
          className="absolute inset-0 bg-gradient-to-t from-background via-background/60 via-35% to-transparent to-70% md:via-background/35 md:via-45% md:to-80%"
        />
        <div
          aria-hidden
          className="absolute inset-0 hidden bg-gradient-to-r from-background/65 via-background/10 via-55% to-transparent md:block"
        />
      </div>

      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-8 px-4 pb-8 pt-28 md:px-12 md:pb-14 lg:flex-row lg:items-end lg:justify-between lg:gap-12">
        <div className="min-w-0 max-w-3xl">
          <h1 className="font-display text-[2.6rem] font-semibold leading-[1.02] tracking-[-0.025em] text-balance sm:text-6xl lg:text-7xl">
            Build a story world once.{' '}
            <span className="block text-primary">Make every episode with the same cast.</span>
          </h1>
          <p className="mb-6 mt-4 max-w-lg text-base leading-relaxed text-foreground/85 text-pretty md:mb-8 md:mt-6 md:text-lg">
            Describe a world and its characters, write a script, and LOAR makes the episodes with AI
            video, voice and music. Episode twelve has the same faces as episode one.
          </p>
          <PromptBar id="hero-world-prompt" />
        </div>

        {active && (
          <div className="shrink-0 lg:w-[336px]">
            <p className="mb-3 flex items-baseline justify-between gap-4 text-sm">
              <span className="min-w-0 truncate font-medium">{nameOf(active)}</span>
              <Link
                to="/universe/$id/watch"
                params={{ id: active.id }}
                className="inline-flex shrink-0 items-center gap-1.5 text-foreground/80 transition-colors hover:text-foreground"
              >
                <Play className="h-3 w-3 fill-current text-primary" aria-hidden />
                Watch
              </Link>
            </p>
            {heroes.length > 1 && (
              <div role="group" aria-label="Featured universes" className="flex gap-3">
                {heroes.map((u, i) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => setIndex(i)}
                    aria-label={`Show ${nameOf(u)}`}
                    aria-pressed={u.id === active.id}
                    className="relative aspect-video w-24 overflow-hidden rounded-lg opacity-65 ring-1 ring-white/20 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:opacity-100 aria-pressed:ring-2 aria-pressed:ring-primary lg:w-auto lg:flex-1"
                  >
                    <SmartImage
                      src={wideArt(u)}
                      alt=""
                      sizes="112px"
                      resizeStorage
                      className="h-full w-full"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/* ── How it works ─────────────────────────── */

interface Still {
  id: string;
  name: string;
  kind?: string;
  image?: string;
}

/** Illustrated wiki entries of one universe, newest first. */
function useWikiStills(universeId?: string) {
  const { data } = useQuery({
    queryKey: ['entities', 'landing', universeId],
    queryFn: () =>
      trpcClient.entities.list.query({ universeAddress: universeId as string, limit: 60 }),
    enabled: !!universeId,
    staleTime: 5 * 60_000,
    retry: false,
    meta: { silent: true },
  });
  return useMemo<Still[]>(
    () =>
      ((data?.entities ?? []) as Array<Record<string, any>>)
        .filter((e) => !!e.imageUrl)
        .map((e) => ({ id: e.id, name: e.name, kind: e.kind, image: e.imageUrl })),
    [data]
  );
}

const WIKI_KINDS = ['person', 'place', 'faction', 'technology', 'lore', 'thing', 'event'];
const KIND_LABEL: Record<string, string> = { person: 'Character', thing: 'Object' };
const kindLabel = (k = '') => KIND_LABEL[k] ?? k.charAt(0).toUpperCase() + k.slice(1);

function HowItWorks({ heroes }: { heroes: EnrichedUniverse[] }) {
  // A different universe per row, so the page shows range instead of one look.
  const at = (i: number) => (heroes.length ? heroes[i % heroes.length] : undefined);
  const [wikiU, storyU, voteU] = [at(0), at(1), at(2)];
  const wiki = useWikiStills(wikiU?.id);
  const story = useWikiStills(storyU?.id);
  const vote = useWikiStills(voteU?.id);

  const cover = (u?: EnrichedUniverse): Still => ({
    id: u?.id ?? 'cover',
    name: u ? nameOf(u) : '',
    image: wideArt(u),
  });
  const entries = WIKI_KINDS.flatMap((k) => wiki.find((e) => e.kind === k) ?? []).slice(0, 4);
  const scenes = story.filter((e) => e.kind === 'event').slice(0, 2);
  // Catalog unreachable or empty: show the steps as text, not blank frames.
  const hasArt = heroes.length > 0;
  const cast = vote.find((e) => e.kind === 'character') ?? cover(voteU);

  return (
    <section
      aria-labelledby="how-heading"
      className="mx-auto w-full max-w-[1440px] space-y-20 px-4 py-20 md:space-y-32 md:px-12 md:py-32"
    >
      <h2 id="how-heading" className="sr-only">
        How LOAR works
      </h2>
      <Step
        title="Describe it"
        body="Write a line or a whole treatment. LOAR drafts the characters, places, factions and lore, and keeps them in a wiki so the story stays consistent."
        link={
          <Link to="/wiki" className={STEP_LINK}>
            Explore the wiki
          </Link>
        }
        visual={hasArt && <WikiVisual entries={entries.length > 1 ? entries : [cover(wikiU)]} />}
      />
      <Step
        flip
        title="Generate it"
        body="Turn scenes into episodes with AI video, voice and music. When the story could go two ways, branch it and make both."
        link={
          <Link to="/create" className={STEP_LINK}>
            Open the studio
          </Link>
        }
        visual={hasArt && <BranchVisual root={cover(storyU)} scenes={scenes} />}
      />
      <Step
        title="Keep the cast"
        body="Characters, places and lore live in the universe, so every episode uses the same people in the same world. Post the series anywhere."
        link={
          <Link to="/discover" className={STEP_LINK}>
            Watch what people are making
          </Link>
        }
        visual={hasArt && <CastVisual still={cast} universe={voteU ? nameOf(voteU) : ''} />}
      />
    </section>
  );
}

const STEP_LINK =
  'mt-6 inline-flex text-sm font-medium text-primary underline decoration-primary/40 underline-offset-4 transition-colors hover:decoration-primary';

function Step({
  title,
  body,
  link,
  visual,
  flip = false,
}: {
  title: string;
  body: string;
  link: React.ReactNode;
  visual: React.ReactNode;
  flip?: boolean;
}) {
  return (
    <div className="grid items-center gap-8 lg:grid-cols-12 lg:gap-16">
      {visual && <div className={`lg:col-span-8 ${flip ? 'lg:order-2' : ''}`}>{visual}</div>}
      <div className={visual ? 'lg:col-span-4' : 'lg:col-span-12'}>
        <h3 className="font-display text-3xl font-semibold leading-tight tracking-[-0.02em] md:text-[2.75rem]">
          {title}
        </h3>
        <p className="mt-4 max-w-md text-base leading-relaxed text-foreground/75 text-pretty">
          {body}
        </p>
        {link}
      </div>
    </div>
  );
}

function StillImage({ still, className = '' }: { still: Still; className?: string }) {
  return (
    <SmartImage
      src={still.image}
      alt=""
      sizes="(min-width: 1024px) 45vw, 100vw"
      resizeStorage
      className={`h-full w-full ${className}`}
    />
  );
}

/** One large wiki entry over a row of smaller ones; each opens its page. */
function WikiVisual({ entries }: { entries: Still[] }) {
  const [lead, ...rest] = entries;
  const tile = (e: Still, large: boolean) => {
    const inner = (
      <>
        <div
          className={`relative overflow-hidden rounded-xl bg-muted ${large ? 'aspect-[2/1]' : 'aspect-[4/3]'}`}
        >
          <StillImage
            still={e}
            className="transition-transform duration-500 motion-safe:group-hover:scale-[1.03]"
          />
        </div>
        <p
          className={`mt-2.5 truncate font-display font-semibold ${large ? 'text-xl' : 'text-base'}`}
        >
          {e.name}
        </p>
        {e.kind && <p className="text-[13px] text-muted-foreground">{kindLabel(e.kind)}</p>}
      </>
    );
    return e.kind ? (
      <Link
        key={e.id}
        to="/wiki/entity/$id"
        params={{ id: e.id }}
        className="group block min-w-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {inner}
      </Link>
    ) : (
      <div key={e.id}>{inner}</div>
    );
  };
  if (!lead) return null;
  return (
    <div className="space-y-5">
      {tile(lead, true)}
      {rest.length > 0 && (
        <div className="grid grid-cols-3 gap-3 md:gap-5">{rest.map((e) => tile(e, false))}</div>
      )}
    </div>
  );
}

/** A scene that forks into two possible next scenes. Decorative. */
function BranchVisual({ root, scenes }: { root: Still; scenes: Still[] }) {
  const frame = (s: Still) => (
    <div className="relative aspect-video overflow-hidden rounded-xl bg-muted ring-1 ring-foreground/10">
      <StillImage still={s} />
      <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
      <span className="absolute inset-x-3 bottom-2.5 truncate text-[13px] font-medium text-white">
        {s.name}
      </span>
    </div>
  );
  if (scenes.length < 2) return <div aria-hidden>{frame(root)}</div>;
  return (
    <div
      aria-hidden
      className="grid grid-cols-[1fr_2.5rem_1fr] items-center md:grid-cols-[1.25fr_5rem_1fr]"
    >
      {frame(root)}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full text-primary">
        <path
          d="M0 50 C60 50 40 23 100 23 M0 50 C60 50 40 77 100 77"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="space-y-4 md:space-y-8">
        {scenes.map((s) => (
          <div key={s.id}>{frame(s)}</div>
        ))}
      </div>
    </div>
  );
}

/** A character from a real universe, captioned as recurring cast. Decorative. */
function CastVisual({ still, universe }: { still: Still; universe: string }) {
  return (
    <div
      aria-hidden
      className="relative aspect-[4/3] overflow-hidden rounded-xl bg-muted ring-1 ring-foreground/10 sm:aspect-video"
    >
      <StillImage still={still} />
      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/35 to-transparent" />
      <div className="absolute inset-x-5 bottom-5 flex flex-col gap-4 text-white sm:flex-row sm:items-end sm:justify-between md:inset-x-8 md:bottom-8">
        <div className="min-w-0">
          <p className="text-[13px] text-white/75">Recurring cast{universe && `, ${universe}`}</p>
          <p className="mt-1 font-display text-xl font-semibold leading-tight text-balance md:text-3xl">
            {still.name}
          </p>
        </div>
        <div className="flex shrink-0 gap-2 text-sm font-semibold">
          <span className="rounded-full bg-primary px-5 py-2 text-black">Ep. 1</span>
          <span className="rounded-full border border-white/40 px-5 py-2">Ep. 12</span>
        </div>
      </div>
    </div>
  );
}

/* ── Now showing ──────────────────────────── */

function NowShowing({ heroes }: { heroes: EnrichedUniverse[] }) {
  const reducedMotion = usePrefersReducedMotion();
  // Same query and cache entry as the members' New Episodes row.
  const { data } = useQuery<FeedEpisode[]>({
    queryKey: ['episodes', 'feed', 20],
    queryFn: () => trpcClient.episodes.feed.query({ limit: 20 }) as Promise<FeedEpisode[]>,
    staleTime: 60_000,
    retry: false,
    meta: { silent: true },
  });

  // Newest episode per universe; featured universes lead.
  const episodes = useMemo(() => {
    const featured = new Set(heroes.map((u) => u.id.toLowerCase()));
    const isFeatured = (e: FeedEpisode) => (featured.has(e.universeId?.toLowerCase()) ? 1 : 0);
    const playable = (data ?? []).filter((e) => !!e.videoUrl);
    const seen = new Set<string>();
    const firsts = diversifyByUniverse(playable).filter((e) => {
      const key = e.universeId?.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return firsts.sort((a, b) => isFeatured(b) - isFeatured(a)).slice(0, 5);
  }, [data, heroes]);

  const [lead, ...rest] = episodes;
  if (!lead?.videoUrl) return null;

  return (
    <section className="mx-auto w-full max-w-[1440px] px-4 pb-20 md:px-12 md:pb-32">
      <h2 className="mb-6 font-display text-3xl font-semibold tracking-[-0.02em] md:mb-8 md:text-[2.75rem]">
        Now showing
      </h2>
      <div className="grid gap-6 lg:grid-cols-12 lg:gap-10">
        <Link
          to="/episode/$id"
          params={{ id: lead.id }}
          className={`group relative block aspect-video self-start overflow-hidden rounded-xl bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${rest.length ? 'lg:col-span-8' : 'lg:col-span-12'}`}
        >
          <HomeEpisodeVideo
            videoUrl={lead.videoUrl}
            thumbnailUrl={lead.thumbnailUrl || lead.universe.imageURL}
            autoPlay={!reducedMotion}
            hoverPlay={false}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
          <div className="absolute inset-x-5 bottom-5 flex items-end justify-between gap-4 text-white md:inset-x-8 md:bottom-7">
            <h3 className="min-w-0 font-display text-xl font-semibold leading-tight md:text-3xl">
              {lead.title}
            </h3>
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-primary text-black">
              <Play className="ml-0.5 h-5 w-5 fill-current" aria-hidden />
            </span>
          </div>
        </Link>
        {rest.length > 0 && (
          <ul className="flex flex-col justify-between gap-4 lg:col-span-4">
            {rest.map((ep) => (
              <li key={ep.id}>
                <Link
                  to="/episode/$id"
                  params={{ id: ep.id }}
                  className="group flex items-center gap-4 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <div className="relative aspect-video w-36 shrink-0 overflow-hidden rounded-lg bg-muted lg:w-40">
                    <SmartImage
                      src={ep.thumbnailUrl || ep.universe.imageURL}
                      alt=""
                      sizes="160px"
                      resizeStorage
                      className="h-full w-full"
                    />
                  </div>
                  <div className="min-w-0">
                    <h3 className="line-clamp-2 font-medium leading-snug transition-colors group-hover:text-primary">
                      {ep.title}
                    </h3>
                    {!ep.title.startsWith(ep.universe.name) && (
                      <p className="mt-1 truncate text-sm text-muted-foreground">
                        {ep.universe.name}
                      </p>
                    )}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/* ── Universes ────────────────────────────── */

/** Column spans (of 12) for a full mosaic: 2 + 3 + 2 + 3 tiles. */
const MOSAIC_SPANS = [7, 5, 4, 4, 4, 5, 7, 4, 4, 4] as const;
const SPAN_CLASS = { 4: 'lg:col-span-4', 5: 'lg:col-span-5', 7: 'lg:col-span-7' } as const;

function UniverseMosaic({
  universes,
  heroes,
}: {
  universes: EnrichedUniverse[];
  heroes: EnrichedUniverse[];
}) {
  const shown = useMemo(() => {
    const inHero = new Set(heroes.map((u) => u.id));
    // Art first, then ones the hero hasn't already shown, then newest.
    return [...universes]
      .sort(
        (a, b) =>
          Number(!!wideArt(b)) - Number(!!wideArt(a)) ||
          Number(inHero.has(a.id)) - Number(inHero.has(b.id)) ||
          (b.createdAt || 0) - (a.createdAt || 0)
      )
      .slice(0, MOSAIC_SPANS.length);
  }, [universes, heroes]);

  if (shown.length === 0) return null;
  const full = shown.length === MOSAIC_SPANS.length;

  return (
    <section id="browse" className="mx-auto w-full max-w-[1440px] scroll-mt-20 px-4 md:px-12">
      <div className="mb-6 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 md:mb-8">
        <h2 className="font-display text-3xl font-semibold tracking-[-0.02em] md:text-[2.75rem]">
          Step into a universe
        </h2>
        <Link
          to="/discover"
          className="text-sm font-medium text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
        >
          {universes.length > shown.length ? `Browse all ${universes.length}` : 'Browse all'}
        </Link>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 md:gap-5 lg:grid-cols-12">
        {shown.map((u, i) => (
          <Link
            key={u.id}
            to="/universe/$id/watch"
            params={{ id: u.id }}
            className={`group relative block aspect-video overflow-hidden rounded-xl bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:aspect-auto lg:h-[clamp(240px,24vw,360px)] ${SPAN_CLASS[full ? MOSAIC_SPANS[i] : 4]} ${i >= 6 ? 'max-sm:hidden' : ''}`}
          >
            <SmartImage
              src={wideArt(u)}
              alt=""
              sizes="(min-width: 1024px) 50vw, (min-width: 640px) 50vw, 100vw"
              resizeStorage
              className="h-full w-full transition-transform duration-500 motion-safe:group-hover:scale-[1.03]"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
            <div className="absolute inset-x-4 bottom-4 text-white md:inset-x-6 md:bottom-5">
              <h3 className="font-display text-xl font-semibold leading-tight text-balance md:text-2xl">
                {nameOf(u)}
              </h3>
              {u.description && (
                <p className="mt-1 line-clamp-1 max-w-prose text-sm text-white/80">{logline(u)}</p>
              )}
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
