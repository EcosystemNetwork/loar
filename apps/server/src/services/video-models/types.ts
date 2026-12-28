/**
 * Shared types for Video Model Routing and Generation
 */

// ── Model Registry Types ──────────────────────────────────────────────

export type VideoGenerationMode = 'text_to_video' | 'image_to_video';
export type QualityTier = 'draft' | 'standard' | 'premium';
export type SpeedTier = 'fast' | 'medium' | 'slow';
export type PriceTier = 'low' | 'medium' | 'high';

export interface VideoModelConfig {
  id: string;
  provider: string; // 'fal' | 'bytedance'
  displayName: string;
  shortDescription: string;
  falModelId: string; // FAL model ID (used when provider='fal'); '' if not on FAL
  bytedanceModelId?: string; // ModelArk model ID (used when provider='bytedance')
  zaiModelId?: string; // Z.AI model id (used when provider='zai'), e.g. 'cogvideox-3'
  googleModelId?: string; // Gemini API model id (used when provider='google'), e.g. 'veo-3.1-generate-preview'
  openaiModelId?: string; // OpenAI model id (used when provider='openai'), e.g. 'sora-2-pro'
  minimaxModelId?: string; // MiniMax model id (used when provider='minimax'), e.g. 'MiniMax-Hailuo-02'
  /** Pollo.ai `{provider}/{model}` path (used when provider='pollo'), e.g. 'kling-ai/kling-v4'. */
  polloModelPath?: string;
  /** Which optional fields this model's Pollo request schema accepts. */
  polloOptions?: {
    i2vAspectRatio?: boolean;
    negativePrompt?: boolean;
    seed?: boolean;
    imageTail?: boolean;
    audio?: boolean;
    /**
     * Reference-To-Video support: cast/identity images are sent as `refs`
     * instead of being used as a first frame. Duration/resolution lists
     * override the model's defaults when that variant is narrower.
     */
    refs?: { maxImages: number; durations?: number[]; resolutions?: string[] };
    /** Max duration at a given resolution, e.g. { '1080p': 6 } (Hailuo 2.3). */
    maxDurationAt?: Record<string, number>;
    /** Durations above this need generateAudio=true (Pollo 2.5: 15s). */
    audioRequiredAbove?: number;
  };
  comfyModelId?: string; // ComfyUI workflow hint (used when provider='comfyui'), e.g. 'ltx-video'
  mode: VideoGenerationMode[];
  qualityTier: QualityTier;
  speedTier: SpeedTier;
  priceTier: PriceTier;
  supportsAudio: boolean;
  supports1080p: boolean;
  supports4k: boolean;
  maxDurationSec: number;
  supportedDurations: number[];
  supportedAspectRatios: string[];
  supportedResolutions: string[];
  creditCost: number; // internal credits consumed per generation
  providerCostUsd: number; // actual cost to platform from provider
  fiatPriceUsd: number; // provider cost × 1.20 (LOAR's 20% take)
  loarPriceUsd: number; // provider cost × 1.20 (second price; users pay in credits)
  /**
   * Seconds of video the prices above cover, for providers that bill per
   * second. A longer clip is charged proportionally (see priceForDuration).
   * Unset means the price is per generation, whatever the duration.
   */
  pricedDurationSec?: number;
  isEnabled: boolean;
  isVisibleToUsers: boolean;
  /** True when the model is cataloged but not runnable yet (no provider credit). Shown in the UI as "Coming Soon" and excluded from dispatch. */
  comingSoon?: boolean;
  allowedPlans: string[]; // empty = all plans
  tags: string[];
  bestFor: string;
}

// ── Routing Types ─────────────────────────────────────────────────────

export type RoutingMode = 'auto' | 'manual';

export type RoutingReasonCode =
  | 'default_draft_model'
  | 'premium_final_render'
  | 'cheapest_eligible'
  | 'fastest_eligible'
  | 'best_quality_eligible'
  | 'provider_unavailable_fallback'
  | 'user_plan_restriction'
  | 'universe_preference_applied'
  | 'manual_user_selection';

export interface RoutingDecision {
  chosenModelId: string;
  reasonCode: RoutingReasonCode;
  providerCostUsd: number;
  fiatPriceUsd: number;
  loarPriceUsd: number;
  creditCost: number;
  fallbackModelIds: string[];
}

export interface RoutingInput {
  mode: VideoGenerationMode;
  durationSec: number;
  resolution: string;
  audio: boolean;
  userPlan?: string;
  universeId?: string;
  universePreferredModel?: string;
  qualityTarget?: QualityTier;
  costBudget?: 'low' | 'medium' | 'any';
  latencyPreference?: 'fast' | 'balanced' | 'quality';
}

// ── Generation Request/Record Types ───────────────────────────────────

export interface CreateVideoGenerationRequest {
  prompt: string;
  imageUrl?: string;
  mode: VideoGenerationMode;
  durationSec: number;
  resolution: string;
  aspectRatio?: string;
  audio?: boolean;
  routingMode: RoutingMode;
  selectedModelId?: string;
  allowFallback?: boolean;
  universeId?: string;
  negativePrompt?: string;
  // Model-specific params
  motionStrength?: number;
  cfgScale?: number;
  enablePromptExpansion?: boolean;
}

export interface VideoGenerationRecord {
  id: string;
  userId: string;
  universeId?: string;
  routingMode: RoutingMode;
  requestedModelId?: string;
  finalModelId: string;
  fallbackModelId?: string;
  provider: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  prompt: string;
  mode: VideoGenerationMode;
  durationSec: number;
  resolution: string;
  aspectRatio?: string;
  providerCostUsd: number;
  actualProviderCostUsd?: number;
  fiatPriceUsd: number;
  loarPriceUsd: number;
  creditsCharged: number;
  paymentMethod?: 'fiat' | 'crypto' | 'loar' | 'credits';
  marginUsd: number;
  latencyMs?: number;
  videoUrl?: string;
  failureReason?: string;
  routingReasonCode: RoutingReasonCode;
  createdAt: Date;
  completedAt?: Date;
}
