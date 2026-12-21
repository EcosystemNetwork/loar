/**
 * Shared types for the sandbox generator: models, sizes, aspect ratios,
 * generation kinds/modes and the option types derived from sandbox/constants.
 */
import {
  STYLE_PRESETS,
  RESTYLE_MODELS,
  INTERPOLATE_MULTIPLIERS,
  VIDEO_DURATIONS,
  VIDEO_RESOLUTIONS,
  OUTPAINT_ASPECTS,
} from '../components/sandbox/constants';

export type VideoModel =
  | 'fal-kling'
  | 'fal-wan25'
  | 'fal-veo3'
  | 'seedance'
  | 'seedance-fast'
  // Google-direct Veo models (registry ids — single dual-mode id per model)
  | 'veo-31-preview-google'
  | 'veo-31-fast-preview-google'
  | 'veo-31-lite-preview-google'
  | 'veo-30-google'
  | 'veo-30-fast-google'
  // Wan 2.2 on the user's own GPU, or on another member's (paid from GPU balance)
  | 'gpu-local'
  | 'gpu-shared';
export type ImageSize = 'landscape_16_9' | 'portrait_16_9' | 'square_hd';
export type AspectRatio = '16:9' | '9:16' | '1:1';

export type ReferenceMode = 'animate' | 'style';
export type GenKind = 'image' | 'video' | 'audio' | '3d-model';

export type SandboxMode = 'image' | 'video' | 'voice' | 'audio' | '3d' | 'talking';

export type StylePresetId = (typeof STYLE_PRESETS)[number]['id'];
export type RestyleModelId = (typeof RESTYLE_MODELS)[number]['id'];
export type InterpolateMultiplier = (typeof INTERPOLATE_MULTIPLIERS)[number];
export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number];
export type OutpaintAspect = (typeof OUTPAINT_ASPECTS)[number];
export type CameraIntensity = 'subtle' | 'standard' | 'pronounced';

export type EditOp =
  | 'upscale'
  | 'remove-bg'
  | 'relight'
  | 'outpaint'
  | 'restyle'
  | 'extend'
  | 'interpolate';

export type Generation = {
  id: string;
  kind: GenKind;
  prompt: string;
  status: 'generating' | 'done' | 'failed';
  imageUrl?: string;
  videoUrl?: string;
  audioUrl?: string;
  modelUrl?: string;
  thumbnailUrl?: string;
  sourceImageUrl?: string;
  referenceMode?: ReferenceMode;
  negativePrompt?: string;
  seed?: number;
  stylePresetId?: string;
  imageModel?: string;
  videoModel?: VideoModel;
  imageSize: ImageSize;
  aspectRatio: AspectRatio;
  videoDurationSec?: number;
  videoResolution?: VideoResolution;
  cameraPreset?: string;
  cameraIntensity?: CameraIntensity;
  videoAudio?: boolean;
  pollGenerationId?: string;
  /** How long the server may take on this job, when longer than the default wait. */
  pollMaxWaitMs?: number;
  /** Percentage reported by the renderer (own GPU only). */
  progress?: number;
  audioFlavor?: 'tts' | 'sfx' | 'music';
  error?: string;
  draftId?: string;
  draftSaveError?: string;
  retryCount?: number;
  /** True only for plain text/image→image|video runs that `retryGen` can faithfully replay.
   *  Edits, voice, audio, 3D and talking scenes are not replayable from a Generation alone. */
  retryable?: boolean;
  createdAt: number;
};

export interface DraftData {
  id: string;
  title: string;
  prompt: string;
  imageUrl: string | null;
  videoUrl: string | null;
  audioUrl?: string | null;
  audioFlavor?: 'tts' | 'sfx' | 'music' | null;
  modelUrl?: string | null;
  thumbnailUrl?: string | null;
  kind?: string | null;
  model: string | null;
  tags: string[];
  status: string;
  createdAt: string | null;
}
