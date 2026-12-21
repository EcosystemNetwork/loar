/**
 * Scene planning for script-to-episode: per-scene progress storage, and which
 * model and images each scene is generated with.
 */
import { getModelById, routeModel } from '../../services/video-models';
import type { VideoModelConfig } from '../../services/video-models/types';
import { isKnownProvider } from '../../services/provider-keys';

export interface ClipResult {
  index: number;
  status: string;
  generationId?: string;
  videoUrl?: string;
  lastFrameUrl?: string | null;
  error?: string | null;
  retried: boolean;
  retryAttempt?: number;
  retryStatus?: 'retrying' | 'backing_off' | 'awaiting_intervention' | 'skipped' | null;
  retryAt?: string;
}

/**
 * Initial per-scene progress, keyed by scene index.
 *
 * Must be a map, not an array: the job updates `clipResults.<i>.<field>`, and
 * Firestore replaces an array with a map when a field path goes through it,
 * dropping every other scene.
 */
export function initialClipResults(count: number): Record<string, ClipResult> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      String(index),
      { index, status: 'pending', retried: false, retryAttempt: 0, retryStatus: null },
    ])
  );
}

/**
 * Stored progress as a list in scene order. Also reads jobs written before
 * `clipResults` was a map, which may be an array or a map missing scenes.
 */
export function listClipResults(raw: unknown, count: number): ClipResult[] {
  const stored = (raw ?? {}) as Record<string, Partial<ClipResult> | undefined>;
  const initial = initialClipResults(count);
  return Array.from({ length: count }, (_, i) => ({
    ...initial[String(i)],
    ...stored[String(i)],
    index: i,
  }));
}

export interface SceneModelOptions {
  routingMode: 'auto' | 'manual';
  selectedModelId?: string | null;
  durationSec: number;
  resolution: string;
  qualityTarget?: 'draft' | 'standard' | 'premium' | null;
}

/** Whether dispatch needs the caller's own key. MiniMax runs on the platform's. */
export function needsUserKey(provider: string): boolean {
  return provider !== 'minimax' && isKnownProvider(provider);
}

/**
 * Model for one scene. Auto routing depends on whether the scene has an image
 * to start from, since many text-to-video models ignore one. It prefers the
 * router's best pick that the caller has a key for.
 */
export function pickSceneModel(
  opts: SceneModelOptions,
  hasImage: boolean,
  providersWithKey: ReadonlySet<string>
): VideoModelConfig | undefined {
  if (opts.routingMode === 'manual' && opts.selectedModelId) {
    return getModelById(opts.selectedModelId);
  }
  const decision = routeModel({
    mode: hasImage ? 'image_to_video' : 'text_to_video',
    durationSec: opts.durationSec,
    resolution: opts.resolution,
    audio: false,
    qualityTarget: opts.qualityTarget ?? undefined,
  });
  const ranked = [decision.chosenModelId, ...decision.fallbackModelIds]
    .map((id) => getModelById(id))
    .filter((m): m is VideoModelConfig => Boolean(m));
  return (
    ranked.find((m) => !needsUserKey(m.provider) || providersWithKey.has(m.provider)) ?? ranked[0]
  );
}

/** Providers that take reference images as identity, not as a start frame. */
export function takesIdentityRefs(model: VideoModelConfig): boolean {
  return (
    model.provider === 'bytedance' ||
    (model.provider === 'pollo' && Boolean(model.polloOptions?.refs))
  );
}
