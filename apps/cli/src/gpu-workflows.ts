/**
 * The only ComfyUI graphs this agent will run. LOAR sends a workflow name and
 * numbers/strings to fill in, never a graph, so a compromised or malicious job
 * can't reach arbitrary nodes on the host's machine.
 *
 * Keep in step with apps/server/src/services/comfyui-workflows/wan-*.json
 * (gpu.test.ts compares them).
 */
export const MODEL_FILES = {
  UNETLoader: { input: 'unet_name', file: 'wan2.2_ti2v_5B_fp16.safetensors' },
  CLIPLoader: { input: 'clip_name', file: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors' },
  VAELoader: { input: 'vae_name', file: 'wan2.2_vae.safetensors' },
} as const;

/** Only needed for the fast workflow, which shared clips use. */
export const FAST_LORA = {
  node: 'LoraLoaderModelOnly',
  input: 'lora_name',
  file: 'Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors',
} as const;
export const FAST_NODES = ['ManualSigmas', 'SamplerCustom', 'KSamplerSelect'] as const;

export const REQUIRED_NODES = ['Wan22ImageToVideoLatent', 'CreateVideo', 'SaveVideo'] as const;

export const FAST_WORKFLOW = 'wan22-5b-fast-t2v';
export const WORKFLOWS = ['wan22-5b-t2v', 'wan22-5b-i2v', FAST_WORKFLOW] as const;
export type Workflow = (typeof WORKFLOWS)[number];

export interface JobParams {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  length: number;
  seed: number;
}

const int = (name: string, v: unknown, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new Error(`Refusing job: ${name} is out of range`);
  }
  return v;
};

export function buildGraph(workflow: string, p: JobParams, image?: string) {
  if (!WORKFLOWS.includes(workflow as Workflow)) {
    throw new Error(`Refusing job: unknown workflow "${workflow}"`);
  }
  const i2v = workflow === 'wan22-5b-i2v';
  const fast = workflow === FAST_WORKFLOW;
  if (i2v && !image) throw new Error('Image-to-video job has no start frame');
  const seed = int('seed', p.seed, 0, Number.MAX_SAFE_INTEGER);
  const conditioning = {
    model: ['48', 0],
    positive: ['6', 0],
    negative: ['7', 0],
    latent_image: ['55', 0],
  };
  return {
    '37': {
      class_type: 'UNETLoader',
      inputs: { unet_name: MODEL_FILES.UNETLoader.file, weight_dtype: 'default' },
    },
    '38': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: MODEL_FILES.CLIPLoader.file, type: 'wan', device: 'default' },
    },
    '39': { class_type: 'VAELoader', inputs: { vae_name: MODEL_FILES.VAELoader.file } },
    ...(fast
      ? {
          '40': {
            class_type: FAST_LORA.node,
            inputs: { model: ['37', 0], lora_name: FAST_LORA.file, strength_model: 1 },
          },
          // The three steps FastWan was distilled for; other schedules look wrong.
          '60': { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.757, 0.522, 0.0' } },
          '61': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'lcm' } },
        }
      : {}),
    ...(i2v ? { '56': { class_type: 'LoadImage', inputs: { image } } } : {}),
    '6': { class_type: 'CLIPTextEncode', inputs: { text: String(p.prompt), clip: ['38', 0] } },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: { text: String(p.negativePrompt), clip: ['38', 0] },
    },
    '48': { class_type: 'ModelSamplingSD3', inputs: { model: [fast ? '40' : '37', 0], shift: 8 } },
    '55': {
      class_type: 'Wan22ImageToVideoLatent',
      inputs: {
        vae: ['39', 0],
        width: int('width', p.width, 256, 1280),
        height: int('height', p.height, 256, 1280),
        length: int('length', p.length, 5, 121),
        batch_size: 1,
        ...(i2v ? { start_image: ['56', 0] } : {}),
      },
    },
    // Node 3 is always the sampler: gpu.ts reads progress from it.
    '3': fast
      ? {
          class_type: 'SamplerCustom',
          inputs: {
            ...conditioning,
            add_noise: true,
            noise_seed: seed,
            cfg: 1,
            sampler: ['61', 0],
            sigmas: ['60', 0],
          },
        }
      : {
          class_type: 'KSampler',
          inputs: {
            ...conditioning,
            seed,
            steps: 20,
            cfg: 5,
            sampler_name: 'uni_pc',
            scheduler: 'simple',
            denoise: 1,
          },
        },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['39', 0] } },
    '57': { class_type: 'CreateVideo', inputs: { images: ['8', 0], fps: 24 } },
    '58': {
      class_type: 'SaveVideo',
      inputs: {
        video: ['57', 0],
        filename_prefix: i2v ? 'loar/wan-i2v' : fast ? 'loar/wan-fast' : 'loar/wan-t2v',
        format: 'auto',
        codec: 'auto',
      },
    },
  };
}
