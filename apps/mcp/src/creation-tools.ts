/**
 * Creation-quality MCP tools: model catalogs, cost estimates, genre presets,
 * editing, episode assembly, and a constrained upload URL.
 */
import type { LoarClient } from './loar-client.js';
import type { ToolDefinition } from './tools.js';

/** Genre presets the server knows; loar_list_presets returns what each one sets. */
const PRESET_ENUM = ['ugc', 'kids-stories', 'anime', 'sci-fi'] as const;

/** Prefix for paid tools' descriptions, telling the agent to get cost approval first. */
const PAID =
  "PAID. Call loar_estimate_cost and get the user's explicit approval before calling this. Pass clientToken ([A-Za-z0-9_-]{16,128}) so a retry does not double-charge.";

/** Accept an array or comma-separated string; returns at most `max` items, or undefined if empty. */
function stringList(value: unknown, max = 5): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.filter(
      (item): item is string => typeof item === 'string' && item.length > 0
    );
    return items.length ? items.slice(0, max) : undefined;
  }
  if (typeof value === 'string' && value.trim()) {
    const items = value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    return items.length ? items.slice(0, max) : undefined;
  }
  return undefined;
}

const listPresets: ToolDefinition = {
  name: 'loar_list_presets',
  description:
    'List curated genre presets (ugc, kids-stories, anime, sci-fi). Each preset names the video, image, voice, and music models, the style scaffold, aspect ratio, duration, and how to pass universe, cast, and reference-bundle ids. Explicit generation arguments override the preset.',
  inputSchema: { type: 'object', properties: {} },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async (client) => client.query('generation.listPresets'),
};

const listModels: ToolDefinition = {
  name: 'loar_list_models',
  description:
    'List the video, image, audio, and editing models the LOAR backend already knows about, including ids you can pass as model. Use kind to limit the catalog.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        description: 'Which catalog to return',
        enum: ['video', 'image', 'audio', 'editing', 'all'],
      },
    },
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  // Each catalog lives on its own router, so query only the ones asked for.
  handler: async (client, args) => {
    const kind = typeof args.kind === 'string' ? args.kind : 'all';
    const out: Record<string, unknown> = {};
    if (kind === 'video' || kind === 'all')
      out.video = await client.query('generation.listModels', {});
    if (kind === 'image' || kind === 'all') out.image = await client.query('image.listModels', {});
    if (kind === 'audio' || kind === 'all') out.audio = await client.query('audio.listModels', {});
    if (kind === 'editing' || kind === 'all')
      out.editing = await client.query('editing.listModels', {});
    return out;
  },
};

const estimateCost: ToolDefinition = {
  name: 'loar_estimate_cost',
  description:
    'Estimate credits for a video, image, audio, or editing job and return the current balance. You MUST call this and wait for the user to approve the cost before any paid generation, edit, dub, caption, lip-sync, or episode export.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        description: 'What to price',
        enum: ['video', 'image', 'audio', 'editing'],
      },
      model: { type: 'string', description: 'Model id. Omit to price the automatic choice.' },
      durationSec: { type: 'number', description: 'Duration in seconds for video or audio' },
      count: { type: 'number', description: 'Image count (1-4)' },
      resolution: { type: 'string', description: 'Video resolution, default 720p' },
      operation: {
        type: 'string',
        description: 'Editing operation when kind is editing',
        enum: ['upscale', 'restyle', 'remove_bg', 'extend'],
      },
      mode: {
        type: 'string',
        description: 'text_to_video, image_to_video, text_to_music, or text_to_sound',
      },
    },
    required: ['kind'],
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async (client, args) => {
    // Naming a model prices that model; otherwise video and image price the
    // router's automatic choice.
    const kind = args.kind;
    const model = typeof args.model === 'string' ? args.model : undefined;
    let estimate: unknown;
    if (kind === 'video') {
      estimate = await client.query('generation.estimateCost', {
        mode: args.mode === 'image_to_video' ? 'image_to_video' : 'text_to_video',
        durationSec: args.durationSec ?? 5,
        resolution: args.resolution ?? '720p',
        routingMode: model ? 'manual' : 'auto',
        selectedModelId: model,
      });
    } else if (kind === 'image') {
      estimate = await client.query('image.estimateCost', {
        task: 'text_to_image',
        numImages: args.count ?? 1,
        routingMode: model ? 'manual' : 'auto',
        selectedModelId: model,
      });
    } else if (kind === 'audio') {
      estimate = await client.query('audio.estimateCost', {
        mode: args.mode === 'text_to_sound' ? 'text_to_sound' : 'text_to_music',
        durationSec: args.durationSec ?? 15,
        modelId: model,
      });
    } else if (kind === 'editing') {
      estimate = await client.query('editing.estimateCost', {
        operation: args.operation ?? 'upscale',
        modelId: model,
      });
    } else {
      throw new Error('kind must be video, image, audio, or editing');
    }
    // The balance is a bonus: if it can't be read, still return the estimate.
    let balance: unknown = null;
    try {
      balance = await client.query('credits.getBalance', {});
    } catch {
      balance = null;
    }
    return {
      estimate,
      balance,
      approvalRequired: true,
      message: 'Show this estimate to the user and wait for approval before generating.',
    };
  },
};

const upscale: ToolDefinition = {
  name: 'loar_upscale',
  description: `${PAID} Upscale an image (2x-4x).`,
  inputSchema: {
    type: 'object',
    properties: {
      imageUrl: { type: 'string', description: 'HTTPS image URL you are allowed to edit' },
      scale: { type: 'number', description: 'Scale factor from 2 to 4. Default 4.' },
      model: { type: 'string', description: 'Upscale model id. Default upscale-esrgan.' },
      prompt: { type: 'string', description: 'Optional guidance prompt' },
    },
    required: ['imageUrl'],
  },
  handler: async (client, args) =>
    client.mutate('editing.upscale', {
      imageUrl: args.imageUrl,
      scale: args.scale,
      modelId: args.model,
      prompt: args.prompt,
    }),
};

const extendVideo: ToolDefinition = {
  name: 'loar_extend_video',
  description: `${PAID} Continue a video clip.`,
  inputSchema: {
    type: 'object',
    properties: {
      videoUrl: { type: 'string', description: 'HTTPS video URL' },
      prompt: { type: 'string', description: 'What happens next' },
      durationSec: { type: 'number', description: 'Extension length, 2-10 seconds' },
      model: { type: 'string', description: 'Extend model id' },
    },
    required: ['videoUrl', 'prompt'],
  },
  handler: async (client, args) =>
    client.mutate('editing.extend', {
      videoUrl: args.videoUrl,
      prompt: args.prompt,
      durationSec: args.durationSec,
      modelId: args.model,
    }),
};

const restyle: ToolDefinition = {
  name: 'loar_restyle',
  description: `${PAID} Restyle a video while keeping its motion.`,
  inputSchema: {
    type: 'object',
    properties: {
      videoUrl: { type: 'string', description: 'HTTPS video URL' },
      prompt: { type: 'string', description: 'The new look' },
      model: { type: 'string', description: 'Restyle model id' },
      strength: { type: 'number', description: '0.1-1, default 0.65' },
      clientToken: { type: 'string', description: 'Idempotency token' },
    },
    required: ['videoUrl', 'prompt'],
  },
  handler: async (client, args) =>
    client.mutate('editing.restyle', {
      videoUrl: args.videoUrl,
      prompt: args.prompt,
      modelId: args.model,
      strength: args.strength,
      clientToken: args.clientToken,
    }),
};

const removeBackground: ToolDefinition = {
  name: 'loar_remove_background',
  description: `${PAID} Remove the background from an image.`,
  inputSchema: {
    type: 'object',
    properties: {
      imageUrl: { type: 'string', description: 'HTTPS image URL' },
      model: { type: 'string', description: 'Background-removal model id' },
    },
    required: ['imageUrl'],
  },
  handler: async (client, args) =>
    client.mutate('editing.removeBackground', {
      imageUrl: args.imageUrl,
      modelId: args.model,
    }),
};

const lipsync: ToolDefinition = {
  name: 'loar_lipsync',
  description: `${PAID} Lip-sync a video to an audio track.`,
  inputSchema: {
    type: 'object',
    properties: {
      videoUrl: { type: 'string', description: 'HTTPS video URL' },
      audioUrl: { type: 'string', description: 'HTTPS audio URL' },
      clientToken: { type: 'string', description: 'Idempotency token' },
    },
    required: ['videoUrl', 'audioUrl'],
  },
  handler: async (client, args) =>
    client.mutate('lipsync.sync', {
      videoUrl: args.videoUrl,
      audioUrl: args.audioUrl,
      clientToken: args.clientToken,
    }),
};

const addCaptions: ToolDefinition = {
  name: 'loar_add_captions',
  description: `${PAID} Transcribe a video or audio URL into caption segments.`,
  inputSchema: {
    type: 'object',
    properties: {
      sourceUrl: { type: 'string', description: 'HTTPS media URL' },
      language: { type: 'string', description: 'Language hint, for example en' },
      model: { type: 'string', description: 'Transcription model id' },
    },
    required: ['sourceUrl'],
  },
  handler: async (client, args) =>
    client.mutate('captions.transcribe', {
      sourceUrl: args.sourceUrl,
      language: args.language,
      modelId: args.model,
    }),
};

const dubVideo: ToolDefinition = {
  name: 'loar_dub_video',
  description:
    'Create a dubbing project for a video. Pass voiceId and text to add the first spoken line. Generating the spoken audio is a separate paid step on that project; estimate cost before you do.',
  inputSchema: {
    type: 'object',
    properties: {
      videoUrl: { type: 'string', description: 'HTTPS video to dub' },
      title: { type: 'string', description: 'Project title' },
      voiceId: { type: 'string', description: 'ElevenLabs voice id for the first line' },
      text: { type: 'string', description: 'First line of dialogue' },
      characterName: { type: 'string', description: 'Speaker name' },
    },
    required: ['videoUrl'],
  },
  handler: async (client, args) => {
    // The first line needs both a voice and text; otherwise start with no lines.
    const scriptLines =
      typeof args.voiceId === 'string' && typeof args.text === 'string'
        ? [
            {
              voiceId: args.voiceId,
              text: args.text,
              characterName:
                typeof args.characterName === 'string' ? args.characterName : undefined,
            },
          ]
        : [];
    return client.mutate('dubbing.createProject', {
      baseVideoUrl: args.videoUrl,
      title: args.title,
      scriptLines,
    });
  },
};

const createEpisode: ToolDefinition = {
  name: 'loar_create_episode',
  description:
    'Create an episode from an ordered list of clips in a universe. clips is a JSON array of {nodeId, videoUrl, label}.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe id' },
      title: { type: 'string', description: 'Episode title' },
      description: { type: 'string', description: 'Short description' },
      clips: {
        type: 'string',
        description: 'JSON array of {nodeId, videoUrl, label}',
      },
    },
    required: ['universeId', 'title', 'clips'],
  },
  handler: async (client, args) => {
    // The schema asks for a JSON string, but a real array works too.
    const clips = typeof args.clips === 'string' ? JSON.parse(args.clips) : args.clips;
    return client.mutate('episodes.create', {
      universeId: args.universeId,
      title: args.title,
      description: args.description ?? '',
      clips,
    });
  },
};

const generateEpisodeFromScript: ToolDefinition = {
  name: 'loar_generate_episode_from_script',
  description: `${PAID} Split a script into clips, generate them, and assemble an episode. Pass preset or model to choose the look. Pass castMemberIds and stylePreset for consistency. Confirm the estimate first; this charges for every scene.`,
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe id' },
      title: { type: 'string', description: 'Episode title' },
      script: { type: 'string', description: 'Full script' },
      preset: { type: 'string', description: 'Genre preset', enum: [...PRESET_ENUM] },
      model: { type: 'string', description: 'Video model id. Overrides the preset.' },
      clipDurationSec: { type: 'number', description: '5, 10, 15, or 20' },
      castMemberIds: {
        type: 'array',
        description: 'Cast member ids, up to 5',
        items: { type: 'string' },
      },
      stylePreset: { type: 'string', description: 'Named style preset' },
      audio: {
        type: 'boolean',
        description: 'Generate sound with each clip. Can cost more. Default false.',
      },
    },
    required: ['universeId', 'title', 'script'],
  },
  handler: async (client, args) => {
    const model = typeof args.model === 'string' ? args.model : undefined;
    // This endpoint isn't sent the genre preset, so only its visual style carries
    // over. An explicit stylePreset wins.
    const presetStyle: Record<string, string> = {
      ugc: 'documentary',
      'kids-stories': 'ghibli',
      anime: 'anime',
      'sci-fi': 'cinematic',
    };
    const stylePreset =
      typeof args.stylePreset === 'string'
        ? args.stylePreset
        : typeof args.preset === 'string'
          ? presetStyle[args.preset]
          : undefined;
    return client.mutate('episodes.generateFromScript', {
      universeId: args.universeId,
      title: args.title,
      script: args.script,
      clipDurationSec: args.clipDurationSec,
      castMemberIds: stringList(args.castMemberIds),
      stylePreset,
      audio: args.audio === true,
      selectedModelId: model,
      routingMode: model ? 'manual' : undefined,
    });
  },
};

const exportEpisode: ToolDefinition = {
  name: 'loar_export_episode',
  description: `${PAID} Export an episode to a single MP4. Returns a job id to poll.`,
  inputSchema: {
    type: 'object',
    properties: {
      episodeId: { type: 'string', description: 'Episode id' },
    },
    required: ['episodeId'],
  },
  handler: async (client, args) => client.mutate('episodes.export', { episodeId: args.episodeId }),
};

const getUploadUrl: ToolDefinition = {
  name: 'loar_get_upload_url',
  description:
    'Mint a one-time PUT URL for a local image, video, or audio file. Declare the content type and size first. Allowed types are jpeg, png, webp, gif, mp4, webm, mpeg, and wav, with a size cap per type. PUT the raw bytes to uploadUrl. The server does not fetch a URL you supply.',
  inputSchema: {
    type: 'object',
    properties: {
      filename: { type: 'string', description: 'File name, no path' },
      contentType: { type: 'string', description: 'MIME type, for example image/png or video/mp4' },
      sizeBytes: { type: 'number', description: 'Exact file size in bytes' },
    },
    required: ['contentType', 'sizeBytes'],
  },
  handler: async (client, args) => {
    const granted = await client.mutate<{
      uploadUrl: string;
      method: string;
      headers: Record<string, string>;
      contentType: string;
      maxBytes: number;
      expiresInSec: number;
    }>('storage.createUploadUrl', {
      filename: args.filename,
      contentType: args.contentType,
      sizeBytes: args.sizeBytes,
    });
    // The server may return a relative path; make it absolute for the caller.
    const uploadUrl = granted.uploadUrl.startsWith('http')
      ? granted.uploadUrl
      : `${client.baseUrl}${granted.uploadUrl}`;
    return { ...granted, uploadUrl };
  },
};

const generateMusic: ToolDefinition = {
  name: 'loar_generate_music',
  description: `${PAID} Generate music or a score. Pass preset to use that genre's music model and duration; model and durationSec override the preset.`,
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'What the music should feel like' },
      preset: { type: 'string', description: 'Genre preset', enum: [...PRESET_ENUM] },
      model: {
        type: 'string',
        description:
          "Audio model id, or one from loar_gpu_status to run on the user's own GPU. Overrides the preset.",
      },
      durationSec: {
        type: 'number',
        description: 'Duration in seconds, up to 60. Overrides the preset.',
      },
    },
    required: ['prompt'],
  },
  handler: async (client, args) => {
    const model = typeof args.model === 'string' ? args.model : undefined;
    return client.mutate('audio.generate', {
      prompt: args.prompt,
      preset: args.preset,
      durationSec: args.durationSec,
      selectedModelId: model,
      routingMode: model ? 'manual' : undefined,
      mode: 'text_to_music',
    });
  },
};

/** Added to the full tool list in tools.ts. */
export const CREATION_TOOLS: ToolDefinition[] = [
  listPresets,
  listModels,
  estimateCost,
  upscale,
  extendVideo,
  restyle,
  removeBackground,
  lipsync,
  addCaptions,
  dubVideo,
  createEpisode,
  generateEpisodeFromScript,
  exportEpisode,
  getUploadUrl,
  generateMusic,
];
