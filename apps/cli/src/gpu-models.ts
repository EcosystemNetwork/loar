/**
 * Every model a shared GPU can offer, what card it needs, and the only graph
 * it runs. LOAR sends a workflow id and checked values, never a graph.
 *
 * The desktop app downloads `files` for the models a card can run; the agent
 * reports the ids it is ready for; the server sends only jobs for those ids.
 *
 * `minVramGb` and `tested` come from capped runs on a 16 GB RTX 3080 Ti
 * (~/.cache/loar-model-bench). A model with `tested: false` is not offered yet.
 */
import { buildGraph as buildWanGraph, FAST_WORKFLOW, type JobParams } from './gpu-workflows.js';
import type { StoryboardParams } from './gpu-blender.js';
import type { TextParams } from './gpu-text.js';
import type { VoiceEngine, VoiceParams } from './gpu-voice.js';

export type ModelKind = 'image' | 'video' | 'music' | 'voice' | 'storyboard' | 'text';
export type ModelFolder = 'diffusion_models' | 'text_encoders' | 'vae' | 'loras' | 'upscale_models';

export interface ModelFile {
  folder: ModelFolder;
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

export interface GpuModel {
  /** Sent on jobs and reported by agents. Never rename one: queued jobs carry it. */
  id: string;
  label: string;
  kind: ModelKind;
  /** One line a creator sees when choosing. */
  blurb: string;
  licence: 'apache-2.0' | 'bsd-3-clause' | 'mit' | 'gpl-3.0';
  /** Smallest NVIDIA card it runs on at its default size. */
  minVramGb: number;
  /** Run on a capped card and checked by eye. */
  tested: boolean;
  files: ModelFile[];
  /** ComfyUI nodes the graph needs beyond the loaders. */
  nodes: string[];
  /**
   * Runs outside ComfyUI (gpu-voice.ts, gpu-blender.ts, gpu-text.ts), so
   * `files` and `nodes` are empty: `loar gpu voice|blender|text install` fetches it.
   * Own GPU only.
   */
  engine?: VoiceEngine | 'blender' | 'llama';
}

const HF = 'https://huggingface.co/Comfy-Org';
const KLEIN = `${HF}/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files`;
const ZIMG = `${HF}/Z-Image-Turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files`;
const WAN21 = `${HF}/Wan-2.1/resolve/d6258323e18f14c60d37899da97ca555f3118259/split_files`;
const WAN22 = `${HF}/Wan-2.2/resolve/5df3a4a3ed0628002308022198249dbbbd045d09/split_files`;
const ACE = `${HF}/ACE-Step-1.5/resolve/371bb1680f8c88d8c1083f6ffb6330d3d55bff76/split_files`;

const file = (
  folder: ModelFolder,
  base: string,
  name: string,
  bytes: number,
  sha256: string
): ModelFile => ({ folder, name, url: `${base}/${folder}/${name}`, bytes, sha256 });

const QWEN_3_4B = file(
  'text_encoders',
  ZIMG,
  'qwen_3_4b_fp8_mixed.safetensors',
  5_631_994_051,
  '72450b19758172c5a7273cf7de729d1c17e7f434a104a00167624cba94f68f15'
);
const UMT5 = file(
  'text_encoders',
  WAN22,
  'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  6_735_906_897,
  'c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68'
);
/** Optional 4x step on image jobs. 67 MB, so every image model carries it. */
export const UPSCALER: ModelFile = {
  folder: 'upscale_models',
  name: 'RealESRGAN_x4plus.safetensors',
  url: 'https://huggingface.co/Comfy-Org/Real-ESRGAN/resolve/5fd49b7b278836f48af63ecd314d0f98ab336105/RealESRGAN_x4plus.safetensors',
  bytes: 66_857_836,
  sha256: '37f9a931c215f040aa6d50f711f2cb115f713c46df1d0d6469a8bd7bfe9a60bb',
};
const WAN5_FILES: ModelFile[] = [
  file(
    'diffusion_models',
    WAN22,
    'wan2.2_ti2v_5B_fp16.safetensors',
    9_999_658_848,
    '456f901338bd9eadbded3828b819109a9b68e8a525ca5cf8d0049a69fcfeca1e'
  ),
  UMT5,
  file(
    'vae',
    WAN22,
    'wan2.2_vae.safetensors',
    1_409_400_960,
    'e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156'
  ),
];

export const MODELS = [
  {
    id: 'flux2-klein-4b',
    label: 'FLUX.2 klein',
    kind: 'image',
    blurb: 'Fast images, about a second on a big card.',
    licence: 'apache-2.0',
    minVramGb: 8,
    tested: true,
    nodes: ['Flux2Scheduler', 'EmptyFlux2LatentImage', 'CFGGuider', 'SamplerCustomAdvanced'],
    files: [
      file(
        'diffusion_models',
        KLEIN,
        'flux-2-klein-4b.safetensors',
        7_751_105_712,
        'ec3d4e733a771f61c052fb4856c48b336c55eaf2c65487c2a1faeb9bbda7a343'
      ),
      QWEN_3_4B,
      file(
        'vae',
        KLEIN,
        'flux2-vae.safetensors',
        336_211_292,
        '868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3'
      ),
      UPSCALER,
    ],
  },
  {
    id: 'z-image-turbo',
    label: 'Z-Image Turbo',
    kind: 'image',
    blurb: 'Photo-real images with readable text.',
    licence: 'apache-2.0',
    minVramGb: 8,
    tested: true,
    nodes: ['ModelSamplingAuraFlow', 'EmptySD3LatentImage'],
    files: [
      file(
        'diffusion_models',
        ZIMG,
        'z_image_turbo_nvfp4.safetensors',
        4_509_509_600,
        'a553c889dbcb910de4c98293237573219a37007c1074a3f04576646a088bd5c8'
      ),
      QWEN_3_4B,
      file(
        'vae',
        ZIMG,
        'ae.safetensors',
        335_304_388,
        'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38'
      ),
      UPSCALER,
    ],
  },
  {
    id: 'wan21-1.3b-t2v',
    label: 'Wan 2.1 small',
    kind: 'video',
    blurb: 'Basic 480p clips. Runs on smaller cards.',
    licence: 'apache-2.0',
    minVramGb: 8,
    tested: false,
    nodes: ['EmptyHunyuanLatentVideo', 'CreateVideo', 'SaveVideo'],
    files: [
      file(
        'diffusion_models',
        WAN21,
        'wan2.1_t2v_1.3B_fp16.safetensors',
        2_838_303_560,
        'be531024cd9018cb5b48c40cfbb6a6191645b1c792eb8bf4f8c1c6e10f924dc5'
      ),
      UMT5,
      file(
        'vae',
        WAN22,
        'wan_2.1_vae.safetensors',
        253_815_318,
        '2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b'
      ),
    ],
  },
  {
    id: FAST_WORKFLOW,
    label: 'Wan 2.2 fast',
    kind: 'video',
    blurb: '480p and 720p clips with good motion.',
    licence: 'apache-2.0',
    minVramGb: 16,
    tested: true,
    nodes: ['Wan22ImageToVideoLatent', 'ManualSigmas', 'SamplerCustom', 'CreateVideo', 'SaveVideo'],
    files: [
      ...WAN5_FILES,
      {
        folder: 'loras',
        name: 'Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors',
        url: 'https://huggingface.co/Kijai/WanVideo_comfy/resolve/8260d429d19fd7a72304cad059160b95d843913f/FastWan/Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors',
        bytes: 660_874_456,
        sha256: '79290493711b022e1c6e655d803715cd8a91a75cdb139856cad46f354e2f681c',
      },
    ],
  },
  {
    id: 'ace-step-1.5',
    label: 'ACE-Step 1.5',
    kind: 'music',
    blurb: 'Songs and instrumentals up to 4 minutes, with lyrics.',
    licence: 'apache-2.0',
    minVramGb: 8,
    tested: true,
    nodes: [
      'TextEncodeAceStepAudio1.5',
      'EmptyAceStep1.5LatentAudio',
      'VAEDecodeAudio',
      'SaveAudioMP3',
    ],
    files: [
      file(
        'diffusion_models',
        ACE,
        'acestep_v1.5_turbo.safetensors',
        4_787_825_604,
        '3f6e0797fad420a39bd33979eb6e840e30989e34a3794e843d23b60ec6e422d7'
      ),
      file(
        'text_encoders',
        ACE,
        'qwen_0.6b_ace15.safetensors',
        1_191_588_248,
        'fd4590c82153b8ddb67e15a2e7aaa8afa8b83a858c8a9b82a4831063156aa7a7'
      ),
      file(
        'text_encoders',
        ACE,
        'qwen_1.7b_ace15.safetensors',
        3_708_523_360,
        'ed63e9247d1f55f3ace04fa11e95b085fc82d459c82c5626f0b2e37b91ebd710'
      ),
      file(
        'vae',
        ACE,
        'ace_1.5_vae.safetensors',
        337_431_732,
        '6de92e3a862acd287e08b024ac90f0783a8635451b728721a33ff03565bcb2bb'
      ),
    ],
  },
  // ── Voice: not ComfyUI. Installed by `loar gpu voice install`, own GPU only. ──
  {
    id: 'kokoro-82m',
    label: 'Kokoro',
    kind: 'voice',
    blurb: 'Fast, natural speech in preset voices. Runs on any card.',
    licence: 'apache-2.0',
    minVramGb: 2,
    // 2026-12-21, RTX 3080 Ti laptop: ~5s per line cold, Whisper read it back exactly.
    tested: true,
    engine: 'kokoro',
    nodes: [],
    files: [],
  },
  {
    id: 'chatterbox',
    label: 'Chatterbox',
    kind: 'voice',
    blurb: 'Speaks in any voice from a short sample. Watermarked.',
    licence: 'mit',
    minVramGb: 6,
    // 2026-12-21, RTX 3080 Ti laptop: ~4 GB peak, Whisper read it back exactly,
    // and the copy matched its sample (speaker similarity 0.97, default voice 0.57).
    tested: true,
    engine: 'chatterbox',
    nodes: [],
    files: [],
  },
  {
    id: 'blender-storyboard',
    label: '3D storyboards',
    kind: 'storyboard',
    blurb: 'Stages a scene in Blender, one panel per shot.',
    licence: 'gpl-3.0',
    minVramGb: 4,
    // Not yet run on a real card. Installing it renders a test panel, and a
    // machine reports it only after that works.
    tested: false,
    engine: 'blender',
    nodes: [],
    files: [],
  },
  {
    id: 'qwen3.5-4b-q4',
    label: 'Qwen 3.5 4B',
    kind: 'text',
    blurb: "Speaks as a character the way a game could on the player's own computer.",
    licence: 'apache-2.0',
    minVramGb: 6,
    // Not yet run on a real card. Installing it has the model say a line, and a
    // machine reports it only after that works.
    tested: false,
    engine: 'llama',
    nodes: [],
    files: [],
  },
] as const satisfies readonly GpuModel[];

export type ModelId = (typeof MODELS)[number]['id'];
export const MODEL_IDS = MODELS.map((m) => m.id) as ModelId[];

/** The file a finished job produces. The agent uploads only this type. */
export const OUTPUT = {
  image: { ext: '.png', mime: 'image/png' },
  video: { ext: '.mp4', mime: 'video/mp4' },
  music: { ext: '.mp3', mime: 'audio/mpeg' },
  voice: { ext: '.mp3', mime: 'audio/mpeg' },
  /** The contact sheet. Panels go up one by one before it. */
  storyboard: { ext: '.png', mime: 'image/png' },
  text: { ext: '.json', mime: 'application/json' },
} as const satisfies Record<ModelKind, { ext: string; mime: string }>;

/** Older Wan ids are all video. */
export const kindOf = (id: string): ModelKind => modelById(id)?.kind ?? 'video';

/** Frames per second of a video model's clips. */
export const fpsOf = (id: string) => (id === 'wan21-1.3b-t2v' ? 16 : 24);

/** The ComfyUI loader that lists each folder's files, for checking what is installed. */
export const LOADERS = {
  diffusion_models: { node: 'UNETLoader', input: 'unet_name' },
  text_encoders: { node: 'CLIPLoader', input: 'clip_name' },
  vae: { node: 'VAELoader', input: 'vae_name' },
  loras: { node: 'LoraLoaderModelOnly', input: 'lora_name' },
  upscale_models: { node: 'UpscaleModelLoader', input: 'model_name' },
} as const satisfies Record<ModelFolder, { node: string; input: string }>;

export const modelById = (id: string): GpuModel | undefined =>
  (MODELS as readonly GpuModel[]).find((m) => m.id === id);

/** Models a card with this much memory can run, smallest download first. */
export function modelsFor(vramGb: number, { includeUntested = false } = {}): GpuModel[] {
  // "16 GB" cards report a little under 16.
  return (MODELS as readonly GpuModel[])
    .filter((m) => m.minVramGb <= vramGb + 1 && (includeUntested || m.tested))
    .sort((a, b) => downloadBytes([a]) - downloadBytes([b]));
}

/** Bytes to fetch for these models; a file two models share counts once. */
export function downloadBytes(models: readonly GpuModel[]): number {
  const seen = new Map<string, number>();
  for (const m of models) for (const f of m.files) seen.set(f.sha256, f.bytes);
  return [...seen.values()].reduce((a, b) => a + b, 0);
}

export interface ImageParams {
  prompt: string;
  width: number;
  height: number;
  seed: number;
  /** Add a 4x Real-ESRGAN step after the image is made. */
  upscale: boolean;
}
export interface MusicParams {
  /** Style, mood and instruments. */
  tags: string;
  /** "[instrumental]" for none. */
  lyrics: string;
  seconds: number;
  bpm: number;
  seed: number;
}
export type ModelParams =
  | ImageParams
  | JobParams
  | MusicParams
  | VoiceParams
  | StoryboardParams
  | TextParams;

const int = (name: string, v: unknown, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new Error(`Refusing job: ${name} is out of range`);
  }
  return v;
};
const text = (name: string, v: unknown, max: number): string => {
  if (typeof v !== 'string' || v.length > max) throw new Error(`Refusing job: ${name} is invalid`);
  return v;
};
/** Image models work in 16-pixel blocks. */
const side = (name: string, v: unknown) => {
  const n = int(name, v, 256, 1536);
  if (n % 16) throw new Error(`Refusing job: ${name} must be a multiple of 16`);
  return n;
};

type Node = { class_type: string; inputs: Record<string, unknown> };
const n = (class_type: string, inputs: Record<string, unknown>): Node => ({ class_type, inputs });

function loaders(m: GpuModel, clipType: string) {
  const pick = (folder: ModelFolder) => m.files.find((f) => f.folder === folder)!.name;
  return {
    unet: n('UNETLoader', { unet_name: pick('diffusion_models'), weight_dtype: 'default' }),
    clip: n('CLIPLoader', { clip_name: pick('text_encoders'), type: clipType, device: 'default' }),
    vae: n('VAELoader', { vae_name: pick('vae') }),
  };
}

function imageGraph(m: GpuModel, raw: ImageParams) {
  const p = {
    prompt: text('prompt', raw.prompt, 4000),
    width: side('width', raw.width),
    height: side('height', raw.height),
    seed: int('seed', raw.seed, 0, Number.MAX_SAFE_INTEGER),
  };
  const { width, height, seed } = p;
  const g: Record<string, Node> = {
    ...loaders(m, m.id === 'flux2-klein-4b' ? 'flux2' : 'lumina2'),
    pos: n('CLIPTextEncode', { text: p.prompt, clip: ['clip', 0] }),
    neg: n('ConditioningZeroOut', { conditioning: ['pos', 0] }),
    decode: n('VAEDecode', { samples: ['sampler', 0], vae: ['vae', 0] }),
  };
  if (m.id === 'flux2-klein-4b') {
    Object.assign(g, {
      guider: n('CFGGuider', {
        model: ['unet', 0],
        positive: ['pos', 0],
        negative: ['neg', 0],
        cfg: 1,
      }),
      pick: n('KSamplerSelect', { sampler_name: 'euler' }),
      sigmas: n('Flux2Scheduler', { steps: 4, width, height }),
      noise: n('RandomNoise', { noise_seed: seed }),
      latent: n('EmptyFlux2LatentImage', { width, height, batch_size: 1 }),
      sampler: n('SamplerCustomAdvanced', {
        noise: ['noise', 0],
        guider: ['guider', 0],
        sampler: ['pick', 0],
        sigmas: ['sigmas', 0],
        latent_image: ['latent', 0],
      }),
    });
  } else {
    Object.assign(g, {
      shift: n('ModelSamplingAuraFlow', { model: ['unet', 0], shift: 3 }),
      latent: n('EmptySD3LatentImage', { width, height, batch_size: 1 }),
      sampler: n('KSampler', {
        model: ['shift', 0],
        positive: ['pos', 0],
        negative: ['neg', 0],
        latent_image: ['latent', 0],
        seed,
        steps: 8,
        cfg: 1,
        sampler_name: 'res_multistep',
        scheduler: 'simple',
        denoise: 1,
      }),
    });
  }
  let out: [string, number] = ['decode', 0];
  if (raw.upscale === true) {
    g.upscaler = n('UpscaleModelLoader', { model_name: UPSCALER.name });
    g.upscaled = n('ImageUpscaleWithModel', { upscale_model: ['upscaler', 0], image: out });
    out = ['upscaled', 0];
  }
  g.save = n('SaveImage', { images: out, filename_prefix: `loar/${m.id}` });
  return g;
}

function wan13Graph(m: GpuModel, p: JobParams) {
  return {
    ...loaders(m, 'wan'),
    pos: n('CLIPTextEncode', { text: text('prompt', p.prompt, 4000), clip: ['clip', 0] }),
    neg: n('CLIPTextEncode', {
      text: text('negativePrompt', p.negativePrompt, 2000),
      clip: ['clip', 0],
    }),
    shift: n('ModelSamplingSD3', { model: ['unet', 0], shift: 8 }),
    latent: n('EmptyHunyuanLatentVideo', {
      width: int('width', p.width, 256, 832),
      height: int('height', p.height, 256, 832),
      length: int('length', p.length, 5, 81),
      batch_size: 1,
    }),
    sampler: n('KSampler', {
      model: ['shift', 0],
      positive: ['pos', 0],
      negative: ['neg', 0],
      latent_image: ['latent', 0],
      seed: int('seed', p.seed, 0, Number.MAX_SAFE_INTEGER),
      steps: 30,
      cfg: 6,
      sampler_name: 'uni_pc',
      scheduler: 'simple',
      denoise: 1,
    }),
    decode: n('VAEDecode', { samples: ['sampler', 0], vae: ['vae', 0] }),
    video: n('CreateVideo', { images: ['decode', 0], fps: 16 }),
    save: n('SaveVideo', {
      video: ['video', 0],
      filename_prefix: `loar/${m.id}`,
      format: 'auto',
      codec: 'auto',
    }),
  };
}

function musicGraph(m: GpuModel, p: MusicParams) {
  const seed = int('seed', p.seed, 0, Number.MAX_SAFE_INTEGER);
  const seconds = int('seconds', p.seconds, 10, 240);
  const [unet, small, large, vae] = m.files.map((f) => f.name);
  return {
    unet: n('UNETLoader', { unet_name: unet, weight_dtype: 'default' }),
    clip: n('DualCLIPLoader', {
      clip_name1: small,
      clip_name2: large,
      type: 'ace',
      device: 'default',
    }),
    vae: n('VAELoader', { vae_name: vae }),
    pos: n('TextEncodeAceStepAudio1.5', {
      clip: ['clip', 0],
      tags: text('tags', p.tags, 1000),
      lyrics: text('lyrics', p.lyrics, 6000),
      seed,
      bpm: int('bpm', p.bpm, 40, 220),
      duration: seconds,
      timesignature: '4',
      language: 'en',
      keyscale: 'C major',
      generate_audio_codes: true,
      cfg_scale: 2,
      temperature: 0.85,
      top_p: 0.9,
      top_k: 0,
      min_p: 0,
    }),
    neg: n('ConditioningZeroOut', { conditioning: ['pos', 0] }),
    shift: n('ModelSamplingAuraFlow', { model: ['unet', 0], shift: 3 }),
    latent: n('EmptyAceStep1.5LatentAudio', { seconds, batch_size: 1 }),
    sampler: n('KSampler', {
      model: ['shift', 0],
      positive: ['pos', 0],
      negative: ['neg', 0],
      latent_image: ['latent', 0],
      seed,
      steps: 8,
      cfg: 1,
      sampler_name: 'euler',
      scheduler: 'simple',
      denoise: 1,
    }),
    decode: n('VAEDecodeAudio', { samples: ['sampler', 0], vae: ['vae', 0] }),
    // Marked deprecated, but its replacement isn't in the ComfyUI the app pins.
    save: n('SaveAudioMP3', {
      audio: ['decode', 0],
      filename_prefix: `loar/${m.id}`,
      quality: '128k',
    }),
  };
}

/** The graph for one job. Throws on an unknown model or an out-of-range value. */
export function buildModelGraph(id: string, params: ModelParams, image?: string) {
  const m = modelById(id);
  if (!m) return buildWanGraph(id, params as JobParams, image); // the older Wan ids
  if (m.id === FAST_WORKFLOW) return buildWanGraph(id, params as JobParams);
  if (m.kind === 'image') return imageGraph(m, params as ImageParams);
  if (m.kind === 'music') return musicGraph(m, params as MusicParams);
  if (m.engine) throw new Error(`${m.label} runs outside ComfyUI`);
  return wan13Graph(m, params as JobParams);
}
