/**
 * LiveModelViewport — a bare, embeddable <model-viewer> for small wiki
 * viewports (grid cards, infobox). Drag to orbit; the model idles in a slow
 * turntable until touched.
 *
 * Unlike ModelViewer this has no chrome, no min-height and no fullscreen, so
 * it fits any box its parent sizes. Scroll-wheel zoom is off by default: in a
 * scrolling grid it would hijack the page. Callers that open a full viewer
 * (testbench dialog, entity 3D studio) keep zoom there.
 *
 * Import via InteractiveModelTile, which lazy-loads this file only once a tile
 * is on screen (it pulls in @google/model-viewer + three.js).
 */
import '@/lib/model-viewer-config';
import '@google/model-viewer';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getIpfsUrlCandidatesPreferred } from '@/utils/ipfs-url';

const STALL_MS = 15000;

export interface LiveModelViewportProps {
  src: string;
  poster?: string | null;
  alt?: string;
  className?: string;
  /** Allow wheel / pinch zoom. Off by default so the page keeps scrolling. */
  zoom?: boolean;
  /** Called once the model has rendered (or every gateway failed). */
  onSettled?: (ok: boolean) => void;
}

export function LiveModelViewport({
  src,
  poster,
  alt = '3D model',
  className = '',
  zoom = false,
  onSettled,
}: LiveModelViewportProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const candidates = useMemo(() => getIpfsUrlCandidatesPreferred(src), [src]);
  const [index, setIndex] = useState(0);
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;

  useEffect(() => setIndex(0), [src]);

  const resolved = candidates[index] || src;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const el = document.createElement('model-viewer') as any;
    el.setAttribute('src', resolved);
    if (poster) el.setAttribute('poster', poster);
    el.setAttribute('alt', alt);
    el.setAttribute('camera-controls', '');
    el.setAttribute('auto-rotate', '');
    el.setAttribute('auto-rotate-delay', '1500');
    el.setAttribute('rotation-per-second', '20deg');
    el.setAttribute('interaction-prompt', 'none');
    el.setAttribute('shadow-intensity', '1');
    el.setAttribute('tone-mapping', 'neutral');
    // Vertical swipes still scroll the page on touch devices.
    el.setAttribute('touch-action', 'pan-y');
    if (!zoom) el.setAttribute('disable-zoom', '');
    el.style.width = '100%';
    el.style.height = '100%';
    el.style.background = 'transparent';
    el.style.setProperty('--poster-color', 'transparent');

    let stall: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const fail = () => {
      if (done) return;
      clearTimeout(stall);
      if (index + 1 < candidates.length) setIndex(index + 1);
      else {
        done = true;
        settledRef.current?.(false);
      }
    };
    el.addEventListener('progress', (e: CustomEvent<{ totalProgress?: number }>) => {
      clearTimeout(stall);
      if (done || (e.detail?.totalProgress ?? 0) >= 1) return;
      stall = setTimeout(fail, STALL_MS);
    });
    el.addEventListener('load', () => {
      done = true;
      clearTimeout(stall);
      // Loop a baked animation (rigged puppets) so the viewport feels alive.
      if (Array.isArray(el.availableAnimations) && el.availableAnimations.length > 0) {
        el.animationName = el.availableAnimations[0];
        el.play?.();
      }
      settledRef.current?.(true);
    });
    el.addEventListener('error', fail);

    host.replaceChildren(el);
    return () => {
      clearTimeout(stall);
      el.removeEventListener('error', fail);
      el.remove();
    };
  }, [resolved, poster, alt, zoom, index, candidates.length]);

  return <div ref={hostRef} className={`h-full w-full ${className}`} />;
}
