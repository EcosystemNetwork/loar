/**
 * Models creators can order on shared GPUs, their prices, and what may be
 * asked of each. Mirrors apps/cli/src/gpu-models.ts, which holds the graphs
 * and files; models.test.ts keeps the two in step.
 */
import { z } from 'zod';
import { GpuAgentError } from './errors';
import { MICROS, type CommunityTerms } from './money';
import { hostSharePercent } from './community';

export type SharedKind = 'image' | 'video' | 'music';
/**
 * Jobs that are not in the studio. Voice never runs on a stranger's GPU. A storyboard
 * does only when its creator allows it (see storyboardTerms).
 */
export type GpuKind = SharedKind | 'voice' | 'storyboard' | 'text';

export interface SharedModel {
  id: string;
  label: string;
  kind: SharedKind;
  blurb: string;
  /** Benchmarked and checked by eye. Untested models are hidden unless GPU_COMMUNITY_UNTESTED=true. */
  tested: boolean;
}

export const SHARED_MODELS = [
  {
    id: 'flux2-klein-4b',
    label: 'FLUX.2 klein',
    kind: 'image',
    blurb: 'Fast images.',
    tested: true,
  },
  {
    id: 'z-image-turbo',
    label: 'Z-Image Turbo',
    kind: 'image',
    blurb: 'Photo-real images with readable text.',
    tested: true,
  },
  {
    id: 'wan21-1.3b-t2v',
    label: 'Wan 2.1 small',
    kind: 'video',
    blurb: 'Basic 480p clips, 5 seconds.',
    tested: false,
  },
  {
    id: 'wan22-5b-fast-t2v',
    label: 'Wan 2.2 fast',
    kind: 'video',
    blurb: '480p or 720p clips with good motion, 5 seconds.',
    tested: true,
  },
  {
    id: 'ace-step-1.5',
    label: 'ACE-Step 1.5',
    kind: 'music',
    blurb: 'Songs and instrumentals, with or without lyrics.',
    tested: true,
  },
] as const satisfies readonly SharedModel[];

export type SharedModelId = (typeof SHARED_MODELS)[number]['id'];
export const SHARED_MODEL_IDS = SHARED_MODELS.map((m) => m.id) as [
  SharedModelId,
  ...SharedModelId[],
];

export const sharedModel = (id: string): SharedModel | undefined =>
  (SHARED_MODELS as readonly SharedModel[]).find((m) => m.id === id);

const showUntested = () => process.env.GPU_COMMUNITY_UNTESTED === 'true';
/** Models creators may order now. */
export const offeredModels = (): SharedModel[] =>
  (SHARED_MODELS as readonly SharedModel[]).filter((m) => m.tested || showUntested());

/**
 * Models that run only on the caller's own GPU. Voice stays off shared GPUs:
 * a cloned voice sample is too personal to send to a stranger's machine.
 * Storyboards are not sold in the studio either, but /storyboard may send one to
 * a shared GPU if its creator allows it.
 */
export const LOCAL_MODELS = [
  { id: 'kokoro-82m', label: 'Kokoro', kind: 'voice' },
  { id: 'chatterbox', label: 'Chatterbox', kind: 'voice' },
  { id: 'blender-storyboard', label: '3D storyboards', kind: 'storyboard' },
  { id: 'qwen3.5-4b-q4', label: 'Qwen 3.5 4B', kind: 'text' },
] as const satisfies readonly { id: string; label: string; kind: GpuKind }[];
export type LocalModelId = (typeof LOCAL_MODELS)[number]['id'];

export const kindOfWorkflow = (id: string): GpuKind =>
  sharedModel(id)?.kind ?? LOCAL_MODELS.find((m) => m.id === id)?.kind ?? 'video';

/** Kokoro's preset voices; mirrors KOKORO_VOICES in apps/cli/src/gpu-voice.ts. */
export const KOKORO_VOICES = [
  { id: 'af_heart', name: 'Heart', gender: 'female', accent: 'US' },
  { id: 'af_bella', name: 'Bella', gender: 'female', accent: 'US' },
  { id: 'af_nicole', name: 'Nicole (whisper)', gender: 'female', accent: 'US' },
  { id: 'af_sarah', name: 'Sarah', gender: 'female', accent: 'US' },
  { id: 'am_adam', name: 'Adam', gender: 'male', accent: 'US' },
  { id: 'am_michael', name: 'Michael', gender: 'male', accent: 'US' },
  { id: 'am_fenrir', name: 'Fenrir', gender: 'male', accent: 'US' },
  { id: 'bf_emma', name: 'Emma', gender: 'female', accent: 'UK' },
  { id: 'bf_isabella', name: 'Isabella', gender: 'female', accent: 'UK' },
  { id: 'bm_george', name: 'George', gender: 'male', accent: 'UK' },
  { id: 'bm_lewis', name: 'Lewis', gender: 'male', accent: 'UK' },
] as const;
export type KokoroVoiceId = (typeof KOKORO_VOICES)[number]['id'];

/** What the agent's voice engine reads (VoiceParams in gpu-voice.ts). */
export interface VoiceJobParams {
  text: string;
  voice: string;
  speed: number;
  exaggeration: number;
  seed: number;
}
/** What the agent's Blender engine reads (StoryboardParams in gpu-blender.ts). */
export interface StoryboardJobParams {
  /** Scene spec as JSON text: Firestore cannot store its nested arrays. */
  specJson: string;
  shots: number;
  /** Panel size, so a shared GPU's uploads can be checked. The agent ignores it. */
  width?: number;
  height?: number;
}
/** What the agent's text engine reads (TextParams in gpu-text.ts). */
export interface TextJobParams {
  requests: Array<{
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    maxTokens: number;
    temperature: number;
    json: boolean;
    /** JSON Schema the answer must match, as text: Firestore limits nesting. Apps before 0.1.5 ignore it. */
    schemaJson?: string;
  }>;
}
/** What it sends back: one answer per request, in order. */
export const textAnswers = z.object({
  answers: z
    .array(
      z.object({
        text: z.string().max(20_000),
        ms: z.number().min(0),
        promptTokens: z.number().int().min(0),
        tokens: z.number().int().min(0),
      })
    )
    .min(1)
    .max(20),
});
export type TextAnswer = z.infer<typeof textAnswers>['answers'][number];
export const fpsOfWorkflow = (id: string) => (id === 'wan21-1.3b-t2v' ? 16 : 24);

// ── What a creator may ask for ───────────────────────────────────────────

const prompt = z.string().trim().min(3).max(2000);

/** Image sizes in 16-pixel blocks, about one megapixel each. */
export const IMAGE_SIZES = {
  '1:1': [1024, 1024],
  '16:9': [1344, 768],
  '9:16': [768, 1344],
  '4:3': [1152, 896],
  '3:4': [896, 1152],
} as const;

/** Video sizes per model. Wan 2.1 small makes 480p only. */
const VIDEO_SIZES = {
  '480p': { '16:9': [832, 480], '9:16': [480, 832], '1:1': [640, 640] },
  '720p': { '16:9': [1280, 704], '9:16': [704, 1280], '1:1': [960, 960] },
} as const;

export const sharedOrderSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('image'),
    modelId: z.enum(['flux2-klein-4b', 'z-image-turbo']),
    prompt,
    aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']).default('1:1'),
    upscale: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('video'),
    modelId: z.enum(['wan21-1.3b-t2v', 'wan22-5b-fast-t2v']),
    prompt,
    negativePrompt: z.string().trim().max(1000).optional(),
    aspectRatio: z.enum(['16:9', '9:16', '1:1']).default('16:9'),
    resolution: z.enum(['480p', '720p']).default('480p'),
  }),
  z.object({
    kind: z.literal('music'),
    modelId: z.literal('ace-step-1.5'),
    /** Style, mood and instruments. */
    prompt: z.string().trim().min(3).max(500),
    lyrics: z.string().trim().max(3000).optional(),
    seconds: z.number().int().min(10).max(240).default(60),
    bpm: z.number().int().min(60).max(180).default(100),
  }),
]);
export type SharedOrder = z.infer<typeof sharedOrderSchema>;

export interface ImageJobParams {
  prompt: string;
  width: number;
  height: number;
  seed: number;
  upscale: boolean;
}
export interface MusicJobParams {
  tags: string;
  lyrics: string;
  seconds: number;
  bpm: number;
  seed: number;
}

const DEFAULT_NEGATIVE = 'low quality, worst quality, deformed, distorted, blurry, jpeg artifacts';

/** Text a host's machine will read, for the prompt filter. */
export const orderText = (o: SharedOrder) =>
  o.kind === 'music'
    ? `${o.prompt} ${o.lyrics ?? ''}`
    : o.kind === 'video'
      ? `${o.prompt} ${o.negativePrompt ?? ''}`
      : o.prompt;

/** The params the agent's graph takes. Seeds are picked here, never by the creator. */
export function orderParams(o: SharedOrder, seed: number) {
  if (o.kind === 'image') {
    const [width, height] = IMAGE_SIZES[o.aspectRatio];
    return { prompt: o.prompt, width, height, seed, upscale: o.upscale } satisfies ImageJobParams;
  }
  if (o.kind === 'music') {
    return {
      tags: o.prompt,
      lyrics: o.lyrics?.trim() || '[instrumental]',
      seconds: o.seconds,
      bpm: o.bpm,
      seed,
    } satisfies MusicJobParams;
  }
  if (o.modelId === 'wan21-1.3b-t2v' && o.resolution !== '480p') {
    throw new GpuAgentError(400, 'Wan 2.1 small makes 480p clips only.');
  }
  const [width, height] = VIDEO_SIZES[o.resolution][o.aspectRatio];
  const fps = fpsOfWorkflow(o.modelId);
  return {
    prompt: o.prompt,
    negativePrompt: o.negativePrompt || DEFAULT_NEGATIVE,
    width,
    height,
    // Wan's temporal VAE needs 4n+1 frames: 5 seconds.
    length: Math.round((5 * fps) / 4) * 4 + 1,
    seed,
  };
}

// ── Prices ───────────────────────────────────────────────────────────────

/** Default prices in USD. Each can be overridden with GPU_COMMUNITY_PRICE_<KEY>_USD. */
export const DEFAULT_PRICES_USD = {
  FLUX2_KLEIN_IMAGE: 0.003,
  Z_IMAGE_IMAGE: 0.004,
  UPSCALE: 0.002,
  WAN21_480P: 0.008,
  '480P': 0.0125,
  '720P': 0.025,
  MUSIC_PER_30S: 0.004,
} as const;
type PriceKey = keyof typeof DEFAULT_PRICES_USD;

function priceUsd(key: PriceKey): number {
  const raw = process.env[`GPU_COMMUNITY_PRICE_${key}_USD`];
  const n = raw ? Number(raw) : NaN;
  // A typo here would misprice every job, so fall back rather than guess.
  return Number.isFinite(n) && n > 0 && n <= 10 ? n : DEFAULT_PRICES_USD[key];
}

/** Price of one order, and the host's cut. Fixed on the job when it is queued. */
export function orderTerms(o: SharedOrder): CommunityTerms {
  let usd: number;
  if (o.kind === 'image') {
    usd = priceUsd(o.modelId === 'flux2-klein-4b' ? 'FLUX2_KLEIN_IMAGE' : 'Z_IMAGE_IMAGE');
    if (o.upscale) usd += priceUsd('UPSCALE');
  } else if (o.kind === 'music') {
    usd = priceUsd('MUSIC_PER_30S') * Math.ceil(o.seconds / 30);
  } else if (o.modelId === 'wan21-1.3b-t2v') {
    usd = priceUsd('WAN21_480P');
  } else {
    usd = priceUsd(o.resolution === '720p' ? '720P' : '480P');
  }
  const priceMicros = Math.round(usd * MICROS);
  return { priceMicros, hostMicros: Math.floor((priceMicros * hostSharePercent()) / 100) };
}

/**
 * What a host earns for a storyboard. LOAR pays, so the creator's price is zero.
 * Null until GPU_COMMUNITY_STORYBOARD_SHOT_USD is set: nobody works unpaid, and
 * LOAR never spends an amount its operator did not choose.
 */
export function storyboardTerms(shots: number): CommunityTerms | null {
  const usd = Number(process.env.GPU_COMMUNITY_STORYBOARD_SHOT_USD);
  if (!Number.isFinite(usd) || usd <= 0 || usd > 0.1) return null;
  return { priceMicros: 0, hostMicros: Math.round(usd * MICROS) * shots };
}

/** Starting prices shown next to each model. */
export function startingPriceMicros(id: SharedModelId): number {
  const base: Record<SharedModelId, SharedOrder> = {
    'flux2-klein-4b': {
      kind: 'image',
      modelId: id as never,
      prompt: 'x',
      aspectRatio: '1:1',
      upscale: false,
    },
    'z-image-turbo': {
      kind: 'image',
      modelId: id as never,
      prompt: 'x',
      aspectRatio: '1:1',
      upscale: false,
    },
    'wan21-1.3b-t2v': {
      kind: 'video',
      modelId: id as never,
      prompt: 'x',
      aspectRatio: '16:9',
      resolution: '480p',
    },
    'wan22-5b-fast-t2v': {
      kind: 'video',
      modelId: id as never,
      prompt: 'x',
      aspectRatio: '16:9',
      resolution: '480p',
    },
    'ace-step-1.5': { kind: 'music', modelId: 'ace-step-1.5', prompt: 'x', seconds: 30, bpm: 100 },
  };
  return orderTerms(base[id]).priceMicros;
}
