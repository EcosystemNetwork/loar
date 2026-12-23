/**
 * Episode Player — sequential playback of multi-clip episodes.
 *
 * Loads one Firestore episode by id and plays its `clips[]` array as a
 * single continuous experience. When one clip ends, the next auto-plays.
 * The clip list on the side lets viewers jump between parts.
 */

import { createFileRoute, Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { trpcClient } from '@/utils/trpc';
import { getIpfsUrlCandidatesPreferred, resolveIpfsUrlPreferred } from '@/utils/ipfs-url';
import { SmartImage } from '@/components/SmartImage';
import { Button } from '@/components/ui/button';
import {
  Loader2,
  ArrowLeft,
  CheckCircle2,
  Film,
  Play,
  Mic2,
  DownloadCloud,
  Trash2,
  Share2,
} from 'lucide-react';
import { useWatchSession } from '@/hooks/useWatchSession';
import { isSaved, offlineSupported, removeEpisode, saveEpisode } from '@/lib/offline-cache';
import { isTrimmed, pastTrimEnd, resolveClipTrim, seekTarget, type ClipTrim } from '@/lib/clipTrim';
import { toast } from 'sonner';
import { episodeShareUrl } from '@/lib/share-url';

export const Route = createFileRoute('/episode/$id')({
  component: EpisodePlayer,
});

type EpisodeDoc = {
  id: string;
  universeId: string;
  title?: string;
  description?: string;
  isCanon?: boolean;
  clipCount?: number;
  clips?: Array<{
    nodeId?: string;
    label?: string;
    videoUrl?: string;
    trimStart?: number;
    trimEnd?: number;
  }>;
  sourceCreator?: string | null;
  exportUrl?: string | null;
};

type UniverseDoc = {
  id: string;
  name?: string;
  description?: string;
  image_url?: string;
  imageURL?: string;
};

function EpisodePlayer() {
  const { id } = useParams({ from: '/episode/$id' });

  const { data: episode, isLoading } = useQuery({
    queryKey: ['episode', id],
    queryFn: () => trpcClient.episodes.get.query({ episodeId: id }) as Promise<EpisodeDoc>,
    staleTime: 30_000,
  });

  const universeId = episode?.universeId?.toLowerCase();
  const { data: universeRes } = useQuery({
    queryKey: ['universe', 'episode-player', universeId],
    queryFn: () => trpcClient.universes.get.query({ id: universeId! }),
    enabled: !!universeId,
    staleTime: 60_000,
  });
  const universe = (universeRes as any)?.data as UniverseDoc | undefined;

  const clips = useMemo(
    () => (episode?.clips || []).filter((c) => !!c.videoUrl) as Required<EpisodeDoc>['clips'],
    [episode]
  );

  const [activeIndex, setActiveIndex] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);

  // The timeline editor keeps each scene's trim on its event (public read). Episodes built
  // from timeline nodes used to store trimStart/trimEnd = 0, so a scene trimmed in the editor
  // still played its whole file here. Fall back to the scene's own trim for any clip that
  // has none of its own. Best-effort: if the events can't be loaded, clips just play as saved.
  const { data: sceneEvents, isLoading: sceneEventsLoading } = useQuery({
    queryKey: ['universeEvents', universeId],
    queryFn: async () =>
      (await trpcClient.universeEvents.get.query({ universeId: universeId! })).events as Record<
        string,
        { trimStart?: number; trimEnd?: number } | undefined
      >,
    enabled: !!universeId,
    staleTime: 60_000,
    retry: false,
  });
  const clipTrims: ClipTrim[] = useMemo(
    () => clips.map((c) => resolveClipTrim(c, c.nodeId ? sceneEvents?.[c.nodeId] : undefined)),
    [clips, sceneEvents]
  );
  // A merged export rendered before those scene trims existed still contains the full clips.
  const mergedIsStale = useMemo(
    () => clips.some((c, i) => isTrimmed(clipTrims[i]) && !isTrimmed(resolveClipTrim(c, null))),
    [clips, clipTrims]
  );
  const activeTrim = clipTrims[activeIndex] ?? { start: 0, end: 0 };
  // Set once a clip has handed over, so the many `timeupdate`s past its out-point advance once.
  const trimAdvanced = useRef(false);

  // When a merged export exists, that's the "cohesive episode" viewers
  // should see by default — a single continuous file instead of N separate
  // <video> elements auto-advancing into each other. Viewers can still jump
  // into per-part playback from the Parts list.
  const hasExport = !!episode?.exportUrl;
  const [viewMode, setViewMode] = useState<'merged' | 'clips'>('clips');
  useEffect(() => {
    setViewMode(episode?.exportUrl && !mergedIsStale ? 'merged' : 'clips');
  }, [episode?.id, episode?.exportUrl, mergedIsStale]);

  // Silent watch-session collector — accumulates data for Continue Watching
  // and For You rows. No UI surfaces here.
  useWatchSession({
    episodeId: episode?.id ?? null,
    videoRef,
    sourceRoute: 'episode-player',
  });

  // Offline cache state
  const [savedOffline, setSavedOffline] = useState(false);
  const [offlineBusy, setOfflineBusy] = useState(false);
  const canOffline = offlineSupported();

  // Reset the trim cursor when the clip changes. Do not call video.load()
  // here: on first paint that aborts the request the element just started
  // and, together with a part-list of extra <video> elements hitting the same
  // gateway, leaves the player spinning at 0:00 until a hard reload.
  useEffect(() => {
    trimAdvanced.current = false;
  }, [activeIndex, viewMode]);

  // Reset to the first clip whenever the episode itself changes.
  useEffect(() => {
    setActiveIndex(0);
  }, [episode?.id]);

  // Probe offline-cache state once we know the episode id.
  useEffect(() => {
    if (!episode?.id || !canOffline) return;
    void isSaved(episode.id).then(setSavedOffline);
  }, [episode?.id, canOffline]);

  // The /share link unfurls with a preview card on X / Discord / iMessage.
  const handleShare = async () => {
    const url = episodeShareUrl(id);
    try {
      if (navigator.share) {
        await navigator.share({ title: episode?.title || 'LOAR episode', url });
      } else {
        await navigator.clipboard.writeText(url);
        toast.success('Link copied');
      }
    } catch {
      /* user cancelled */
    }
  };

  const handleSaveOffline = async () => {
    if (!episode?.id) return;
    setOfflineBusy(true);
    try {
      if (savedOffline) {
        await removeEpisode(episode.id);
        setSavedOffline(false);
        toast.success('Removed from offline');
      } else {
        const urls = clips
          .map((c) => (c.videoUrl ? resolveIpfsUrlPreferred(c.videoUrl) : null))
          .filter((u): u is string => !!u);
        const res = await saveEpisode({
          episodeId: episode.id,
          urls,
          title: episode.title,
        });
        if (res.ok) {
          setSavedOffline(true);
          toast.success('Saved for offline playback');
        } else {
          toast.error(`Saved with errors: ${res.errors.slice(0, 1).join('; ')}`);
        }
      }
    } finally {
      setOfflineBusy(false);
    }
  };

  const handleClipEnded = () => {
    if (activeIndex < clips.length - 1) {
      setActiveIndex((i) => i + 1);
    }
  };

  // Play only the trimmed range: start at the in-point, and hand over (or stop) at the out-point.
  const handleLoadedMetadata = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const jump = seekTarget(e.currentTarget.currentTime, activeTrim);
    if (jump !== null) e.currentTarget.currentTime = jump;
  };
  const handleTimeUpdate = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    if (pastTrimEnd(v.currentTime, activeTrim)) {
      if (trimAdvanced.current) return;
      trimAdvanced.current = true;
      if (activeIndex < clips.length - 1) setActiveIndex((i) => i + 1);
      else v.pause();
      return;
    }
    // A viewer dragging the scrub bar to before the in-point lands on the in-point instead.
    const jump = seekTarget(v.currentTime, activeTrim);
    if (jump !== null) v.currentTime = jump;
  };

  const activeClipForSource = clips[activeIndex];
  const playbackSource =
    viewMode === 'merged' && episode?.exportUrl ? episode.exportUrl : activeClipForSource?.videoUrl;
  const playbackCandidates = useMemo(
    () => getIpfsUrlCandidatesPreferred(playbackSource),
    [playbackSource]
  );
  const [playbackIdx, setPlaybackIdx] = useState(0);
  useEffect(() => {
    setPlaybackIdx(0);
  }, [playbackSource]);
  const playbackSrc = playbackCandidates[playbackIdx];

  // Wait for the scene trims too, so playback never starts on the full file and then jumps.
  if (isLoading || sceneEventsLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!episode) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4">
        <p className="text-lg text-muted-foreground">Episode not found.</p>
        <Button asChild variant="outline">
          <Link to="/">Back to home</Link>
        </Button>
      </div>
    );
  }

  if (clips.length === 0) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4">
        <p className="text-lg text-muted-foreground">This episode has no playable clips yet.</p>
        {universeId && (
          <Button asChild variant="outline">
            <Link to="/universe/$id/watch" params={{ id: universeId }}>
              Back to universe
            </Link>
          </Button>
        )}
      </div>
    );
  }

  const universeName = universe?.name || `Universe ${(universeId ?? '').slice(0, 8)}`;
  const universeImage = universe?.image_url || universe?.imageURL || '';

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-[1440px] mx-auto px-4 md:px-12 py-6">
        {/* Back link */}
        <div className="mb-4">
          {universeId && (
            <Link
              to="/universe/$id/watch"
              params={{ id: universeId }}
              className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              {universeName}
            </Link>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6">
          {/* Player + metadata */}
          <div>
            <div className="relative aspect-video rounded-2xl overflow-hidden bg-black ring-1 ring-white/10">
              {playbackSrc ? (
                <video
                  key={playbackSrc}
                  ref={videoRef}
                  src={playbackSrc}
                  poster={universeImage || undefined}
                  className="w-full h-full bg-black"
                  controls
                  playsInline
                  preload="auto"
                  autoPlay
                  onEnded={viewMode === 'merged' ? undefined : handleClipEnded}
                  onLoadedMetadata={viewMode === 'merged' ? undefined : handleLoadedMetadata}
                  onTimeUpdate={viewMode === 'merged' ? undefined : handleTimeUpdate}
                  onError={() => {
                    setPlaybackIdx((i) => (i + 1 < playbackCandidates.length ? i + 1 : i));
                  }}
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-sm text-white/60">
                  This clip has no playable file.
                </div>
              )}
            </div>

            <div className="mt-4 flex items-start gap-3">
              {universeImage ? (
                <SmartImage
                  src={universeImage}
                  alt=""
                  className="h-12 w-12 rounded-lg object-cover flex-shrink-0"
                />
              ) : (
                <div className="h-12 w-12 rounded-lg bg-gradient-to-br from-violet-700/40 to-neutral-800/40 flex-shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-xl md:text-2xl font-semibold tracking-tight">
                    {episode.title || 'Untitled episode'}
                  </h1>
                  {episode.isCanon && (
                    <span className="text-[10px] font-semibold uppercase tracking-wider bg-primary/90 text-primary-foreground px-1.5 py-0.5 rounded flex items-center gap-1">
                      <CheckCircle2 className="h-2.5 w-2.5" />
                      Canon
                    </span>
                  )}
                  {clips.length > 1 && (
                    <span className="text-[10px] font-semibold bg-white/10 text-white px-1.5 py-0.5 rounded flex items-center gap-1">
                      <Film className="h-2.5 w-2.5" />
                      {clips.length} parts
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <p className="text-sm text-muted-foreground">{universeName}</p>
                  {hasExport && clips.length > 1 && (
                    <button
                      onClick={() => setViewMode((m) => (m === 'merged' ? 'clips' : 'merged'))}
                      className="text-xs text-primary hover:underline"
                    >
                      {viewMode === 'merged' ? 'Watch by parts' : 'Watch full episode'}
                    </button>
                  )}
                </div>
              </div>
              <Button size="sm" variant="secondary" onClick={handleShare} className="flex-shrink-0">
                <Share2 className="mr-1.5 h-3.5 w-3.5" />
                Share
              </Button>
              {canOffline && (
                <Button
                  size="sm"
                  variant={savedOffline ? 'outline' : 'secondary'}
                  onClick={handleSaveOffline}
                  disabled={offlineBusy || clips.length === 0}
                  className="flex-shrink-0"
                  title={
                    savedOffline
                      ? 'Remove this episode from offline cache'
                      : 'Save this episode for offline playback'
                  }
                >
                  {offlineBusy ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : savedOffline ? (
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  ) : (
                    <DownloadCloud className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {savedOffline ? 'Remove offline' : 'Save offline'}
                </Button>
              )}
            </div>

            {episode.description && (
              <p className="mt-4 text-sm md:text-base text-muted-foreground whitespace-pre-wrap leading-relaxed max-w-3xl">
                {episode.description}
              </p>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <Link
                to="/lab/voice-studio"
                search={{ episodeId: id, tab: 'script' as const }}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium hover:bg-white/10"
              >
                <Mic2 className="h-3.5 w-3.5" />
                Open in Voice Studio
              </Link>
              <Link
                to="/lab/voice-studio"
                search={{ episodeId: id, tab: 'multilingual' as const }}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium hover:bg-white/10"
              >
                <Film className="h-3.5 w-3.5" />
                Dub to other languages
              </Link>
            </div>
          </div>

          {/* Clip list */}
          <aside className="space-y-2">
            <div className="flex items-end justify-between mb-1">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                Parts
              </h2>
              <span className="text-xs text-muted-foreground">
                {activeIndex + 1} / {clips.length}
              </span>
            </div>
            <div className="space-y-2 max-h-[70vh] overflow-y-auto pr-1">
              {clips.map((c, i) => {
                const isActive = viewMode === 'clips' && i === activeIndex;
                return (
                  <button
                    key={c.nodeId ?? `clip-${i}`}
                    onClick={() => {
                      setViewMode('clips');
                      setActiveIndex(i);
                    }}
                    className={`w-full text-left flex gap-3 p-2 rounded-lg border transition-all ${
                      isActive
                        ? 'border-primary/50 bg-primary/10'
                        : 'border-white/5 bg-white/[0.02] hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="relative aspect-video w-24 flex-shrink-0 rounded-md overflow-hidden bg-muted">
                      {universeImage ? (
                        <SmartImage
                          src={universeImage}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="absolute inset-0 bg-gradient-to-br from-neutral-800 to-neutral-950" />
                      )}
                      {isActive && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                          <Play className="h-4 w-4 text-white fill-white" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium line-clamp-2">
                        {c.label || `Part ${i + 1}`}
                      </p>
                      <p className="text-[10px] text-muted-foreground/70 mt-0.5">
                        Part {i + 1} of {clips.length}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
