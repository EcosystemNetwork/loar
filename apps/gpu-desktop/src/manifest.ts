/**
 * Everything the app downloads, pinned. A file whose SHA-256 differs from the
 * one here is deleted, never run or loaded.
 */
import { modelsFor } from '../../cli/src/gpu-models';
import { FAST_LORA, MODEL_FILES, WORKFLOWS } from '../../cli/src/gpu-workflows';

export interface Download {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}
export interface Model extends Download {
  /** Folder under ComfyUI's models/. */
  folder: 'diffusion_models' | 'text_encoders' | 'vae' | 'loras' | 'upscale_models';
}

const WAN =
  'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/5df3a4a3ed0628002308022198249dbbbd045d09/split_files';

export const MODELS: Model[] = [
  {
    folder: 'diffusion_models',
    name: MODEL_FILES.UNETLoader.file,
    url: `${WAN}/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors`,
    bytes: 9_999_658_848,
    sha256: '456f901338bd9eadbded3828b819109a9b68e8a525ca5cf8d0049a69fcfeca1e',
  },
  {
    folder: 'text_encoders',
    name: MODEL_FILES.CLIPLoader.file,
    url: `${WAN}/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors`,
    bytes: 6_735_906_897,
    sha256: 'c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68',
  },
  {
    folder: 'vae',
    name: MODEL_FILES.VAELoader.file,
    url: `${WAN}/vae/wan2.2_vae.safetensors`,
    bytes: 1_409_400_960,
    sha256: 'e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156',
  },
  {
    folder: 'loras',
    name: FAST_LORA.file,
    url: 'https://huggingface.co/Kijai/WanVideo_comfy/resolve/8260d429d19fd7a72304cad059160b95d843913f/FastWan/Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors',
    bytes: 660_874_456,
    sha256: '79290493711b022e1c6e655d803715cd8a91a75cdb139856cad46f354e2f681c',
  },
];

export type Kind = 'image' | 'video' | 'music';
export const KINDS: readonly Kind[] = ['image', 'video', 'music'];

export interface PlanItem {
  kind: Kind;
  /** What this card will make, in words. */
  label: string;
  /** Catalog ids (or the Wan workflows) behind it. */
  models: string[];
  /** Bytes this item adds on top of the ones listed before it. */
  bytes: number;
  /** False when the user chose to skip it. */
  chosen: boolean;
}

/** Enough of a Verdict to plan downloads. */
type PlanVerdict = {
  memoryGb: number;
  video: boolean;
  fullVideo?: boolean;
  catalog: boolean;
  computeCap?: number | null;
};

/**
 * What this card gets, by kind. One image model, not every one that fits:
 * FLUX.2 klein (fastest on most cards), or Z-Image Turbo on RTX 50 cards,
 * where its NVFP4 weights run natively. Wan only where video fits; music on
 * NVIDIA only. Kinds in `skip` are listed but not downloaded.
 */
export function planFor(v: PlanVerdict, skip: readonly Kind[] = []): PlanItem[] {
  const fits = v.catalog ? modelsFor(v.memoryGb) : [];
  const pick = (id: string) => fits.find((m) => m.id === id);
  const blackwell = (v.computeCap ?? 0) >= 12;
  const image =
    (blackwell && pick('z-image-turbo')) || pick('flux2-klein-4b') || pick('z-image-turbo');
  const music = pick('ace-step-1.5');

  const raw: Array<{ kind: Kind; label: string; models: string[]; files: Model[] }> = [];
  if (image) {
    raw.push({
      kind: 'image',
      label: `Images with ${image.label}`,
      models: [image.id],
      files: image.files.map((f) => ({ ...f })),
    });
  }
  if (v.video) {
    raw.push({
      kind: 'video',
      label: v.fullVideo === false ? 'Video clips, 480p (Wan 2.2 fast)' : 'Video clips (Wan 2.2)',
      models: [...WORKFLOWS],
      files: MODELS,
    });
  }
  if (music) {
    raw.push({
      kind: 'music',
      label: `Music with ${music.label}`,
      models: [music.id],
      files: music.files.map((f) => ({ ...f })),
    });
  }

  // A file two kinds share is counted, and fetched, with the first chosen one.
  const counted = new Set<string>();
  return raw.map((r) => {
    const chosen = !skip.includes(r.kind);
    let bytes = 0;
    for (const f of r.files) {
      if (chosen && counted.has(f.sha256)) continue;
      if (chosen) counted.add(f.sha256);
      bytes += f.bytes;
    }
    return { kind: r.kind, label: r.label, models: r.models, bytes, chosen };
  });
}

/** Every file this card should have, given what the user skipped. Listed once each. */
export function downloadsFor(v: PlanVerdict, skip: readonly Kind[] = []): Model[] {
  const out = new Map<string, Model>();
  const fits = v.catalog ? modelsFor(v.memoryGb) : [];
  for (const item of planFor(v, skip)) {
    if (!item.chosen) continue;
    if (item.kind === 'video') {
      for (const m of MODELS) out.set(m.sha256, m);
      continue;
    }
    for (const id of item.models) {
      const m = fits.find((x) => x.id === id);
      for (const f of m?.files ?? []) if (!out.has(f.sha256)) out.set(f.sha256, { ...f });
    }
  }
  return [...out.values()];
}

const UV = 'https://github.com/astral-sh/uv/releases/download/0.14.0';
/** uv installs a private Python and its packages; nothing touches system Python. */
export const UV_BUILDS: Record<string, Download> = {
  'linux-x64': {
    name: 'uv-x86_64-unknown-linux-gnu.tar.gz',
    url: `${UV}/uv-x86_64-unknown-linux-gnu.tar.gz`,
    bytes: 17_300_110,
    sha256: '5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9',
  },
  'win32-x64': {
    name: 'uv-x86_64-pc-windows-msvc.zip',
    url: `${UV}/uv-x86_64-pc-windows-msvc.zip`,
    bytes: 15_809_813,
    sha256: '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f',
  },
  'darwin-arm64': {
    name: 'uv-aarch64-apple-darwin.tar.gz',
    url: `${UV}/uv-aarch64-apple-darwin.tar.gz`,
    bytes: 14_761_448,
    sha256: '9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1',
  },
};

/** v0.24.0. Pinned by commit; GitHub doesn't promise stable archive bytes. */
export const COMFY_COMMIT = 'f49bdb655707b97952dcef40e12e5af1f08d2007';
export const COMFY_URL = `https://codeload.github.com/Comfy-Org/ComfyUI/tar.gz/${COMFY_COMMIT}`;
export const PYTHON = '3.12';
export const TORCH = ['torch==2.14.1', 'torchvision==0.29.1', 'torchaudio==2.11.0'];

/** Python and its packages, unpacked. */
export const RUNTIME_BYTES = 9_000_000_000;
