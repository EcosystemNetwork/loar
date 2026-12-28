/**
 * Tools for the user's own GPU, connected with LOAR GPU or `loar gpu start`.
 * Images, video and music run on it through the normal generate tools: pass a
 * modelId from loar_gpu_status as `model`. See docs/own-gpu.md.
 */
import type { ToolDefinition } from './tools.js';

interface Capabilities {
  connected: boolean;
  machines: unknown[];
  models: Array<{ kind: string; modelId: string; [key: string]: unknown }>;
  voices: unknown[];
}

const TOOL_FOR_KIND: Record<string, string> = {
  image: 'loar_generate_image',
  video: 'loar_generate_video',
  music: 'loar_generate_music',
  voice: 'loar_gpu_voice',
};

const status: ToolDefinition = {
  name: 'loar_gpu_status',
  description:
    "See the user's own connected GPUs and what they can make right now: images, video, music and voice, with the model id to pass and the tool to use for each. Those models run on the user's computer and cost no provider money. If one isn't ready, reason says what to do. Free to call.",
  inputSchema: { type: 'object', properties: {} },
  handler: async (client) => {
    const { models, ...rest } = await client.query<Capabilities>('gpu.capabilities');
    return {
      ...rest,
      models: models.map(({ procedure: _p, scope: _s, ...m }) => ({
        ...m,
        tool: TOOL_FOR_KIND[m.kind],
      })),
    };
  },
};

const voice: ToolDefinition = {
  name: 'loar_gpu_voice',
  description:
    "Speak text on the user's own GPU. No credits, so no cost approval is needed. kokoro-82m has preset voices (ids in loar_gpu_status); chatterbox can copy a voice from a clip. Waits for the audio and returns audioUrl; the first line after the GPU starts can take minutes. If the call times out, the line may still be made, so tell the user before trying again.",
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'What to say, up to 5000 characters' },
      modelId: {
        type: 'string',
        description: 'Voice engine (default kokoro-82m)',
        enum: ['kokoro-82m', 'chatterbox'],
      },
      voice: { type: 'string', description: 'Kokoro voice id, e.g. bm_george' },
      speed: { type: 'number', description: '0.5 to 2 (default 1)', minimum: 0.5, maximum: 2 },
      exaggeration: {
        type: 'number',
        description: 'Chatterbox only: how emotional, 0.25 to 2 (default 0.5)',
        minimum: 0.25,
        maximum: 2,
      },
      referenceAudioUrl: {
        type: 'string',
        description: 'Chatterbox only: a clip of the voice to copy, uploaded to LOAR',
      },
      voiceConsent: {
        type: 'boolean',
        description:
          'Required with referenceAudioUrl. Set true only after the user says they have the right to use this voice.',
      },
      entityId: { type: 'string', description: 'Entity to attach the audio to (optional)' },
      universeId: { type: 'string', description: 'Universe ID (optional)' },
    },
    required: ['text'],
  },
  handler: async (client, args) =>
    client.mutate('voice.synthesizeLocal', { ...args, modelId: args.modelId ?? 'kokoro-82m' }),
};

export const GPU_TOOLS: ToolDefinition[] = [status, voice];
