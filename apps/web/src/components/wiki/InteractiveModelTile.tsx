/**
 * InteractiveModelTile — a wiki viewport that turns into a live, draggable
 * 3D model when it scrolls into view.
 *
 * Off screen it is just the poster (or the caller's fallback glyph), so a
 * 40-card grid doesn't parse 40 GLBs up front. Tiles that scroll far away
 * unmount their viewer again to keep GPU memory bounded; the GLB comes back
 * from the HTTP cache when they return.
 *
 * Interaction stays inside the tile: pointer events don't bubble to a
 * surrounding clickable card, so dragging to orbit never "opens" anything.
 */
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Rotate3d } from 'lucide-react';
import { SmartImage } from '@/components/SmartImage';
import { cn } from '@/lib/utils';

const LiveModelViewport = lazy(() =>
  import('./LiveModelViewport').then((m) => ({ default: m.LiveModelViewport }))
);

interface InteractiveModelTileProps {
  /** GLB/GLTF URL (ipfs:// or http). */
  src: string;
  /** Static render shown until the live model has drawn. */
  poster?: string | null;
  alt?: string;
  className?: string;
  /** Shown when there's no poster and the model hasn't loaded (or failed). */
  fallback?: ReactNode;
  /** Allow wheel / pinch zoom (off in scrolling grids). */
  zoom?: boolean;
  /** Show the small "drag to rotate" hint badge. */
  hint?: boolean;
}

export function InteractiveModelTile({
  src,
  poster,
  alt = '3D model',
  className,
  fallback,
  zoom = false,
  hint = true,
}: InteractiveModelTileProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<'idle' | 'ready' | 'failed'>('idle');

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting), {
      rootMargin: '300px 0px',
    });
    io.observe(node);
    return () => io.disconnect();
  }, []);

  useEffect(() => setState('idle'), [src]);
  // Off screen the viewer unmounts; show the poster again until it re-renders.
  useEffect(() => {
    if (!visible) setState((s) => (s === 'failed' ? s : 'idle'));
  }, [visible]);

  const live = visible && state !== 'failed';
  const showPoster = state !== 'ready';

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div
      ref={ref}
      className={cn('relative h-full w-full overflow-hidden', className)}
      onClick={stop}
      onPointerDown={stop}
      onKeyDown={stop}
    >
      {showPoster &&
        (poster ? (
          <SmartImage
            src={poster}
            alt={alt}
            decoding="async"
            className="absolute inset-0 h-full w-full object-contain"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            {fallback ?? <Rotate3d className="h-6 w-6 text-muted-foreground/30" />}
          </div>
        ))}
      {live && (
        <Suspense fallback={null}>
          <div
            className={cn(
              'absolute inset-0 transition-opacity duration-300',
              state === 'ready' ? 'opacity-100' : 'opacity-0'
            )}
          >
            <LiveModelViewport
              src={src}
              alt={alt}
              zoom={zoom}
              onSettled={(ok) => setState(ok ? 'ready' : 'failed')}
            />
          </div>
        </Suspense>
      )}
      {hint && state === 'ready' && (
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white/85">
          <Rotate3d className="h-2.5 w-2.5" />
          Drag to rotate
        </span>
      )}
    </div>
  );
}
