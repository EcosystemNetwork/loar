/**
 * Shared BYOK provider metadata — display copy for every provider the
 * server's `provider-keys` registry supports (see
 * apps/server/src/services/provider-keys/registry.ts, which is the source
 * of truth for the actual provider id list; this file just carries the
 * copy the server doesn't know how to write).
 *
 * Used by both `/settings/api-keys` (the full key-management page) and
 * `ApiKeyGateModal` (the "add a key to unlock this model" popup) so the
 * two surfaces never drift.
 *
 * BYOK is required, not optional: dispatch has no platform-pool fallback
 * (see `resolveProviderKey` in lib/byok.ts on the server) — a model stays
 * locked until the user adds their own key for its provider.
 */

export type Provider =
  | 'bytedance'
  | 'zai'
  | 'openai'
  | 'google'
  | 'fal'
  | 'elevenlabs'
  | 'meshy'
  | 'tripo'
  | 'minimax'
  | 'pollo'
  | 'assemblyai'
  | 'deepgram'
  | 'cartesia'
  | 'groq';

export type ProviderCategory = 'media' | 'llm' | 'voice' | '3d' | 'transcription';

export interface ProviderMeta {
  label: string;
  /** Which part of the studio this provider powers — used to group the keys page. */
  category: ProviderCategory;
  blurb: string;
  docsUrl: string;
  placeholder: string;
  /** Shown when no key is on file — what's locked until one is added. */
  lockedNote: string;
}

export const PROVIDER_META: Record<Provider, ProviderMeta> = {
  bytedance: {
    category: 'media',
    label: 'ByteDance ModelArk',
    blurb:
      'Powers Seedance 2.0 (video), Seedream 5.0 (images), Seed 2.0 (planning), and OmniHuman talking-scenes.',
    docsUrl: 'https://docs.byteplus.com/en/docs/ModelArk/',
    placeholder: 'Paste your ModelArk API key…',
    lockedNote: 'Add a key to unlock Seedance, Seedream, and OmniHuman generation.',
  },
  zai: {
    category: 'llm',
    label: 'Z.AI (GLM)',
    blurb:
      'Powers GLM-4.6 / GLM-5.x reasoning, GLM-5V vision, CogView-4 image, CogVideoX-3 video, GLM-ASR transcription, and Web Search / Web Reader tools. Used by /lab/zai, the worldbuild planner, canon-consistency checks, and the governance agent.',
    docsUrl: 'https://docs.z.ai/llms.txt',
    placeholder: 'Paste your Z.AI API key…',
    lockedNote: 'Add a key to unlock GLM chat, vision, image, video, and transcription.',
  },
  google: {
    category: 'media',
    label: 'Google AI (Imagen + Gemini)',
    blurb:
      'Powers Imagen 4 / nano-banana-pro image generation, Veo video, Gemini wiki generation, entity lore & profiles, ad decomposition, character image analysis, and caption translation.',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/api-key',
    placeholder: 'Paste your Google AI Studio key (AIza…)…',
    lockedNote: 'Add a key to unlock Imagen, Veo, wiki generation, and caption translation.',
  },
  fal: {
    category: 'media',
    label: 'fal.ai',
    blurb:
      "Powers FLUX, Veo3, Sora 2, Kling, Runway Gen-3, WAN, PixVerse, Stable Audio, MusicGen, LoRA training & inference, lip-sync, Whisper transcription & captions, video cutdowns, inpainting/outpainting, upscaling, frame interpolation, and background removal. The studio's broadest provider.",
    docsUrl: 'https://fal.ai/dashboard/keys',
    placeholder: 'Paste your fal.ai key (uuid:secret)…',
    lockedNote: 'Add a key to unlock most video, image, lip-sync, and editing models.',
  },
  elevenlabs: {
    category: 'voice',
    label: 'ElevenLabs',
    blurb:
      'Powers text-to-speech, voice cloning, voice design, sound effects, and the talking-scene pipeline.',
    docsUrl: 'https://elevenlabs.io/app/settings/api-keys',
    placeholder: 'Paste your ElevenLabs API key…',
    lockedNote: 'Add a key to unlock TTS, voice cloning, and sound design.',
  },
  meshy: {
    category: '3d',
    label: 'Meshy (3D)',
    blurb:
      'Powers text-to-3D, image-to-3D, multi-image-to-3D, rigging, and re-texturing in the character pipeline.',
    docsUrl: 'https://www.meshy.ai/api-keys',
    placeholder: 'Paste your Meshy API key (msy_…)…',
    lockedNote: 'Add a key to unlock the 3D character pipeline.',
  },
  openai: {
    category: 'llm',
    label: 'OpenAI',
    blurb: 'Powers GPT-Image, embeddings, transcription, and select LLM fallback paths.',
    docsUrl: 'https://platform.openai.com/api-keys',
    placeholder: 'Paste your OpenAI key (sk-…)…',
    lockedNote: 'Add a key to unlock OpenAI-backed models.',
  },
  tripo: {
    category: '3d',
    label: 'Tripo3D',
    blurb:
      'Powers Tripo text-to-3D and image-to-3D generation — an alternative 3D backend to Meshy.',
    docsUrl: 'https://platform.tripo3d.ai/api-keys',
    placeholder: 'Paste your Tripo3D API key…',
    lockedNote: 'Add a key to unlock Tripo 3D generation.',
  },
  minimax: {
    category: 'media',
    label: 'MiniMax (Hailuo)',
    blurb: 'Powers MiniMax Hailuo video generation — text-to-video and image-to-video.',
    docsUrl: 'https://platform.minimaxi.com/document/Fast%20access?key=66719005a427f0c8a5701643',
    placeholder: 'Paste your MiniMax API key…',
    lockedNote: 'Add a key to unlock Hailuo video generation.',
  },
  pollo: {
    category: 'media',
    label: 'Pollo.ai',
    blurb:
      'One key for Pollo 2.5, Kling 4, Veo 3.1, Seedance 2.5, Hailuo 2.3, Vidu Q3, PixVerse 6, Wan 3, Happy Horse and MAGI-2 video.',
    docsUrl: 'https://api.pollo.ai/api-keys',
    placeholder: 'Paste your Pollo API key…',
    lockedNote: 'Add a Pollo key to unlock the Pollo model catalog.',
  },
  assemblyai: {
    category: 'transcription',
    label: 'AssemblyAI',
    blurb: 'Powers the Universal-2, SLAM-1, and Nano transcription models.',
    docsUrl: 'https://www.assemblyai.com/app/account',
    placeholder: 'Paste your AssemblyAI API key…',
    lockedNote: 'Add a key to unlock AssemblyAI transcription models.',
  },
  cartesia: {
    category: 'voice',
    label: 'Cartesia',
    blurb:
      'Powers Sonic 3.6 text-to-speech in 44 languages, including voices you cloned in your own Cartesia account.',
    docsUrl: 'https://play.cartesia.ai/keys',
    placeholder: 'Paste your Cartesia API key (sk_car_…)…',
    lockedNote: 'Add a key to unlock Cartesia voices.',
  },
  deepgram: {
    category: 'transcription',
    label: 'Deepgram',
    blurb:
      'Powers Standard TTS (Aura-2 / Aura) plus Nova-3 / Nova-2 transcription and auto-captions. Lower credit cost than ElevenLabs Pro Voice.',
    docsUrl: 'https://console.deepgram.com/project',
    placeholder: 'Paste your Deepgram API key…',
    lockedNote: 'Add a key to unlock Deepgram Standard voice and transcription.',
  },
  groq: {
    category: 'transcription',
    label: 'Groq',
    blurb: 'Powers Whisper Large v3 / Turbo and Distil-Whisper — the fastest transcription tier.',
    docsUrl: 'https://console.groq.com/keys',
    placeholder: 'Paste your Groq API key (gsk_…)…',
    lockedNote: 'Add a key to unlock Groq transcription models.',
  },
};

/** Display order + copy for the category groups on /settings/api-keys. */
export const PROVIDER_CATEGORIES: { id: ProviderCategory; label: string; blurb: string }[] = [
  { id: 'media', label: 'Video & image', blurb: 'Generation and editing models' },
  { id: 'llm', label: 'Language models', blurb: 'Reasoning, planning, embeddings' },
  { id: 'voice', label: 'Voice & sound', blurb: 'Speech, cloning, sound design' },
  { id: '3d', label: '3D', blurb: 'Characters, props, rigging' },
  { id: 'transcription', label: 'Transcription', blurb: 'Speech-to-text and captions' },
];

export function isKnownProviderMeta(id: string): id is Provider {
  return id in PROVIDER_META;
}

/** Fallback label for a provider id the client doesn't recognize (new server-side addition). */
export function providerLabel(id: string): string {
  return isKnownProviderMeta(id) ? PROVIDER_META[id].label : id;
}

/** Minimal shape of a stored key as returned by `providers.listKeys`. */
export interface StoredKeyState {
  enabled: boolean;
  lastCheckStatus?: 'valid' | 'invalid' | null;
}

export type KeyStatus = 'active' | 'disabled' | 'rejected';

/**
 * Display status of a stored key. `rejected` (the provider rejected it on the
 * last re-test — revoked or rotated at the provider) outranks `disabled`,
 * since replacing the key is the action the user needs to take.
 */
export function keyStatus(key: StoredKeyState): KeyStatus {
  if (key.lastCheckStatus === 'invalid') return 'rejected';
  return key.enabled ? 'active' : 'disabled';
}

/** Coarse "3 days ago"-style label; falls back to the date for anything older than 30 days. */
export function formatRelativeTime(
  value: string | number | Date,
  now: number = Date.now()
): string {
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return 'unknown';
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day <= 30) return `${day}d ago`;
  return new Date(t).toLocaleDateString();
}

/** Filter buckets for the provider list. `attention` = rejected or disabled. */
export type KeyFilter = 'all' | 'active' | 'attention' | 'locked';

export interface KeySummary {
  total: number;
  active: number;
  disabled: number;
  rejected: number;
  locked: number;
}

/**
 * Roll a `providers.listKeys` result up into per-status counts across every
 * provider the client knows about. Stored keys for providers this build has
 * no meta for are ignored so the counts always add up to `total`.
 */
export function summarizeKeys(
  keys: readonly ({ provider: string } & StoredKeyState)[] | null | undefined,
  /** Providers left out of the list, so the counts match what's shown. */
  hidden: readonly Provider[] = []
): KeySummary {
  const summary: KeySummary = {
    total: Object.keys(PROVIDER_META).length - hidden.length,
    active: 0,
    disabled: 0,
    rejected: 0,
    locked: 0,
  };
  const seen = new Set<string>();
  for (const k of keys ?? []) {
    if (!isKnownProviderMeta(k.provider) || seen.has(k.provider)) continue;
    seen.add(k.provider);
    summary[keyStatus(k)] += 1;
  }
  summary.locked = summary.total - seen.size;
  return summary;
}

/** Whether a provider (with `key` = its stored key, if any) belongs in the given filter bucket. */
export function matchesKeyFilter(
  key: StoredKeyState | null | undefined,
  filter: KeyFilter
): boolean {
  if (filter === 'all') return true;
  if (!key) return filter === 'locked';
  const status = keyStatus(key);
  if (filter === 'active') return status === 'active';
  if (filter === 'attention') return status !== 'active';
  return false;
}
