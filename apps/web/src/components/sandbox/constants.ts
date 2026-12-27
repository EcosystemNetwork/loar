/**
 * Static option lists for the sandbox generator: style presets (with Create-tab
 * preview thumbnails), video/restyle
 * models and their registry IDs, durations, resolutions, camera presets,
 * relight presets, outpaint aspects, image sizes, edit-op labels and the
 * concurrency cap.
 */
export const STYLE_PRESETS = [
  {
    id: 'cinematic',
    image: '/create/styles/cinematic.webp',
    label: 'Cinematic',
    suffix: 'cinematic lighting, 35mm film, shallow depth of field, color graded',
    swatch: 'from-slate-700 via-violet-600 to-slate-900',
  },
  {
    id: 'photoreal',
    image: '/create/styles/photoreal.webp',
    label: 'Photoreal',
    suffix: 'hyperrealistic, sharp focus, natural lighting, DSLR photo, 8k',
    swatch: 'from-sky-200 via-slate-300 to-slate-500',
  },
  {
    id: 'anime',
    image: '/create/styles/anime.webp',
    label: 'Anime',
    suffix: 'anime style, vibrant colors, cel-shaded, expressive eyes, Studio Ghibli inspired',
    swatch: 'from-pink-400 via-fuchsia-400 to-indigo-500',
  },
  {
    id: 'manga',
    image: '/create/styles/manga.webp',
    label: 'Manga',
    suffix: 'black and white manga panel, ink lines, screentone shading, dynamic composition',
    swatch: 'from-neutral-200 via-neutral-500 to-neutral-900',
  },
  {
    id: 'comic',
    image: '/create/styles/comic.webp',
    label: 'Comic',
    suffix: 'western comic book art, bold ink outlines, halftone dots, dramatic shading',
    swatch: 'from-yellow-400 via-red-500 to-blue-600',
  },
  {
    id: 'pixar',
    image: '/create/styles/pixar.webp',
    label: '3D Render',
    suffix:
      'pixar-style 3D render, soft global illumination, subsurface scattering, expressive character',
    swatch: 'from-orange-300 via-rose-400 to-sky-400',
  },
  {
    id: 'watercolor',
    image: '/create/styles/watercolor.webp',
    label: 'Watercolor',
    suffix: 'soft watercolor painting, paper texture, bleeding edges, pastel palette',
    swatch: 'from-blue-200 via-purple-200 to-rose-200',
  },
  {
    id: 'oil',
    image: '/create/styles/oil.webp',
    label: 'Oil Painting',
    suffix: 'classical oil painting, visible brushstrokes, rich impasto, chiaroscuro lighting',
    swatch: 'from-violet-700 via-red-800 to-neutral-900',
  },
  {
    id: 'pixel',
    image: '/create/styles/pixel.webp',
    label: 'Pixel Art',
    suffix: '16-bit pixel art, limited palette, crisp pixels, retro game sprite',
    swatch: 'from-lime-400 via-emerald-500 to-teal-700',
  },
  {
    id: 'cyberpunk',
    image: '/create/styles/cyberpunk.webp',
    label: 'Cyberpunk',
    suffix: 'cyberpunk neon, rain-slick streets, holographic signs, cinematic rim lighting',
    swatch: 'from-fuchsia-500 via-purple-700 to-cyan-500',
  },
  {
    id: 'noir',
    image: '/create/styles/noir.webp',
    label: 'Film Noir',
    suffix: 'black and white film noir, harsh shadows, venetian blind lighting, 1940s mood',
    swatch: 'from-neutral-300 via-neutral-600 to-black',
  },
  {
    id: 'fantasy',
    image: '/create/styles/fantasy.webp',
    label: 'High Fantasy',
    suffix: 'epic fantasy concept art, painterly style, golden hour, mythic scale',
    swatch: 'from-violet-300 via-fuchsia-500 to-purple-700',
  },
  {
    id: 'studio',
    image: '/create/styles/studio.webp',
    label: 'Studio Portrait',
    suffix: 'studio portrait photography, softbox lighting, plain backdrop, sharp eyes',
    swatch: 'from-neutral-100 via-neutral-300 to-neutral-500',
  },
  {
    id: 'lowpoly',
    image: '/create/styles/lowpoly.webp',
    label: 'Low Poly',
    suffix: 'low poly 3D, flat shading, geometric facets, minimal palette',
    swatch: 'from-teal-400 via-cyan-500 to-blue-600',
  },
  {
    id: 'isometric',
    image: '/create/styles/isometric.webp',
    label: 'Isometric',
    suffix: 'isometric illustration, clean vector shapes, soft shadows, game asset',
    swatch: 'from-violet-300 via-indigo-400 to-blue-500',
  },
  {
    id: 'vaporwave',
    image: '/create/styles/vaporwave.webp',
    label: 'Vaporwave',
    suffix: 'vaporwave aesthetic, pastel pink and cyan, retro grid, 1990s VHS feel',
    swatch: 'from-pink-400 via-purple-500 to-cyan-400',
  },
] as const;

export const RESTYLE_MODELS = [
  { id: 'restyle-wan-v2v', label: 'WAN v2v' },
  { id: 'restyle-kling-v2v', label: 'Kling v2v (premium)' },
] as const;

export const INTERPOLATE_MULTIPLIERS = [2, 4, 8] as const;
export const VIDEO_DURATIONS = [3, 5, 8, 10] as const;
export const VIDEO_RESOLUTIONS = ['480p', '720p', '1080p'] as const;
/** What each kind of model can render. GPU models run Wan 2.2 5B, which tops out at 720p. */
export const CLOUD_VIDEO_RESOLUTIONS = ['720p', '1080p'] as const;
export const GPU_VIDEO_RESOLUTIONS = ['480p', '720p'] as const;

export const CAMERA_PRESET_OPTIONS = [
  { id: '', label: 'No motion preset' },
  { id: 'locked', label: 'Locked' },
  { id: 'handheld_subtle', label: 'Handheld' },
  { id: 'dolly_in_slow', label: 'Dolly In (slow)' },
  { id: 'dolly_in_fast', label: 'Dolly In (fast)' },
  { id: 'dolly_out_slow', label: 'Dolly Out (slow)' },
  { id: 'dolly_out_fast', label: 'Dolly Out (fast)' },
  { id: 'pan_left', label: 'Pan Left' },
  { id: 'pan_right', label: 'Pan Right' },
  { id: 'tilt_up', label: 'Tilt Up' },
  { id: 'tilt_down', label: 'Tilt Down' },
  { id: 'orbit_left_slow', label: 'Orbit Left' },
  { id: 'orbit_right_slow', label: 'Orbit Right' },
  { id: 'orbit_right_fast', label: 'Orbit Right (fast)' },
  { id: 'crane_up', label: 'Crane Up' },
  { id: 'crane_down', label: 'Crane Down' },
  { id: 'whip_pan_right', label: 'Whip Pan' },
  { id: 'crash_zoom', label: 'Crash Zoom' },
  { id: 'walk_up', label: 'Walk Up (POV)' },
  { id: 'bullet_time', label: 'Trick: Bullet Time' },
  { id: 'dolly_zoom', label: 'Trick: Dolly Zoom' },
  { id: 'fpv_dive', label: 'Trick: FPV Dive' },
  { id: 'orbit_360', label: 'Trick: 360° Orbit' },
  { id: 'fly_through', label: 'Trick: Fly-Through' },
  { id: 'snorricam', label: 'Trick: Body Cam' },
  { id: 'earth_zoom_out', label: 'Trick: Earth Zoom-Out' },
  { id: 'rack_focus', label: 'Trick: Rack Focus' },
  { id: 'super_dolly', label: 'Trick: Super Dolly' },
  { id: 'crash_zoom_out', label: 'Trick: Snap Zoom Out' },
  { id: 'car_mount', label: 'Trick: Car Mount' },
  { id: 'head_tracking', label: 'Trick: Lead Track' },
] as const;

export const QUICK_RELIGHT_PRESETS = [
  { id: 'golden-hour', label: 'Golden Hour' },
  { id: 'neon-night', label: 'Neon Night' },
  { id: 'moonlit-alley', label: 'Moonlit Alley' },
  { id: 'stage-interview', label: 'Studio' },
  { id: 'warm-tavern', label: 'Warm Tavern' },
  { id: 'cold-wasteland', label: 'Cold Wasteland' },
  { id: 'cinematic-noir', label: 'Noir' },
  { id: 'volumetric-cathedral', label: 'God Rays' },
] as const;

export const OUTPAINT_ASPECTS = ['1:1', '4:5', '16:9', '9:16', '21:9'] as const;

import type { VideoModel } from '@/types/sandbox.types';
export const VIDEO_MODELS: { value: VideoModel; label: string; badge?: string }[] = [
  { value: 'seedance', label: 'Seedance 2.0', badge: 'Free' },
  { value: 'seedance-fast', label: 'Seedance 2.0 Fast', badge: 'Free' },
  { value: 'fal-kling', label: 'Kling 2.5' },
  { value: 'fal-wan25', label: 'Wan 2.5' },
  { value: 'fal-veo3', label: 'Veo 3 (via FAL)' },
  // Google-direct Veo (native audio, up to 4K) — routed through generation.generate's google branch.
  { value: 'veo-31-preview-google', label: 'Veo 3.1 (Google)', badge: '4K' },
  { value: 'veo-31-fast-preview-google', label: 'Veo 3.1 Fast (Google)', badge: '4K' },
  { value: 'veo-31-lite-preview-google', label: 'Veo 3.1 Lite (Google)' },
  { value: 'veo-30-google', label: 'Veo 3.0 (Google)' },
  { value: 'veo-30-fast-google', label: 'Veo 3.0 Fast (Google)' },
  { value: 'gpu-local', label: 'Wan 2.2 (My GPU)', badge: 'Free' },
  { value: 'gpu-shared', label: 'Wan 2.2 (Shared GPU)' },
];

/** Models rendered by a member's ComfyUI rather than a cloud API. */
export const GPU_VIDEO_MODELS = new Set<VideoModel>(['gpu-local', 'gpu-shared']);

export const VALID_VIDEO_MODELS = new Set<VideoModel>(VIDEO_MODELS.map((m) => m.value));
export const SEEDANCE_MODELS = new Set<VideoModel>(['seedance', 'seedance-fast']);

// Models that can run text-to-video without a reference image. Seedance + Google-direct
// Veo all support native t2v; the FAL kling/wan/veo3 registry entries are i2v-only here.
export const T2V_CAPABLE_MODELS = new Set<VideoModel>([
  'seedance',
  'seedance-fast',
  'veo-31-preview-google',
  'veo-31-fast-preview-google',
  'veo-31-lite-preview-google',
  'veo-30-google',
  'veo-30-fast-google',
  'gpu-local',
  'gpu-shared',
]);

export const IMAGE_SIZES = [
  { value: 'landscape_16_9', label: '16:9 Landscape' },
  { value: 'portrait_16_9', label: '9:16 Portrait' },
  { value: 'square_hd', label: '1:1 Square' },
] as const;

export const MODEL_REGISTRY_MAP: Record<VideoModel, { t2v: string; i2v: string }> = {
  seedance: { t2v: 'seedance2-t2v', i2v: 'seedance2-i2v' },
  'seedance-fast': { t2v: 'seedance2-fast-t2v', i2v: 'seedance2-fast-i2v' },
  'fal-kling': { t2v: 'kling-t2v', i2v: 'kling-i2v' },
  'fal-wan25': { t2v: 'wan25-t2v', i2v: 'wan25-i2v' },
  'fal-veo3': { t2v: 'veo31-t2v', i2v: 'veo31-i2v' },
  // Google-direct: one dual-mode registry id serves both t2v and i2v.
  'veo-31-preview-google': { t2v: 'veo-31-preview-google', i2v: 'veo-31-preview-google' },
  'veo-31-fast-preview-google': {
    t2v: 'veo-31-fast-preview-google',
    i2v: 'veo-31-fast-preview-google',
  },
  'veo-31-lite-preview-google': {
    t2v: 'veo-31-lite-preview-google',
    i2v: 'veo-31-lite-preview-google',
  },
  'veo-30-google': { t2v: 'veo-30-google', i2v: 'veo-30-google' },
  'veo-30-fast-google': { t2v: 'veo-30-fast-google', i2v: 'veo-30-fast-google' },
  'gpu-local': { t2v: 'comfy-wan-t2v', i2v: 'comfy-wan-i2v' },
  // Shared GPUs take text prompts only; the server refuses a start frame with a clear message.
  'gpu-shared': { t2v: 'shared-wan-t2v', i2v: 'shared-wan-t2v' },
};

/**
 * Reverse of MODEL_REGISTRY_MAP: map a stored registry model id (as recorded
 * in lineage/generation history) back to the console's video model family.
 * Used by Remix to reopen a generation with the same model selected.
 */
export function videoModelFromRegistryId(modelId: string | null | undefined): VideoModel | null {
  if (!modelId) return null;
  for (const [family, ids] of Object.entries(MODEL_REGISTRY_MAP) as Array<
    [VideoModel, { t2v: string; i2v: string }]
  >) {
    if (ids.t2v === modelId || ids.i2v === modelId) return family;
  }
  return null;
}

export type EditOp =
  | 'upscale'
  | 'remove-bg'
  | 'relight'
  | 'outpaint'
  | 'restyle'
  | 'extend'
  | 'interpolate';
export const EDIT_OP_LABELS: Record<EditOp, string> = {
  upscale: '4× Upscale',
  'remove-bg': 'Remove BG',
  relight: 'Relight',
  outpaint: 'Outpaint',
  restyle: 'Restyle',
  extend: 'Extend',
  interpolate: 'Smooth Motion',
};

export const MAX_CONCURRENT_GENS = 12;
export const MAX_RETRIES_PER_GEN = 2;
export const QUEUE_STORAGE_KEY = 'loar:sandbox:queue:v1';
export const QUEUE_MAX_PERSISTED = 50;
/** How long the "Undo" toast stays up after dismissing a card. */
export const UNDO_WINDOW_MS = 6000;
export const ENTITY_RESULTS_STORAGE_KEY = 'loar:sandbox:entityResults:v1';
export const ENTITY_RESULTS_MAX_PERSISTED = 50;
export const SANDBOX_TABS: { id: any; label: string; hint: string }[] = [
  { id: 'image', label: 'Image', hint: 'text→image, image→image, edits' },
  { id: 'video', label: 'Video', hint: 'text→video, image→video, v2v, extend' },
  { id: 'voice', label: 'Voice', hint: 'TTS + sound effects' },
  { id: 'audio', label: 'Audio', hint: 'music + ambient (text→music)' },
  { id: '3d', label: '3D', hint: 'text→3D and image→3D' },
  { id: 'talking', label: 'Talking', hint: 'image + dialogue → lip-synced clip' },
];
export const VARIATION_OPTIONS = [1, 2, 4, 10] as const;
