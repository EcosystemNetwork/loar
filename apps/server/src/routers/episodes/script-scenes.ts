/**
 * Scene planning for script-to-episode: per-scene progress storage, and which
 * model and images each scene is generated with.
 */
import {
  getModelById,
  getModelsForMode,
  GPU_PROVIDERS,
  routeModel,
} from '../../services/video-models';
import type { VideoModelConfig } from '../../services/video-models/types';
import { priceForDuration } from '../../services/video-models/duration-pricing';
import { isKnownProvider } from '../../services/provider-keys';
import { poolProviderFor } from '../../services/credits';
import { clampMinCreditsPerGen } from '../../lib/generation-credits';
import type { UniverseGenRules } from '../../services/universe-gen-rules';
import type { ShotCheck, Take } from './shot-check';

const QUALITY_ORDER = ['draft', 'standard', 'premium'];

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
  /** Set when the showrunner checks this scene's shot. */
  shotCheck?: ShotCheck | null;
  /**
   * Finished and paid for, but the scene isn't settled yet. Reused after a
   * restart or a retry so the same clip is never charged twice.
   */
  take?: Take | null;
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
  /** Prefer a model that generates sound with the picture. */
  audio?: boolean;
}

export interface SceneModelLimits {
  /** Providers the caller has a key for. */
  providersWithKey: ReadonlySet<string>;
  /** The universe's model rules. */
  isAllowed?: (modelId: string) => boolean;
  /** The caller agreed to pay in credits where they have no key. */
  payWithCredits?: boolean;
}

/** Whether dispatch needs the caller's own key. MiniMax runs on the platform's. */
export function needsUserKey(provider: string): boolean {
  return provider !== 'minimax' && isKnownProvider(provider);
}

/**
 * Whether a clip from this model can be paid for in credits (credits on, and
 * LOAR holds the provider's key). Only models with a per-second price qualify:
 * the others list one flat price, which can be below cost for a long clip.
 */
export function payableInCredits(model: VideoModelConfig): boolean {
  return Boolean(model.pricedDurationSec) && poolProviderFor(model.provider) !== null;
}

/** Credits for one clip, with the universe's own (raise-only) pricing applied. */
export function sceneCredits(
  model: VideoModelConfig,
  durationSec: number,
  rules: UniverseGenRules | null
): number {
  let credits = priceForDuration(model, durationSec).creditCost;
  if (rules?.creditMultiplier > 1) credits = Math.ceil(credits * rules!.creditMultiplier);
  return Math.max(credits, clampMinCreditsPerGen(rules?.minCreditsPerGen));
}

/**
 * Model for one scene, or undefined if the universe allows none that fits.
 *
 * Auto routing depends on whether the scene has an image to start from, since
 * many text-to-video models ignore one. It takes the router's best allowed pick
 * that the caller has a key for, then any other model that fits the request.
 * Models paid in credits come after those, so a caller's own key always wins.
 */
export function pickSceneModel(
  opts: SceneModelOptions,
  hasImage: boolean,
  { providersWithKey, isAllowed = () => true, payWithCredits = false }: SceneModelLimits
): VideoModelConfig | undefined {
  if (opts.routingMode === 'manual' && opts.selectedModelId) {
    const model = getModelById(opts.selectedModelId);
    return model && isAllowed(model.id) ? model : undefined;
  }
  const mode = hasImage ? 'image_to_video' : 'text_to_video';
  const route = (audio: boolean) =>
    routeModel({
      mode,
      durationSec: opts.durationSec,
      resolution: opts.resolution,
      audio,
      qualityTarget: opts.qualityTarget ?? undefined,
    });
  let audio = opts.audio ?? false;
  let decision = route(audio);
  // Nothing with sound fits. A silent clip of the right length beats the
  // router's fallback, which ignores duration and resolution.
  if (audio && decision.reasonCode === 'provider_unavailable_fallback') {
    audio = false;
    decision = route(audio);
  }

  const routed = [decision.chosenModelId, ...decision.fallbackModelIds]
    .map((id) => getModelById(id))
    .filter((m): m is VideoModelConfig => Boolean(m));
  const rest = getModelsForMode(mode).filter(
    (m) =>
      !routed.some((picked) => picked.id === m.id) &&
      m.isEnabled &&
      !GPU_PROVIDERS.has(m.provider) &&
      m.maxDurationSec >= opts.durationSec &&
      (m.supportedResolutions.length === 0 ||
        (m.supportedResolutions as string[]).includes(opts.resolution)) &&
      (!audio || m.supportsAudio) &&
      (!opts.qualityTarget ||
        QUALITY_ORDER.indexOf(m.qualityTier) >= QUALITY_ORDER.indexOf(opts.qualityTarget))
  );
  const candidates = [...routed, ...rest].filter((m) => isAllowed(m.id));
  return (
    candidates.find((m) => !needsUserKey(m.provider) || providersWithKey.has(m.provider)) ??
    (payWithCredits ? candidates.find(payableInCredits) : undefined) ??
    candidates[0]
  );
}

/** Providers that take reference images as identity, not as a start frame. */
export function takesIdentityRefs(model: VideoModelConfig): boolean {
  return (
    model.provider === 'bytedance' ||
    (model.provider === 'pollo' && Boolean(model.polloOptions?.refs))
  );
}
