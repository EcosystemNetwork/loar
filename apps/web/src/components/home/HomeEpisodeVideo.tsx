import { useEffect, useRef, useState } from 'react';
import { Film } from 'lucide-react';
import { useResolvedIpfsUrl } from '@/hooks/useResolvedIpfsUrl';
import { proxiedImage } from '@/utils/img-proxy';

/**
 * The home feed renders dozens of `<video>` thumbnails at once. Resolving the
 * src synchronously (`resolveIpfsUrlPreferred`) always hands back a *public*
 * gateway URL on a cold cache (ipfs.io / gateway.pinata.cloud) and never
 * re-renders when the dedicated-gateway URL lands — so a whole page of clips
 * hammers the public gateways, which rate-limit (429) and time out (504).
 *
 * `useResolvedIpfsUrl` races the gateways in the background and upgrades the
 * src to the dedicated (fast, authenticated) gateway once it wins, without
 * waiting for a failed request first. Centralised here so every home `<video>`
 * gets the same behaviour.
 *
 * The `<video>` itself is only mounted once the tile is near the viewport:
 * the landing page has ~30 of these, almost none with a `thumbnailUrl`, and
 * mounting them all at once opened ~30 parallel multi-MB MP4 requests on first
 * paint. Until the first frame has decoded, the tile shows the poster (when
 * there is one) or a branded placeholder instead of a black box. A failed
 * load unmounts the video so the poster stays up.
 */
export function HomeEpisodeVideo({
  videoUrl,
  thumbnailUrl,
  startTime = 0.1,
  loop = true,
  hoverPlay = true,
  autoPlay = false,
  className = 'w-full h-full object-cover',
}: {
  videoUrl: string;
  thumbnailUrl?: string | null;
  startTime?: number;
  loop?: boolean;
  hoverPlay?: boolean;
  /** Play muted on load (hero use). Callers gate this on reduced motion. */
  autoPlay?: boolean;
  className?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [nearView, setNearView] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const resolved = useResolvedIpfsUrl(nearView && !failed ? videoUrl : undefined);
  const poster = proxiedImage(thumbnailUrl) || undefined;

  useEffect(() => {
    setFailed(false);
    setFrameReady(false);
  }, [videoUrl]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || nearView) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNearView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNearView(true);
          io.disconnect();
        }
      },
      // Horizontal rows scroll sideways, so pre-load a little off both axes.
      { rootMargin: '300px 400px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [nearView]);

  return (
    <div ref={wrapRef} className="relative w-full h-full">
      {!frameReady &&
        (poster ? (
          <img
            src={poster}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0 w-full h-full object-cover"
          />
        ) : (
          <div
            aria-hidden
            className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-violet-950/70 via-neutral-900 to-neutral-950"
          >
            <Film className="h-7 w-7 text-white/25 motion-safe:animate-pulse" />
          </div>
        ))}
      {nearView && resolved && !failed && (
        <video
          src={`${resolved}#t=${startTime}`}
          poster={poster}
          className={`${className} transition-opacity duration-300 ${frameReady ? 'opacity-100' : 'opacity-0'}`}
          muted
          loop={loop}
          autoPlay={autoPlay}
          playsInline
          preload={autoPlay ? 'auto' : 'metadata'}
          onLoadedData={() => setFrameReady(true)}
          onError={() => {
            setFailed(true);
            setFrameReady(false);
          }}
          onMouseEnter={
            hoverPlay && !autoPlay
              ? (e) => {
                  const p = e.currentTarget.play();
                  if (p) p.catch(() => {});
                }
              : undefined
          }
          onMouseLeave={
            hoverPlay && !autoPlay
              ? (e) => {
                  e.currentTarget.pause();
                  e.currentTarget.currentTime = 0;
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
