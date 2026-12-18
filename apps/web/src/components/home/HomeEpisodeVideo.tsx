import { useState } from 'react';
import { useResolvedIpfsUrl } from '@/hooks/useResolvedIpfsUrl';
import { SmartImage } from '@/components/SmartImage';
import { proxiedImage } from '@/utils/img-proxy';

/**
 * Card preview for a canon episode.
 *
 * The poster (episode thumbnail, or the universe still) stays visible until
 * the video actually paints a frame. A `<video>` with no poster and a stalled
 * IPFS gateway is a flat black — or blue, when the browser paints its default
 * media background — which is what the home and discover rails were showing.
 * On error the poster remains; we never leave a blank media element on top.
 */
export function HomeEpisodeVideo({
  videoUrl,
  thumbnailUrl,
  startTime = 0.1,
  loop = true,
  hoverPlay = true,
  className = 'w-full h-full object-cover',
}: {
  videoUrl?: string | null;
  thumbnailUrl?: string | null;
  startTime?: number;
  loop?: boolean;
  hoverPlay?: boolean;
  className?: string;
}) {
  const resolved = useResolvedIpfsUrl(videoUrl);
  const [frameReady, setFrameReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const poster = proxiedImage(thumbnailUrl) || undefined;
  const showVideo = !!resolved && !failed;

  return (
    <div className="absolute inset-0">
      {thumbnailUrl ? (
        <SmartImage src={thumbnailUrl} alt="" className={className} />
      ) : (
        <div className="absolute inset-0 bg-gradient-to-br from-stone-900 via-stone-950 to-black" />
      )}
      {showVideo && (
        <video
          src={`${resolved}#t=${startTime}`}
          poster={poster}
          className={`${className} absolute inset-0 transition-opacity duration-300 ${
            frameReady ? 'opacity-100' : 'opacity-0'
          }`}
          muted
          loop={loop}
          playsInline
          preload="metadata"
          onLoadedData={() => setFrameReady(true)}
          onError={() => {
            setFailed(true);
            setFrameReady(false);
          }}
          onMouseEnter={
            hoverPlay
              ? (e) => {
                  const p = e.currentTarget.play();
                  if (p) p.catch(() => {});
                }
              : undefined
          }
          onMouseLeave={
            hoverPlay
              ? (e) => {
                  e.currentTarget.pause();
                  try {
                    e.currentTarget.currentTime = startTime;
                  } catch {
                    /* metadata not ready */
                  }
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
