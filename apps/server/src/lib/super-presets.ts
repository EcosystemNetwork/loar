/**
 * Curated "super model" presets for MCP and the generation routes.
 *
 * Every model id is a real entry in the video, image, audio, or TTS
 * registries. `pickUsable` skips disabled or hidden models and walks the
 * fallback list, so a preset still resolves when a provider is turned off.
 *
 * Explicit caller fields win. Omitted fields take the preset default.
 * The kids-stories preset cannot be relaxed: it forces the kids safety
 * profile and refuses horror style presets.
 */
import { getModelById as getVideoModelById } from '../services/video-models';
import { getImageModelById } from '../services/image-models';
import { getModelById as getAudioModelById } from '../services/audio-models';

export const SUPER_PRESET_IDS = ['ugc', 'kids-stories', 'anime', 'sci-fi'] as const;
export type SuperPresetId = (typeof SUPER_PRESET_IDS)[number];

export type SafetyProfile = 'standard' | 'kids';

const KIDS_FORBIDDEN_STYLES = new Set([
  'horror',
  'cosmic_horror',
  'giallo',
  'noir',
  'neo_noir',
  'dark_fantasy',
]);

const KIDS_NEGATIVE =
  'photorealistic violence, blood, gore, weapons, horror, scary, injury, suggestive content';

export interface SuperPreset {
  id: SuperPresetId;
  label: string;
  description: string;
  safety: SafetyProfile;
  /** Existing scene-controls style id. Applied by the video pipeline. */
  stylePreset: string;
  cameraPreset: string | null;
  cameraIntensity: 'subtle' | 'standard' | 'pronounced';
  /** Extra scaffolding beyond the named style preset. */
  genrePrefix: string;
  genreSuffix: string;
  negativePrompt?: string;
  video: {
    textToVideo: string[];
    imageToVideo: string[];
    aspectRatio: string;
    durationSec: number;
    resolution: string;
    audio: boolean;
  };
  image: {
    textToImage: string[];
    imageToImage: string[];
    imageSize: string;
  };
  voice: {
    voiceId: string;
    voiceName: string;
    /** ElevenLabs model id accepted by voice.synthesize. */
    modelId: string;
    modelFallbacks: string[];
  };
  music: {
    modelIds: string[];
    durationSec: number;
    promptHint: string;
  };
  consistency: {
    useReferenceBundle: boolean;
    guidance: string;
  };
  reasoning: string;
}

export const SUPER_PRESETS: Record<SuperPresetId, SuperPreset> = {
  ugc: {
    id: 'ugc',
    label: 'UGC',
    description:
      'Creator-style phone video: talking-head, product, and voiceover. Vertical 9:16, natural light, lip-sync friendly.',
    safety: 'standard',
    stylePreset: 'documentary',
    cameraPreset: 'handheld_subtle',
    cameraIntensity: 'subtle',
    genrePrefix:
      'Vertical 9:16 phone video, creator talking to camera or showing a product, natural window light, slight handheld, authentic user-generated look,',
    genreSuffix: 'no letterbox, no cinematic color grade, sharp enough for captions and lip-sync',
    video: {
      // Kling v3 Pro has native audio and 9:16, so a talking-head can be cut
      // against a voiceover. Wan 2.5 and PixVerse V6 are the cheaper 9:16 fallbacks.
      textToVideo: ['kling-v3-pro-t2v', 'wan25-t2v', 'pixverse-v6-t2v'],
      imageToVideo: ['kling-v3-pro-i2v', 'kling3-i2v', 'wan25-i2v'],
      aspectRatio: '9:16',
      durationSec: 5,
      resolution: '720p',
      audio: true,
    },
    image: {
      // Imagen 4 Ultra for a photoreal phone still; Nano Banana 2 is faster
      // and accepts image-to-image when a product photo is the reference.
      textToImage: ['imagen-4-ultra', 'nano-banana-2', 'imagen-4'],
      imageToImage: ['nano-banana-2', 'seedream-5-direct'],
      imageSize: 'portrait_16_9',
    },
    voice: {
      voiceId: '21m00Tcm4TlvDq8ikWAM',
      voiceName: 'Rachel',
      modelId: 'eleven_flash_v2_5',
      modelFallbacks: ['eleven_multilingual_v2'],
    },
    music: {
      modelIds: ['lyria-3-clip-google', 'stable-audio-25'],
      durationSec: 30,
      promptHint: 'subtle lo-fi bed under a voiceover, no vocals, no drop',
    },
    consistency: {
      useReferenceBundle: true,
      guidance:
        'Pass universeId plus castMemberIds or referenceBundleEntityId so the same creator or product stays locked across clips.',
    },
    reasoning:
      'Kling v3 Pro is the hosted video model with native audio and 9:16, which matches talking-head and product UGC. Wan 2.5 and PixVerse V6 stay on the fallback list because both advertise 9:16 and are cheaper. Imagen 4 Ultra is the photoreal still, with Imagen 4 and Nano Banana 2 behind it. Nano Banana 2 covers product image-to-image. Rachel on ElevenLabs Flash is a clear narration voice for lip-sync and captions.',
  },
  'kids-stories': {
    id: 'kids-stories',
    label: 'Kids stories',
    description:
      'Storybook and animated looks with a gentle narration voice. Stricter safety: no realistic violence, weapons, horror, or sexual content.',
    safety: 'kids',
    stylePreset: 'ghibli',
    cameraPreset: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    genrePrefix:
      "Children's picture-book animation, soft shapes, gentle colors, kind characters, hand-painted storybook,",
    genreSuffix: 'warm, safe, no photorealistic people, no scary imagery',
    negativePrompt: KIDS_NEGATIVE,
    video: {
      // PixVerse and Wan take a style prompt without defaulting to photoreal
      // cinema. Seedance is last because it leans realistic.
      textToVideo: ['pixverse-v6-t2v', 'wan25-t2v', 'seedance2-t2v'],
      imageToVideo: ['pixverse-v6-i2v', 'wan25-i2v', 'seedance2-i2v'],
      aspectRatio: '16:9',
      durationSec: 8,
      resolution: '720p',
      audio: false,
    },
    image: {
      textToImage: ['seedream-5-direct', 'nano-banana-2', 'recraft-v4'],
      imageToImage: ['seedream-5-direct', 'nano-banana-2'],
      imageSize: 'landscape_16_9',
    },
    voice: {
      voiceId: 'EXAVITQu4vr4xnSDxMaL',
      voiceName: 'Bella',
      modelId: 'eleven_v3',
      modelFallbacks: ['eleven_multilingual_v2'],
    },
    music: {
      modelIds: ['lyria-2-fal', 'musicgen-large'],
      durationSec: 20,
      promptHint: 'gentle acoustic storybook underscore, no vocals, lullaby tempo',
    },
    consistency: {
      useReferenceBundle: true,
      guidance:
        'Pass the story universeId and the castMemberIds of the characters so each shot keeps the same illustrated faces.',
    },
    reasoning:
      'PixVerse V6 and Wan 2.5 follow an illustrated prompt instead of the photoreal look of Veo or Sora. The Ghibli style preset is the existing storybook scaffold. Seedream 5.0 is the storyboard and concept-art image model; Recraft V4 is the vector fallback. Bella on ElevenLabs v3 is the soft narration voice. Safety is enforced on the server and cannot be turned off for this preset.',
  },
  anime: {
    id: 'anime',
    label: 'Anime',
    description:
      'Cel-shaded anime with the same character across shots. Uses reference-to-video when a start frame or reference bundle is present.',
    safety: 'standard',
    stylePreset: 'anime',
    cameraPreset: null,
    cameraIntensity: 'standard',
    genrePrefix:
      'Japanese anime, consistent character design, same face and costume as the reference, clean line art, cel shading,',
    genreSuffix: 'expressive eyes, on-model across the shot, no redesign mid-clip',
    video: {
      textToVideo: ['seedance2-t2v', 'pixverse-v6-t2v', 'kling-v3-pro-t2v'],
      // seedance2-ref is reference-to-video, tagged character-consistent.
      imageToVideo: ['seedance2-ref', 'seedance2-fast-ref', 'seedance2-i2v'],
      aspectRatio: '16:9',
      durationSec: 5,
      resolution: '720p',
      audio: true,
    },
    image: {
      // Nano Banana 2 is tagged for character fusion (multi-reference).
      textToImage: ['nano-banana-2', 'nano-banana-pro-google', 'seedream-5-direct'],
      imageToImage: ['nano-banana-2', 'nano-banana-pro-google', 'seedream-5-direct'],
      imageSize: 'landscape_16_9',
    },
    voice: {
      voiceId: 'MF3mGyEYCl7XYWbV9V6O',
      voiceName: 'Elli',
      modelId: 'eleven_v3',
      modelFallbacks: ['eleven_multilingual_v2'],
    },
    music: {
      modelIds: ['stable-audio-25', 'lyria-2-fal'],
      durationSec: 30,
      promptHint: 'anime score, instrumental, no vocals',
    },
    consistency: {
      useReferenceBundle: true,
      guidance:
        'Pass castMemberIds (up to 5) and referenceBundleEntityId. Image-to-video uses Seedance 2.0 Reference so the character stays on-model.',
    },
    reasoning:
      'Seedance 2.0 Reference is the registry entry whose bestFor is character-consistent video from a reference image, and it accepts 16:9 at 5 seconds. PixVerse V6 is the stylized text-to-video fallback. Nano Banana 2 is tagged for character and multi-reference fusion, which is how a cast stays consistent in stills. The existing anime style preset supplies the cel-shaded scaffold.',
  },
  'sci-fi': {
    id: 'sci-fi',
    label: 'Sci-fi',
    description:
      'Cinematic science-fiction worlds, visual effects, and epic scale. Widescreen 16:9.',
    safety: 'standard',
    stylePreset: 'cinematic',
    cameraPreset: 'crane_up',
    cameraIntensity: 'pronounced',
    genrePrefix:
      'Cinematic science fiction, anamorphic widescreen, epic scale, volumetric light, practical and digital visual effects, vast environments,',
    genreSuffix: 'physically based materials, monumental scale, no flat cartoon look',
    video: {
      // Veo 3.1 Fast (FAL) is the cinematic model with audio and 1080p.
      // Kling v3 4K is not an automatic fallback: it is 16:9-only and much
      // more expensive, so callers opt into it with an explicit model id.
      textToVideo: ['veo31-t2v', 'kling-v3-pro-t2v', 'seedance2-t2v'],
      imageToVideo: ['veo31-i2v', 'kling-v3-pro-i2v', 'seedance2-i2v'],
      aspectRatio: '16:9',
      durationSec: 8,
      resolution: '1080p',
      audio: true,
    },
    image: {
      textToImage: ['imagen-4-ultra', 'imagen-4', 'nano-banana-2'],
      imageToImage: ['nano-banana-pro-google', 'nano-banana-2', 'seedream-5-direct'],
      imageSize: 'landscape_16_9',
    },
    voice: {
      voiceId: 'pNInz6obpgDQGcFmaJgB',
      voiceName: 'Adam',
      modelId: 'eleven_v3',
      modelFallbacks: ['eleven_multilingual_v2'],
    },
    music: {
      modelIds: ['lyria-3-pro-google', 'elevenlabs-music-direct', 'stable-audio-25'],
      durationSec: 60,
      promptHint: 'epic orchestral science-fiction score, no vocals, wide brass and low pulse',
    },
    consistency: {
      useReferenceBundle: true,
      guidance:
        'Pass universeId and referenceBundleEntityId for ships, suits, and worlds that must recur. Cast member ids keep the same crew across shots.',
    },
    reasoning:
      'Veo 3.1 Fast is the registry cinematic model with audio, 16:9, 1080p, and an 8 second duration, which matches an epic shot. Kling v3 Pro and Seedance 2.0 are the fallbacks. Imagen 4 Ultra is the hero still, with Imagen 4 and Nano Banana 2 behind it. Lyria 3 Pro is the long-form score model. Kling v3 4K is documented as an explicit upgrade, not a silent fallback, because it only supports 16:9 and costs substantially more.',
  },
};

export function isSuperPresetId(value: unknown): value is SuperPresetId {
  return typeof value === 'string' && (SUPER_PRESET_IDS as readonly string[]).includes(value);
}

export function listSuperPresets() {
  return SUPER_PRESET_IDS.map((id) => {
    const preset = SUPER_PRESETS[id];
    return {
      id: preset.id,
      label: preset.label,
      description: preset.description,
      safety: preset.safety,
      stylePreset: preset.stylePreset,
      cameraPreset: preset.cameraPreset,
      cameraIntensity: preset.cameraIntensity,
      genrePrefix: preset.genrePrefix,
      genreSuffix: preset.genreSuffix,
      negativePrompt: preset.negativePrompt ?? null,
      aspectRatio: preset.video.aspectRatio,
      durationSec: preset.video.durationSec,
      resolution: preset.video.resolution,
      audio: preset.video.audio,
      imageSize: preset.image.imageSize,
      videoModels: {
        textToVideo: preset.video.textToVideo,
        imageToVideo: preset.video.imageToVideo,
      },
      imageModels: {
        textToImage: preset.image.textToImage,
        imageToImage: preset.image.imageToImage,
      },
      voice: preset.voice,
      music: preset.music,
      consistency: preset.consistency,
      reasoning: preset.reasoning,
    };
  });
}

function blank(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

function firstVideo(ids: string[], mode: 'text_to_video' | 'image_to_video'): string | undefined {
  for (const id of ids) {
    const model = getVideoModelById(id);
    if (!model || !model.isEnabled || !model.isVisibleToUsers) continue;
    if (!model.mode.includes(mode)) continue;
    return id;
  }
  return undefined;
}

function firstImage(ids: string[], task: 'text_to_image' | 'image_to_image'): string | undefined {
  for (const id of ids) {
    const model = getImageModelById(id);
    if (!model || !model.isEnabled || !model.isVisibleToUsers) continue;
    if (!model.tasks.includes(task)) continue;
    return id;
  }
  return undefined;
}

function firstAudio(ids: string[]): string | undefined {
  for (const id of ids) {
    const model = getAudioModelById(id);
    if (!model || !model.isEnabled || !model.isVisibleToUsers) continue;
    return id;
  }
  return undefined;
}

function scaffoldPrompt(preset: SuperPreset, prompt: string): string {
  const prefix = preset.genrePrefix.trim();
  const suffix = preset.genreSuffix.trim();
  let next = prompt.trim();
  const prefixKey = prefix.slice(0, 32).toLowerCase();
  if (prefix && !next.toLowerCase().includes(prefixKey)) {
    next = `${prefix} ${next}`;
  }
  const suffixKey = suffix.slice(0, 32).toLowerCase();
  if (suffix && !next.toLowerCase().includes(suffixKey)) {
    next = `${next} ${suffix}`;
  }
  return next;
}

function videoMode(raw: Record<string, unknown>): 'text_to_video' | 'image_to_video' {
  if (raw.mode === 'image_to_video') return 'image_to_video';
  if (!blank(raw.imageUrl) || !blank(raw.startFrameUrl)) return 'image_to_video';
  return 'text_to_video';
}

/**
 * Fill omitted video-generation fields from a super preset.
 * Called on the raw request, before zod defaults, so an omitted duration
 * is not confused with the schema default.
 */
export function applyVideoPreset(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isSuperPresetId(raw.preset)) return raw;
  const preset = SUPER_PRESETS[raw.preset];
  const next: Record<string, unknown> = { ...raw };
  const mode = videoMode(raw);
  if (blank(next.mode)) next.mode = mode;

  const explicitModel = !blank(next.selectedModelId) || !blank(next.model);
  if (!blank(next.model) && blank(next.selectedModelId)) {
    next.selectedModelId = next.model;
  }
  if (!explicitModel && next.routingMode !== 'auto') {
    const chosen = firstVideo(
      mode === 'image_to_video' ? preset.video.imageToVideo : preset.video.textToVideo,
      mode
    );
    if (chosen) {
      next.selectedModelId = chosen;
      if (blank(next.routingMode)) next.routingMode = 'manual';
    }
  } else if (explicitModel && blank(next.routingMode)) {
    next.routingMode = 'manual';
  }

  if (blank(next.durationSec)) next.durationSec = preset.video.durationSec;
  if (blank(next.aspectRatio)) next.aspectRatio = preset.video.aspectRatio;
  if (blank(next.resolution)) next.resolution = preset.video.resolution;
  if (next.audio === undefined) next.audio = preset.video.audio;
  if (blank(next.cameraPreset) && preset.cameraPreset) next.cameraPreset = preset.cameraPreset;
  if (blank(next.cameraIntensity)) next.cameraIntensity = preset.cameraIntensity;
  if (next.useReferenceBundle === undefined && preset.consistency.useReferenceBundle) {
    next.useReferenceBundle = true;
  }

  if (preset.safety === 'kids') {
    next.safetyProfile = 'kids';
    const requested = next.stylePreset;
    if (
      blank(requested) ||
      (typeof requested === 'string' && KIDS_FORBIDDEN_STYLES.has(requested))
    ) {
      next.stylePreset = preset.stylePreset;
    }
    const existing = typeof next.negativePrompt === 'string' ? next.negativePrompt : '';
    if (preset.negativePrompt && !existing.toLowerCase().includes('photorealistic violence')) {
      next.negativePrompt = existing
        ? `${preset.negativePrompt}, ${existing}`
        : preset.negativePrompt;
    }
  } else if (blank(next.stylePreset)) {
    next.stylePreset = preset.stylePreset;
  }

  if (typeof next.prompt === 'string') {
    next.prompt = scaffoldPrompt(preset, next.prompt);
  }
  return next;
}

export function applyImagePreset(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isSuperPresetId(raw.preset)) return raw;
  const preset = SUPER_PRESETS[raw.preset];
  const next: Record<string, unknown> = { ...raw };
  const task =
    next.task === 'image_to_image' || (Array.isArray(next.imageUrls) && next.imageUrls.length > 0)
      ? 'image_to_image'
      : 'text_to_image';
  if (blank(next.task)) next.task = task;

  const explicitModel = !blank(next.selectedModelId) || !blank(next.model);
  if (!blank(next.model) && blank(next.selectedModelId)) next.selectedModelId = next.model;
  if (!explicitModel && next.routingMode !== 'auto') {
    const chosen = firstImage(
      task === 'image_to_image' ? preset.image.imageToImage : preset.image.textToImage,
      task
    );
    if (chosen) {
      next.selectedModelId = chosen;
      if (blank(next.routingMode)) next.routingMode = 'manual';
    }
  } else if (explicitModel && blank(next.routingMode)) {
    next.routingMode = 'manual';
  }

  if (blank(next.imageSize)) next.imageSize = preset.image.imageSize;
  if (next.useReferenceBundle === undefined && preset.consistency.useReferenceBundle) {
    next.useReferenceBundle = true;
  }
  if (preset.safety === 'kids') {
    next.safetyProfile = 'kids';
    const existing = typeof next.negativePrompt === 'string' ? next.negativePrompt : '';
    if (preset.negativePrompt && !existing.toLowerCase().includes('photorealistic violence')) {
      next.negativePrompt = existing
        ? `${preset.negativePrompt}, ${existing}`
        : preset.negativePrompt;
    }
  }
  if (typeof next.prompt === 'string') next.prompt = scaffoldPrompt(preset, next.prompt);
  return next;
}

export function applyVoicePreset(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isSuperPresetId(raw.preset)) return raw;
  const preset = SUPER_PRESETS[raw.preset];
  const next: Record<string, unknown> = { ...raw };
  if (blank(next.voiceId)) next.voiceId = preset.voice.voiceId;
  if (blank(next.modelId)) next.modelId = preset.voice.modelId;
  if (preset.safety === 'kids') next.safetyProfile = 'kids';
  return next;
}

export function applyAudioPreset(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isSuperPresetId(raw.preset)) return raw;
  const preset = SUPER_PRESETS[raw.preset];
  const next: Record<string, unknown> = { ...raw };
  if (blank(next.selectedModelId) && next.routingMode !== 'auto') {
    const chosen = firstAudio(preset.music.modelIds);
    if (chosen) {
      next.selectedModelId = chosen;
      if (blank(next.routingMode)) next.routingMode = 'manual';
    }
  }
  if (blank(next.durationSec)) next.durationSec = preset.music.durationSec;
  if (typeof next.prompt === 'string' && preset.music.promptHint) {
    const hint = preset.music.promptHint;
    if (!next.prompt.toLowerCase().includes(hint.slice(0, 24).toLowerCase())) {
      next.prompt = `${next.prompt}. ${hint}`;
    }
  }
  if (preset.safety === 'kids') next.safetyProfile = 'kids';
  return next;
}
