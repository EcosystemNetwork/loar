/**
 * Universe Watch Page — Public consumer title page.
 *
 * Netflix-style: hero art + synopsis + episode rail + character grid +
 * wiki link. The producer/editor canvas lives at /universe/$id; this
 * route is the front-door for viewers and fans.
 */

import { createFileRoute, Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { UniverseUnavailable } from '@/components/UniverseUnavailable';
import { useMemo, useRef, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { trpcClient } from '@/utils/trpc';
import { normalizeUniverseId } from '@/lib/utils';
import { resolveIpfsUrlPreferred } from '@/utils/ipfs-url';
import { SmartImage } from '@/components/SmartImage';
import { useIsUniverseAdmin } from '@/hooks/useIsUniverseAdmin';
import { UniverseProfileEditor } from '@/components/UniverseProfileEditor';
import { universeShareUrl } from '@/lib/share-url';
import {
  buildWatchEpisodes,
  railOrder,
  startEpisode,
  type WatchRailItem,
} from '@/lib/watch-episodes';
import {
  Play,
  ChevronLeft,
  ChevronRight,
  Wand2,
  Film,
  Users,
  BookOpen,
  Share2,
  Info,
  Pencil,
  Loader2,
  CheckCircle2,
} from 'lucide-react';

export const Route = createFileRoute('/universe/$id/watch')({
  component: WatchPage,
});

function WatchPage() {
  const { id } = useParams({ from: '/universe/$id/watch' });
  // Canonical id: lowercased for EVM `0x…` addresses, verbatim for Solana
  // base58 PDAs (lowercasing those breaks every lookup and internal link).
  const idLower = normalizeUniverseId(id);
  const navigate = useNavigate();

  // Firestore universe (authoritative metadata)
  const { data: universe, isLoading: universeLoading } = useQuery({
    queryKey: ['universe', 'watch', idLower],
    queryFn: () =>
      trpcClient.universes.get.query({ id: idLower }).then((r: any) => (r?.data ?? r) as any),
    // A 404 (missing or private) renders <UniverseUnavailable/>; no toast/retries.
    meta: { silent: true },
    retry: false,
  });

  // Timeline clips, for the ones no episode includes yet.
  const { data: offChainNodes } = useQuery({
    queryKey: ['universe', 'watch', 'off-chain-nodes', idLower],
    queryFn: () =>
      trpcClient.offChainNodes.list.query({ universeId: idLower }) as Promise<{
        nodes: Array<{
          id: string;
          universeId: string;
          nodeId: number;
          creator?: string;
          previousNodeId?: number;
          videoUrl?: string;
          plot?: string;
          title?: string;
          createdAt?: any;
        }>;
        total: number;
      }>,
    enabled: !universeLoading,
    staleTime: 15_000,
  });

  // Curated episodes (titles, descriptions, canon status).
  const { data: fsEpisodes, isFetched: episodesFetched } = useQuery({
    queryKey: ['universe', 'watch', 'fs-episodes', idLower],
    queryFn: () =>
      trpcClient.episodes.list.query({ universeId: idLower, limit: 50 }) as Promise<
        Array<{
          id: string;
          title?: string;
          description?: string;
          isCanon?: boolean;
          clips?: Array<{ nodeId?: string; videoUrl?: string; label?: string }>;
          clipCount?: number;
          thumbnailUrl?: string | null;
          sourceNodeId?: string;
          sourceNodeIds?: string[];
          sourceCreator?: string | null;
          style?: 'realistic' | 'animated';
          episodeNumber?: number;
        }>
      >,
    staleTime: 15_000,
  });

  // Admin check so managers can pivot to the editor from here
  const admin = useIsUniverseAdmin(idLower as `0x${string}`);
  const [profileEditorOpen, setProfileEditorOpen] = useState(false);

  const episodes = useMemo(
    () =>
      buildWatchEpisodes({
        universeId: idLower,
        fsEpisodes,
        offChainNodes: offChainNodes?.nodes,
      }),
    [offChainNodes, fsEpisodes, idLower]
  );

  if (universeLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!universe) {
    return <UniverseUnavailable />;
  }

  const title = universe.name || `Universe ${idLower.slice(0, 8)}`;
  const description = universe.description || '';
  const cover = universe.image_url || universe.imageURL;
  const episodeCount = Math.max(fsEpisodes?.length ?? 0, episodes.length);
  const firstEpisode = startEpisode(episodes);
  const latestEpisode = episodes[0];

  const handlePlay = () => {
    const ep = firstEpisode || latestEpisode;
    if (!ep) return;
    if (ep.fsEpisodeId) {
      navigate({ to: '/episode/$id', params: { id: ep.fsEpisodeId } });
      return;
    }
    navigate({
      to: '/event/$universe/$event',
      params: { universe: idLower, event: ep.nodeId.toString() },
    });
  };

  const handleShare = async () => {
    const url = universeShareUrl(idLower);
    try {
      if (navigator.share) {
        await navigator.share({ title, text: description, url });
      } else {
        await navigator.clipboard.writeText(url);
      }
    } catch {
      /* user cancelled */
    }
  };

  return (
    <div className="min-h-screen bg-background">
      {/* ── Cinematic Hero ─────────────────────────── */}
      <section className="relative h-[75vh] min-h-[500px] max-h-[800px] overflow-hidden">
        {cover ? (
          <SmartImage src={cover} alt="" className="absolute inset-0 w-full h-full object-cover" />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-violet-950 via-neutral-950 to-neutral-950" />
        )}
        {/* Vignettes */}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/40 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-background/80 via-transparent to-background/30" />

        <div className="relative h-full flex items-end">
          <div className="w-full max-w-[1440px] mx-auto px-4 md:px-12 pb-28 sm:pb-24 md:pb-28">
            <div className="max-w-2xl space-y-3 md:space-y-4">
              <div className="flex items-center gap-2 text-xs uppercase tracking-[0.25em] text-primary/90">
                <Film className="h-3 w-3" />
                Universe
              </div>
              <h1 className="text-3xl sm:text-4xl md:text-6xl lg:text-7xl font-display font-semibold text-white tracking-tight drop-shadow-lg">
                {title}
              </h1>
              {description && (
                <p className="text-sm sm:text-base md:text-lg text-white/80 leading-relaxed max-w-xl line-clamp-2 sm:line-clamp-3">
                  {description}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {episodeCount > 0 && (
                  <Badge className="bg-white/10 text-white border-0 backdrop-blur-sm">
                    <Film className="h-3 w-3 mr-1" />
                    {episodeCount} episode{episodeCount === 1 ? '' : 's'}
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap gap-3 pt-4">
                <Button
                  size="lg"
                  className="rounded-full px-7 text-base font-semibold"
                  onClick={handlePlay}
                  disabled={!firstEpisode}
                >
                  <Play className="h-5 w-5 mr-2 fill-current" />
                  {firstEpisode
                    ? 'Start watching'
                    : episodesFetched
                      ? 'No episodes yet'
                      : 'Loading episodes'}
                </Button>
                <Button
                  variant="secondary"
                  size="lg"
                  className="rounded-full bg-white/10 text-white border border-white/20 hover:bg-white/20 backdrop-blur-sm"
                  onClick={handleShare}
                >
                  <Share2 className="h-4 w-4 mr-2" />
                  Share
                </Button>
                <Button
                  asChild
                  variant="outline"
                  size="lg"
                  className="rounded-full border-white/20 bg-white/5 text-white hover:bg-white/15 backdrop-blur-sm"
                >
                  <Link to="/universe/$id/profile" params={{ id: idLower }}>
                    <Info className="h-4 w-4 mr-2" />
                    About
                  </Link>
                </Button>
                {admin.isAdmin && !admin.isLoading && (
                  <>
                    <Button
                      variant="outline"
                      size="lg"
                      className="rounded-full border-white/20 bg-white/5 text-white hover:bg-white/15 backdrop-blur-sm"
                      onClick={() => setProfileEditorOpen(true)}
                    >
                      <Pencil className="h-4 w-4 mr-2" />
                      Edit universe
                    </Button>
                    <Button
                      asChild
                      variant="outline"
                      size="lg"
                      className="rounded-full border-primary/50 bg-primary/10 text-primary hover:bg-primary/20"
                    >
                      <Link to="/universe/$id" params={{ id: idLower }}>
                        <Wand2 className="h-4 w-4 mr-2" />
                        Open editor
                      </Link>
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Episode rail ────────────────────────────── */}
      {episodes.length > 0 && <EpisodeRail universeId={idLower} episodes={episodes} />}

      {/* ── Secondary rows ──────────────────────────── */}
      <div className="max-w-[1440px] mx-auto px-4 md:px-12 pb-bottom-nav md:pb-20 space-y-10 md:space-y-12">
        <QuickLinks universeId={idLower} />

        {description && (
          <section>
            <h2 className="text-xl md:text-2xl font-display font-semibold mb-3 flex items-center gap-2">
              <Info className="h-5 w-5 text-primary" />
              About this universe
            </h2>
            <p className="text-sm md:text-base text-muted-foreground leading-relaxed whitespace-pre-wrap max-w-3xl">
              {description}
            </p>
          </section>
        )}
      </div>

      {admin.isAdmin && !admin.isLoading && universe && (
        <UniverseProfileEditor
          open={profileEditorOpen}
          onOpenChange={setProfileEditorOpen}
          universe={{
            id: idLower,
            name: universe.name,
            description: universe.description,
            image_url: universe.image_url,
            portrait_image_url: universe.portrait_image_url,
            isPrivate: Boolean(universe.isPrivate),
            universeType: universe.universeType ?? 'monetized',
          }}
        />
      )}
    </div>
  );
}

/* ──────────────────────────────────────────
 * Episode horizontal rail
 * ────────────────────────────────────────── */
type EpisodeRailItem = WatchRailItem;

function shortAddr(addr?: string): string {
  if (!addr) return '';
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function EpisodeCard({
  universeId,
  episode,
  index,
}: {
  universeId: string;
  episode: EpisodeRailItem;
  index: number;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [posterReady, setPosterReady] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);

  // Title resolution: curated FS title → first sentence of plot → "Episode N"
  const title = useMemo(() => {
    if (episode.fsTitle) return episode.fsTitle;
    const firstLine = (episode.plot || '').split(/[\n.!?]/)[0]?.trim();
    if (firstLine && firstLine.length > 0) return firstLine.slice(0, 80);
    return `Episode ${index + 1}`;
  }, [episode.fsTitle, episode.plot, index]);

  const description = episode.fsDescription || episode.plot || '';
  const isCurated = !!episode.fsEpisodeId;
  const isCanon = episode.fsIsCanon;

  const videoSrc =
    episode.videoLink && !videoFailed ? resolveIpfsUrlPreferred(episode.videoLink) : undefined;

  const onMouseEnter = () => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = 0;
    v.play().catch(() => {
      /* autoplay blocked — leave as poster */
    });
  };

  const onMouseLeave = () => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = 0;
  };

  const fmtDuration = (secs: number): string => {
    if (!Number.isFinite(secs) || secs <= 0) return '';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  // Multi-clip episodes route to the sequential player; standalone nodes
  // (no Firestore episode yet) keep the per-node /event/ surface so admins
  // can still drill in before backfill runs.
  const linkProps = episode.fsEpisodeId
    ? ({
        to: '/episode/$id' as const,
        params: { id: episode.fsEpisodeId },
      } as const)
    : ({
        to: '/event/$universe/$event' as const,
        params: { universe: universeId, event: episode.nodeId.toString() },
      } as const);

  return (
    <Link
      {...linkProps}
      className="group flex-shrink-0 w-[280px] md:w-[320px] snap-start"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="relative aspect-video rounded-xl overflow-hidden bg-muted ring-1 ring-white/5 group-hover:ring-primary/60 transition-all">
        {episode.thumbnailUrl && !posterReady && (
          <SmartImage
            src={episode.thumbnailUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}
        {videoSrc ? (
          <video
            ref={videoRef}
            src={videoSrc}
            poster={episode.thumbnailUrl}
            className="w-full h-full object-cover"
            muted
            loop
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
              const d = (e.currentTarget as HTMLVideoElement).duration;
              if (Number.isFinite(d)) setDuration(d);
            }}
            onLoadedData={() => setPosterReady(true)}
            onError={() => setVideoFailed(true)}
          />
        ) : (
          !episode.thumbnailUrl && (
            <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-violet-950/60 to-neutral-950/60">
              <BookOpen className="h-8 w-8 text-white/60" />
            </div>
          )
        )}

        {/* Shimmer while the first frame is still loading */}
        {videoSrc && !posterReady && !episode.thumbnailUrl && (
          <div className="absolute inset-0 bg-gradient-to-br from-neutral-900 to-neutral-950 animate-pulse" />
        )}

        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />

        {/* Centered hover play */}
        <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
          <div className="w-12 h-12 rounded-full bg-primary flex items-center justify-center shadow-lg">
            <Play className="h-5 w-5 text-primary-foreground fill-primary-foreground ml-0.5" />
          </div>
        </div>

        {/* Top-left: episode number */}
        <div className="absolute top-2 left-2 text-xs font-semibold bg-black/70 text-white px-2 py-0.5 rounded backdrop-blur-sm">
          EP {String(index + 1).padStart(2, '0')}
        </div>

        {/* Multi-clip pill — surfaces concat episodes */}
        {(episode.fsClipCount ?? 1) > 1 && (
          <div className="absolute top-2 left-14 text-[10px] font-semibold bg-black/70 text-white px-1.5 py-0.5 rounded backdrop-blur-sm flex items-center gap-1">
            <Film className="h-2.5 w-2.5" />
            {episode.fsClipCount} parts
          </div>
        )}

        {/* Top-right: canon badge when curated */}
        {isCurated && isCanon && (
          <div className="absolute top-2 right-2 text-[10px] font-semibold uppercase tracking-wider bg-primary/90 text-primary-foreground px-1.5 py-0.5 rounded backdrop-blur-sm flex items-center gap-1">
            <CheckCircle2 className="h-2.5 w-2.5" />
            Canon
          </div>
        )}

        {/* Bottom-left: visual style — only when explicitly tagged. Lets a
            universe split the same story into stylistic cuts (e.g. animated
            vs realistic) and signal it to viewers at a glance. */}
        {episode.fsStyle && (
          <div
            className={`absolute bottom-2 left-2 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded backdrop-blur-sm ${
              episode.fsStyle === 'animated'
                ? 'bg-orange-500/90 text-white'
                : 'bg-violet-500/90 text-black'
            }`}
          >
            {episode.fsStyle === 'animated' ? 'Animated' : 'Realistic'}
          </div>
        )}

        {/* Bottom-right: duration pill */}
        {duration !== null && (
          <div className="absolute bottom-2 right-2 text-[10px] font-mono bg-black/70 text-white px-1.5 py-0.5 rounded backdrop-blur-sm">
            {fmtDuration(duration)}
          </div>
        )}
      </div>

      <div className="pt-2 space-y-0.5">
        <p className="text-sm font-medium text-white group-hover:text-primary transition-colors line-clamp-1">
          {title}
        </p>
        {description && description !== title && (
          <p className="text-xs text-muted-foreground line-clamp-2">{description}</p>
        )}
        {episode.creator && (
          <p className="text-[10px] text-muted-foreground/70 font-mono pt-0.5">
            by {shortAddr(episode.creator)}
          </p>
        )}
      </div>
    </Link>
  );
}

function EpisodeRail({
  universeId,
  episodes,
}: {
  universeId: string;
  episodes: EpisodeRailItem[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollL, setCanScrollL] = useState(false);
  const [canScrollR, setCanScrollR] = useState(false);

  const updateScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setCanScrollL(el.scrollLeft > 4);
    setCanScrollR(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  };

  useEffect(() => {
    updateScroll();
    const el = scrollRef.current;
    if (!el) return;
    el.addEventListener('scroll', updateScroll, { passive: true });
    window.addEventListener('resize', updateScroll);
    return () => {
      el.removeEventListener('scroll', updateScroll);
      window.removeEventListener('resize', updateScroll);
    };
  }, [episodes.length]);

  const scrollBy = (dx: number) => scrollRef.current?.scrollBy({ left: dx, behavior: 'smooth' });

  // Episode order (animated lane first when a universe splits by style).
  const ordered = railOrder(episodes);
  const curatedCount = ordered.filter((e) => e.fsEpisodeId).length;

  return (
    <section className="relative py-10 -mt-10">
      <div className="max-w-[1440px] mx-auto px-4 md:px-12 mb-4 flex items-end justify-between">
        <div>
          <h2 className="text-xl md:text-2xl font-display font-semibold">Episodes</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            {ordered.length} released
            {curatedCount > 0 && curatedCount < ordered.length && (
              <span className="text-muted-foreground/60"> · {curatedCount} curated</span>
            )}
          </p>
        </div>
        <div className="hidden md:flex gap-1">
          <button
            onClick={() => scrollBy(-600)}
            disabled={!canScrollL}
            className="w-9 h-9 rounded-full bg-white/5 border border-white/10 flex items-center justify-center disabled:opacity-30 hover:bg-white/10 transition-colors"
            aria-label="Scroll left"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            onClick={() => scrollBy(600)}
            disabled={!canScrollR}
            className="w-9 h-9 rounded-full bg-white/5 border border-white/10 flex items-center justify-center disabled:opacity-30 hover:bg-white/10 transition-colors"
            aria-label="Scroll right"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="flex gap-4 overflow-x-auto scroll-smooth snap-x px-4 md:px-12 pb-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {ordered.map((ep, i) => (
          <EpisodeCard key={ep.id} universeId={universeId} episode={ep} index={i} />
        ))}
      </div>
    </section>
  );
}

/* ──────────────────────────────────────────
 * Quick link tiles (Characters, Wiki)
 * ────────────────────────────────────────── */
function QuickLinks({ universeId }: { universeId: string }) {
  // Both open the wiki scoped to this universe, not the global encyclopedia.
  const tiles = [
    {
      search: { universe: universeId, tab: 'character-profiles' },
      label: 'Characters',
      subtitle: 'The cast',
      Icon: Users,
    },
    {
      search: { universe: universeId },
      label: 'Wiki',
      subtitle: 'Lore, places, events',
      Icon: BookOpen,
    },
  ];

  return (
    <section>
      <h2 className="text-xl md:text-2xl font-display font-semibold mb-4">Explore</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {tiles.map(({ search, label, subtitle, Icon }) => (
          <Link
            key={label}
            to="/wiki"
            search={search as any}
            className="group flex items-center gap-4 p-4 rounded-xl bg-white/[0.02] border border-white/5 hover:border-primary/40 hover:bg-white/[0.04] transition-all"
          >
            <div className="w-11 h-11 rounded-lg bg-primary/10 border border-primary/30 flex items-center justify-center flex-shrink-0">
              <Icon className="h-5 w-5 text-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">{label}</p>
              <p className="text-xs text-muted-foreground">{subtitle}</p>
            </div>
            <ChevronRight className="h-4 w-4 text-muted-foreground ml-auto group-hover:text-primary transition-colors" />
          </Link>
        ))}
      </div>
    </section>
  );
}
