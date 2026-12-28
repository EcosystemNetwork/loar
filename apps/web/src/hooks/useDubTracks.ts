/**
 * Dub jobs and the polling that finishes them.
 *
 * Whoever calls this owns the jobs: the universe editor holds them itself, so a
 * dub finishes with its panel closed, and with a `storageKey`, after a reload.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { trpcClient } from '@/utils/trpc';

export interface DubTrack {
  langCode: string;
  jobId: string;
  status: 'queued' | 'dubbing' | 'complete' | 'failed';
  /** Scene the dub was started on, in editors that have scenes. */
  sceneId?: string;
  startedAt?: number;
  outputAudioUrl?: string;
  outputVideoUrl?: string;
  failureReason?: string;
}

const POLL_MS = 6000;
const KEEP_MS = 24 * 60 * 60 * 1000;
/** Then the job is left alone until the next reload. */
const MAX_POLL_ERRORS = 10;

const isPending = (t: DubTrack) => t.status === 'queued' || t.status === 'dubbing';

function load(key: string | undefined): DubTrack[] {
  if (!key) return [];
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '[]') as DubTrack[];
    return stored.filter((t) => Date.now() - (t.startedAt ?? 0) < KEEP_MS);
  } catch {
    return [];
  }
}

export function useDubTracks({
  storageKey,
  onSettled,
}: {
  storageKey?: string;
  /** Called once per job, when it completes or fails. */
  onSettled?: (track: DubTrack) => void;
} = {}) {
  const [state, setState] = useState(() => ({ key: storageKey, tracks: load(storageKey) }));
  // Another universe: swap in its jobs before anything is written under its key.
  if (state.key !== storageKey) setState({ key: storageKey, tracks: load(storageKey) });
  const { tracks } = state;
  const setTracks = useCallback(
    (update: (prev: DubTrack[]) => DubTrack[]) =>
      setState((s) => ({ ...s, tracks: update(s.tracks) })),
    []
  );
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const settled = useRef(new Set<string>());
  const errors = useRef(new Map<string, number>());

  useEffect(() => {
    if (!state.key) return;
    try {
      localStorage.setItem(state.key, JSON.stringify(state.tracks));
    } catch {
      // Only costs the resume-after-reload.
    }
  }, [state]);

  // The server's `status` is a mutation because it drives the job forward
  // (downloads the output, refunds on failure).
  useEffect(() => {
    const pending = tracks.filter(isPending);
    if (pending.length === 0) return;

    const timer = setInterval(async () => {
      for (const track of pending) {
        const failures = errors.current.get(track.jobId) ?? 0;
        if (failures >= MAX_POLL_ERRORS || settled.current.has(track.jobId)) continue;
        try {
          const res = (await trpcClient.multilingualDub.status.mutate({
            id: track.jobId,
          } as never)) as Partial<DubTrack>;
          errors.current.delete(track.jobId);
          const next: DubTrack = {
            ...track,
            status: res.status ?? 'queued',
            outputAudioUrl: res.outputAudioUrl ?? undefined,
            outputVideoUrl: res.outputVideoUrl ?? undefined,
            failureReason: res.failureReason ?? undefined,
          };
          if (!isPending(next)) {
            if (settled.current.has(track.jobId)) continue;
            settled.current.add(track.jobId);
            onSettledRef.current?.(next);
          }
          setTracks((prev) => prev.map((t) => (t.jobId === track.jobId ? next : t)));
        } catch (err) {
          errors.current.set(track.jobId, failures + 1);
          console.error('[useDubTracks] status poll failed:', err);
        }
      }
    }, POLL_MS);

    return () => clearInterval(timer);
  }, [tracks, setTracks]);

  return { tracks, setTracks };
}
