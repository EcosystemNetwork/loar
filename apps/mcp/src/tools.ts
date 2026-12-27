/**
 * LOAR MCP Tools — Exposes LOAR platform capabilities as MCP tools
 *
 * Each tool wraps a tRPC endpoint, providing AI agents with typed
 * access to entity creation, content generation, marketplace operations,
 * universe management, and more.
 */
import type { LoarClient } from './loar-client';
import { CREATION_TOOLS } from './creation-tools.js';
import { NPC_TOOLS } from './npc-tools.js';

// ── Tool Definition Type ───────────────────────────────────────────────

/** The subset of JSON Schema used to describe tool arguments to MCP clients. */
export interface JsonSchemaProperty {
  type: string;
  description?: string;
  enum?: string[];
  items?: JsonSchemaProperty;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

/** MCP tool annotations: hints clients use to decide what needs user approval. */
export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/**
 * One MCP tool: its name, the description and input schema shown to the
 * agent, and the handler that runs it by calling the LOAR server through
 * LoarClient (usually a single tRPC query or mutation).
 */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, JsonSchemaProperty>;
    required?: string[];
  };
  annotations?: ToolAnnotations;
  handler: (client: LoarClient, args: Record<string, unknown>) => Promise<unknown>;
}

/** Money-moving, key-minting, and listing tools. Hidden on the hosted connector unless the token includes mcp_privileged. */
export const PRIVILEGED_HOSTED_TOOL_NAMES = [
  'loar_uniswap_swap',
  'loar_uniswap_swap_to_loar',
  'loar_arc_pay',
  'loar_create_api_key',
  'loar_mint_content_nft',
  'loar_create_listing',
  'loar_ens_claim_agent_subname',
  'loar_universe_buy_license',
  'loar_universe_report_royalty',
  'loar_universe_create_webhook',
  'loar_universe_delete_webhook',
] as const;

const PRIVILEGED_HOSTED_TOOLS = new Set<string>(PRIVILEGED_HOSTED_TOOL_NAMES);

/**
 * The tools to expose for a session. Local ("full") sessions get every tool;
 * the hosted connector hides the privileged ones above unless the user's
 * token carries the `mcp_privileged` scope.
 */
export function toolsForSession(options?: {
  profile?: 'full' | 'hosted';
  scopes?: string[];
}): ToolDefinition[] {
  if (options?.profile !== 'hosted') return ALL_TOOLS;
  const allowPrivileged = (options.scopes ?? []).includes('mcp_privileged');
  if (allowPrivileged) return ALL_TOOLS;
  return ALL_TOOLS.filter((tool) => !PRIVILEGED_HOSTED_TOOLS.has(tool.name));
}

// ── Argument coercion ──────────────────────────────────────────────────
//
// Schemas advertise real arrays and booleans. Older agents and prompts sent
// comma-separated strings and "true"/"false", so both shapes are accepted.

/** Accepts an array or a comma-separated string; returns trimmed, non-empty strings. */
export function toStringArray(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return undefined;
}

/** Accepts a boolean or the strings "true"/"false"; anything else → undefined. */
export function toBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

/** Schema helper: an array-of-strings property, optionally limited to `values`. */
const stringArray = (description: string, values?: string[]): JsonSchemaProperty => ({
  type: 'array',
  description,
  items: values ? { type: 'string', enum: values } : { type: 'string' },
});

/** Every entity kind the server accepts (entityKindSchema). */
const ENTITY_KINDS = [
  'person',
  'place',
  'thing',
  'faction',
  'event',
  'lore',
  'species',
  'vehicle',
  'technology',
  'organization',
  'moodboard',
  'style_pack',
  'voice',
  'likeness',
  'persona',
  'timeline',
  'reality',
  'dimension',
  'plane',
  'realm',
  'domain',
];

/** Asset types an asset pack can include (loar_create_asset_pack). */
const PACK_CAPABILITIES = [
  'portrait',
  'hero_image',
  'product_shot',
  'keyframe_image',
  'voice',
  'sound_motif',
  'ambience_sound',
  'sound_effect',
  'intro_video',
  'establishing_shot',
  'animated_short',
  '3d_model',
  'lore_card',
];

/** Permissions that can be granted to an AI agent (loar_create_ai_agent). */
const AGENT_PERMISSIONS = [
  'create_entities',
  'generate_assets',
  'submit_canon',
  'manage_storylines',
  'negotiate_collabs',
  'moderate',
];

// ── Entity Tools ───────────────────────────────────────────────────────

const createEntity: ToolDefinition = {
  name: 'loar_create_entity',
  description:
    'Create a new entity (character, place, thing, faction, event, lore, etc.) in a universe or as standalone',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Entity name' },
      description: { type: 'string', description: 'Entity description' },
      kind: {
        type: 'string',
        description: 'Entity type',
        enum: [
          'person',
          'place',
          'thing',
          'faction',
          'event',
          'lore',
          'species',
          'vehicle',
          'technology',
          'organization',
        ],
      },
      universeAddress: {
        type: 'string',
        description: 'Universe contract address (optional for standalone)',
      },
      parentId: { type: 'string', description: 'Parent entity ID (optional)' },
    },
    required: ['name', 'description', 'kind'],
  },
  handler: async (client, args) => {
    return client.mutate('entities.create', args);
  },
};

const listEntities: ToolDefinition = {
  name: 'loar_list_entities',
  description: 'List entities in a universe, optionally filtered by kind',
  inputSchema: {
    type: 'object',
    properties: {
      universeAddress: { type: 'string', description: 'Universe contract address' },
      kind: { type: 'string', description: 'Filter by entity kind (optional)', enum: ENTITY_KINDS },
      limit: { type: 'number', description: 'Page size, max 200 (optional)', maximum: 200 },
      cursor: { type: 'string', description: 'nextCursor from the previous page (optional)' },
    },
    required: ['universeAddress'],
  },
  handler: async (client, args) => {
    return client.query('entities.list', args);
  },
};

const getEntity: ToolDefinition = {
  name: 'loar_get_entity',
  description: 'Get full details of a specific entity by ID',
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'Entity ID' },
    },
    required: ['entityId'],
  },
  handler: async (client, args) => {
    return client.query('entities.get', args);
  },
};

// ── Generation Tools ───────────────────────────────────────────────────

const generateVideo: ToolDefinition = {
  name: 'loar_generate_video',
  description:
    "PAID. Call loar_estimate_cost and get the user's explicit approval before calling this. Generate a video. Pass preset (ugc, kids-stories, anime, sci-fi) to apply a genre bundle; any field you set overrides that preset. Pass clientToken (16-128 chars [A-Za-z0-9_-]) so a retry does not double-charge. Pass castMemberIds, referenceBundleEntityId, startFrameUrl, and endFrameUrl to keep characters and worlds consistent.",
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Text prompt describing the video' },
      preset: {
        type: 'string',
        description: 'Genre preset. Explicit fields below override its defaults.',
        enum: ['ugc', 'kids-stories', 'anime', 'sci-fi'],
      },
      mode: {
        type: 'string',
        description: 'Generation mode',
        enum: ['text_to_video', 'image_to_video'],
      },
      model: {
        type: 'string',
        description:
          'Model id from loar_list_models or loar_list_presets. Overrides the preset model.',
      },
      durationSec: {
        type: 'number',
        description: 'Video duration in seconds (1-20). Overrides the preset.',
      },
      aspectRatio: {
        type: 'string',
        description: 'Aspect ratio such as 9:16 or 16:9. Overrides the preset.',
      },
      resolution: {
        type: 'string',
        description: 'Resolution such as 720p or 1080p. Overrides the preset.',
      },
      imageUrl: {
        type: 'string',
        description: 'Input image URL (required for image_to_video mode)',
      },
      universeId: {
        type: 'string',
        description: 'Universe ID so generation follows that world',
      },
      castMemberIds: {
        type: 'array',
        description: 'Up to 5 cast member ids for character consistency',
        items: { type: 'string' },
      },
      referenceBundleEntityId: {
        type: 'string',
        description: 'Entity whose reference bundle locks character identity',
      },
      startFrameUrl: { type: 'string', description: 'Start frame image URL' },
      endFrameUrl: { type: 'string', description: 'End frame image URL' },
      stylePreset: {
        type: 'string',
        description:
          'Named style preset (anime, ghibli, cinematic, documentary, ...). Overrides the genre style.',
      },
      cameraPreset: {
        type: 'string',
        description: 'Camera move such as handheld_subtle or crane_up',
      },
      clientToken: {
        type: 'string',
        description:
          'Idempotency token, [A-Za-z0-9_-]{16,128}. Reuse on retry, never across different requests.',
      },
    },
    required: ['prompt'],
  },
  handler: async (client, args) => {
    // An explicit model switches routing to manual; otherwise Smart Auto picks.
    const model = typeof args.model === 'string' ? args.model : undefined;
    const castMemberIds = stringList(args.castMemberIds);
    return client.mutate('generation.generate', {
      prompt: args.prompt,
      preset: args.preset,
      mode: args.mode,
      durationSec: args.durationSec,
      aspectRatio: args.aspectRatio,
      resolution: args.resolution,
      imageUrl: args.imageUrl,
      universeId: args.universeId,
      castMemberIds,
      referenceBundleEntityId: args.referenceBundleEntityId,
      useReferenceBundle: args.referenceBundleEntityId ? true : undefined,
      startFrameUrl: args.startFrameUrl,
      endFrameUrl: args.endFrameUrl,
      stylePreset: args.stylePreset,
      cameraPreset: args.cameraPreset,
      clientToken: args.clientToken,
      selectedModelId: model,
      routingMode: model ? 'manual' : undefined,
    });
  },
};

/**
 * Like toStringArray, but drops non-strings and caps the list at 5 items
 * (the server's cast limit). Returns undefined for an empty list.
 */
function stringList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.filter(
      (item): item is string => typeof item === 'string' && item.length > 0
    );
    return items.length ? items.slice(0, 5) : undefined;
  }
  if (typeof value === 'string' && value.trim()) {
    const items = value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    return items.length ? items.slice(0, 5) : undefined;
  }
  return undefined;
}

const generateImage: ToolDefinition = {
  name: 'loar_generate_image',
  description:
    "PAID. Call loar_estimate_cost and get the user's explicit approval before calling this. Generate images. Pass preset to apply a genre bundle; model, count, and aspectRatio override the preset. Pass clientToken so a retry does not double-charge. Pass referenceBundleEntityId to lock character identity.",
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Text prompt describing the image' },
      preset: {
        type: 'string',
        description: 'Genre preset. Explicit fields override its defaults.',
        enum: ['ugc', 'kids-stories', 'anime', 'sci-fi'],
      },
      model: { type: 'string', description: 'Image model id. Overrides the preset model.' },
      count: { type: 'number', description: 'Number of images to generate (1-4, default 1)' },
      aspectRatio: {
        type: 'string',
        description: 'Image size preset',
        enum: [
          'square_hd',
          'square',
          'portrait_4_3',
          'portrait_16_9',
          'landscape_4_3',
          'landscape_16_9',
        ],
      },
      universeId: { type: 'string', description: 'Universe ID' },
      referenceBundleEntityId: {
        type: 'string',
        description: 'Entity whose reference bundle locks character identity',
      },
      stylePackEntityId: { type: 'string', description: 'Style pack entity id' },
      clientToken: {
        type: 'string',
        description: 'Idempotency token, [A-Za-z0-9_-]{16,128}',
      },
      negativePrompt: { type: 'string', description: 'What to avoid (optional)' },
      entityId: { type: 'string', description: 'Entity for wiki context (optional)' },
    },
    required: ['prompt'],
  },
  handler: async (client, args) => {
    const model = typeof args.model === 'string' ? args.model : undefined;
    return client.mutate('image.generate', {
      prompt: args.prompt,
      preset: args.preset,
      // numImages / imageSize are the server's own names; accept them too.
      // portrait_9_16 was advertised before 0.3.0 but never existed.
      numImages: args.numImages ?? args.count,
      imageSize:
        (args.imageSize ?? args.aspectRatio) === 'portrait_9_16'
          ? 'portrait_16_9'
          : (args.imageSize ?? args.aspectRatio),
      negativePrompt: args.negativePrompt,
      universeId: args.universeId,
      entityId: args.entityId,
      referenceBundleEntityId: args.referenceBundleEntityId,
      useReferenceBundle: args.referenceBundleEntityId ? true : undefined,
      stylePackEntityId: args.stylePackEntityId,
      clientToken: args.clientToken,
      selectedModelId: model,
      routingMode: model ? 'manual' : undefined,
    });
  },
};

const createAssetPack: ToolDefinition = {
  name: 'loar_create_asset_pack',
  description:
    'Generate a complete asset pack for an entity (portrait, voice, 3D model, lore card, etc.). Spends credits; returns a jobId. Pass clientToken so a retry does not double-charge.',
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'Entity to generate assets for' },
      capabilities: stringArray(
        'What to generate (default portrait + lore_card)',
        PACK_CAPABILITIES
      ),
      clientToken: {
        type: 'string',
        description:
          'Idempotency token, [A-Za-z0-9_-]{16,128}. Reuse on retry, never across different requests.',
      },
    },
    required: ['entityId'],
  },
  handler: async (client, args) => {
    const capabilities = toStringArray(args.capabilities) ?? ['portrait', 'lore_card'];
    // studio.createEntityPack needs the entity's kind, name and description.
    // Always read them from the entity rather than from the tool call, and
    // forward only the advertised fields: never spread `args`, which would
    // pass unadvertised webhookUrl / prompt overrides straight to the server.
    const entity = await client.query<{ kind?: string; name?: string; description?: string }>(
      'entities.get',
      { entityId: args.entityId }
    );
    return client.mutate('studio.createEntityPack', {
      entityId: args.entityId,
      entityKind: entity?.kind,
      entityName: entity?.name,
      entityDescription: entity?.description || entity?.name,
      capabilities,
      ...(typeof args.clientToken === 'string' ? { clientToken: args.clientToken } : {}),
    });
  },
};

// ── Universe Tools ─────────────────────────────────────────────────────

const listUniverses: ToolDefinition = {
  name: 'loar_list_universes',
  description: 'List all universes on the platform',
  inputSchema: {
    type: 'object',
    properties: {},
  },
  handler: async (client) => {
    return client.query('universes.getAll', {});
  },
};

const getUniverse: ToolDefinition = {
  name: 'loar_get_universe',
  description: 'Get details of a specific universe',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Universe ID or address' },
    },
    required: ['id'],
  },
  handler: async (client, args) => {
    return client.query('universes.get', args);
  },
};

// ── Marketplace Tools ──────────────────────────────────────────────────

const submitToCanon: ToolDefinition = {
  name: 'loar_submit_to_canon',
  description:
    "Submit content for inclusion in a universe's canon. Goes through token-weighted community voting.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe to submit to' },
      universeToken: { type: 'string', description: 'Universe token address' },
      submissionType: {
        type: 'string',
        description: 'Submission type',
        enum: ['CHARACTER', 'PLOT_ARC', 'LOCATION', 'LORE_RULE'],
      },
      title: { type: 'string', description: 'Submission title' },
      description: { type: 'string', description: 'Detailed description' },
      contentHash: { type: 'string', description: 'Content hash' },
      metadataURI: { type: 'string', description: 'Metadata URI' },
    },
    required: [
      'universeId',
      'universeToken',
      'submissionType',
      'title',
      'description',
      'contentHash',
      'metadataURI',
    ],
  },
  handler: async (client, args) => {
    return client.mutate('marketplace.submit', args);
  },
};

const getCanon: ToolDefinition = {
  name: 'loar_get_canon',
  description: 'Get accepted canon entries for a universe',
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID' },
    },
    required: ['universeId'],
  },
  handler: async (client, args) => {
    return client.query('marketplace.getCanon', args);
  },
};

// ── AI Agent Tools ─────────────────────────────────────────────────────

const listAIAgents: ToolDefinition = {
  name: 'loar_list_ai_agents',
  description: 'List AI agents assigned to a universe',
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID' },
    },
    required: ['universeId'],
  },
  handler: async (client, args) => {
    return client.query('aiAgents.listByUniverse', args);
  },
};

const runPipeline: ToolDefinition = {
  name: 'loar_run_pipeline',
  description: 'Execute an AI agent pipeline (multi-step automated workflow)',
  inputSchema: {
    type: 'object',
    properties: {
      pipelineId: { type: 'string', description: 'Pipeline ID to execute' },
    },
    required: ['pipelineId'],
  },
  handler: async (client, args) => {
    return client.mutate('aiPipelines.run', args);
  },
};

const getPipelineRun: ToolDefinition = {
  name: 'loar_get_pipeline_run',
  description: 'Get the status and results of a pipeline execution',
  inputSchema: {
    type: 'object',
    properties: {
      runId: { type: 'string', description: 'Pipeline run ID' },
    },
    required: ['runId'],
  },
  handler: async (client, args) => {
    return client.query('aiPipelines.getRun', args);
  },
};

// ── AI Agent Management Tools (G5) ────────────────────────────────────

const createAIAgent: ToolDefinition = {
  name: 'loar_create_ai_agent',
  description:
    'Create a new AI agent owned by the calling user. Agents run pipelines on a budget against specified permissions.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Agent display name' },
      type: {
        type: 'string',
        description: 'Agent type',
        enum: ['content_creator', 'universe_manager', 'moderator', 'universe_representative'],
      },
      description: { type: 'string', description: 'Optional agent bio' },
      universeId: {
        type: 'string',
        description: 'Universe scope (optional — omit for cross-universe agents)',
      },
      permissions: stringArray('Permissions the agent gets (at least one)', AGENT_PERMISSIONS),
      useBYOK: {
        type: 'boolean',
        description: "Bill generations against the owner's BYOK keys instead of platform credits",
      },
    },
    required: ['name', 'type', 'permissions'],
  },
  handler: async (client, args) => {
    const permissions = toStringArray(args.permissions) ?? [];
    return client.mutate('aiAgents.create', { ...args, permissions });
  },
};

const updatePipeline: ToolDefinition = {
  name: 'loar_update_pipeline',
  description: 'Update an existing AI pipeline (name, description, or steps)',
  inputSchema: {
    type: 'object',
    properties: {
      pipelineId: { type: 'string', description: 'Pipeline ID to update' },
      name: { type: 'string', description: 'New name (optional)' },
      description: { type: 'string', description: 'New description (optional)' },
    },
    required: ['pipelineId'],
  },
  handler: async (client, args) => {
    return client.mutate('aiPipelines.update', args);
  },
};

const createApiKey: ToolDefinition = {
  name: 'loar_create_api_key',
  description:
    'Issue a scoped API key for external automation (Zapier, custom scripts, MCP clients). Returns the secret once — store it immediately.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Human-readable key name' },
      permissions: stringArray(
        "Permissions the key may use (a subset of the caller's permissions)"
      ),
      expiresInDays: {
        type: 'number',
        description: 'Optional expiry in days; omit for no expiry',
      },
    },
    required: ['name', 'permissions'],
  },
  handler: async (client, args) => {
    const permissions = toStringArray(args.permissions) ?? [];
    return client.mutate('apiKeys.create', { ...args, permissions });
  },
};

// ── Profile Tools ──────────────────────────────────────────────────────

const getProfile: ToolDefinition = {
  name: 'loar_get_profile',
  description: 'Get a user profile by username',
  inputSchema: {
    type: 'object',
    properties: {
      username: { type: 'string', description: 'Username to look up' },
    },
    required: ['username'],
  },
  handler: async (client, args) => {
    return client.query('profiles.getByUsername', args);
  },
};

const discoverProfiles: ToolDefinition = {
  name: 'loar_discover_profiles',
  description: 'Discover public creator profiles with optional search and tag filters',
  inputSchema: {
    type: 'object',
    properties: {
      search: { type: 'string', description: 'Search query (optional)' },
      limit: { type: 'number', description: 'Max results (default 20)' },
    },
  },
  handler: async (client, args) => {
    return client.query('profiles.discover', args);
  },
};

// ── Talent Agent Tools ─────────────────────────────────────────────────

const discoverTalentAgents: ToolDefinition = {
  name: 'loar_discover_talent_agents',
  description:
    'Browse talent agents on the platform. Filter by specialties and verification status.',
  inputSchema: {
    type: 'object',
    properties: {
      search: { type: 'string', description: 'Search by name or agency' },
      specialties: stringArray('Specialties filter'),
      verifiedOnly: { type: 'boolean', description: 'Only show verified agents' },
    },
  },
  handler: async (client, args) => {
    const specialties = toStringArray(args.specialties);
    return client.query('talentAgents.discover', { ...args, specialties });
  },
};

// ── Pipeline Step Tools (Internal actions for AI agent pipeline steps) ──

const generateVoice: ToolDefinition = {
  name: 'loar_generate_voice',
  description:
    "PAID. Call loar_estimate_cost and get approval before calling this. Synthesize speech. Pass preset to use that genre's narration voice; voiceId and modelId override the preset. Kids-stories enforces the stricter safety check on the text.",
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'Text to synthesize' },
      preset: {
        type: 'string',
        description: 'Genre preset. Supplies the voice when voiceId is omitted.',
        enum: ['ugc', 'kids-stories', 'anime', 'sci-fi'],
      },
      voiceId: { type: 'string', description: 'ElevenLabs voice ID. Overrides the preset voice.' },
      modelId: {
        type: 'string',
        description: 'TTS model. Overrides the preset (default eleven_flash_v2_5).',
        enum: ['eleven_flash_v2_5', 'eleven_multilingual_v2', 'eleven_turbo_v2', 'eleven_v3'],
      },
      entityId: { type: 'string', description: 'Entity to attach audio to (optional)' },
      clientToken: {
        type: 'string',
        description: 'Idempotency token, [A-Za-z0-9_-]{16,128}',
      },
    },
    required: ['text'],
  },
  handler: async (client, args) => {
    return client.mutate('voice.synthesize', {
      text: args.text,
      preset: args.preset,
      voiceId: args.voiceId,
      modelId: args.modelId,
      entityId: args.entityId,
      clientToken: args.clientToken,
    });
  },
};

const generate3D: ToolDefinition = {
  name: 'loar_generate_3d',
  description:
    'Generate a 3D model from a text prompt or from 1–4 reference images (Tripo3D when the user has a Tripo key, else Meshy). For a wiki character or prop, prefer loar_entity_to_3d. Returns a jobId.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Text prompt (text-to-3D)' },
      imageUrls: stringArray(
        'Reference image URLs for image-to-3D. With Tripo, 2–4 images are read as front, left, back, right.'
      ),
      quality: {
        type: 'string',
        description: 'Tripo only: hifi (detailed) or game (clean low-poly topology)',
        enum: ['hifi', 'game'],
      },
      entityId: { type: 'string', description: 'Entity to attach the model to (optional)' },
      universeId: { type: 'string', description: 'Universe (optional)' },
    },
  },
  handler: async (client, args) => {
    // `imageUrl` (single) was this tool's input before 0.3.0.
    const { imageUrl, imageUrls, ...rest } = args;
    const urls = toStringArray(imageUrls) ?? (imageUrl ? [String(imageUrl)] : []);
    if (urls.length > 0) {
      const { prompt: _prompt, ...imageArgs } = rest;
      return client.mutate('threed.imageTo3D', { ...imageArgs, imageUrls: urls });
    }
    if (!rest.prompt) throw new Error('Provide a prompt or at least one image URL');
    return client.mutate('threed.textTo3DPreview', rest);
  },
};

// ── Characters in 3D (Tripo: model → rig → animate) ────────────────────

/** Skeleton types Tripo can rig. */
const RIG_TYPES = ['biped', 'quadruped', 'hexapod', 'octopod', 'avian', 'serpentine', 'aquatic'];

const entityTo3D: ToolDefinition = {
  name: 'loar_entity_to_3d',
  description:
    "Turn a wiki entity's cover art into a 3D model saved on the entity. Needs the user's Tripo key and manage rights on the entity. Returns a jobId; check it with loar_get_job_status.",
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'Entity to model' },
      quality: {
        type: 'string',
        description: 'hifi (default, detailed) or game (clean low-poly topology)',
        enum: ['hifi', 'game'],
      },
      imageUrl: { type: 'string', description: 'Override the source art (defaults to the cover)' },
    },
    required: ['entityId'],
  },
  handler: async (client, args) => client.mutate('tripo.entityTo3D', args),
};

const characterPuppet: ToolDefinition = {
  name: 'loar_make_character_puppet',
  description:
    "One step from a character's art to a rigged, animated 3D puppet: model, rig and default clips (idle/walk/run for bipeds). Use loar_rig_character instead if the entity already has a model. Returns a jobId.",
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'Character entity' },
      rigType: { type: 'string', description: 'Skeleton (default biped)', enum: RIG_TYPES },
      animations: stringArray('Clip ids, max 10 (see loar_animation_catalog). Omit for defaults.'),
      imageUrl: { type: 'string', description: 'Override the source art (defaults to the cover)' },
    },
    required: ['entityId'],
  },
  handler: async (client, args) =>
    client.mutate('tripo.characterPuppet', {
      ...args,
      ...(args.animations !== undefined ? { animations: toStringArray(args.animations) } : {}),
    }),
};

const rigCharacter: ToolDefinition = {
  name: 'loar_rig_character',
  description:
    'Rig the 3D model a character entity already has (no new body is generated), optionally adding clips. rigType auto lets Tripo pick the skeleton. Returns a jobId.',
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'Character entity with a 3D model' },
      rigType: {
        type: 'string',
        description: 'Skeleton (default auto)',
        enum: ['auto', ...RIG_TYPES],
      },
      animations: stringArray('Clip ids, max 10 (see loar_animation_catalog). Optional.'),
    },
    required: ['entityId'],
  },
  handler: async (client, args) =>
    client.mutate('tripo.rigEntityModel', {
      ...args,
      ...(args.animations !== undefined ? { animations: toStringArray(args.animations) } : {}),
    }),
};

const animateCharacter: ToolDefinition = {
  name: 'loar_animate_character',
  description:
    'Add motion clips to an already-rigged character. Clips merge into its library (same clip id replaces). Only one animate job per character at a time. Returns a jobId.',
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'Rigged character entity' },
      animations: stringArray('Clip ids, 1–10 (see loar_animation_catalog)'),
    },
    required: ['entityId', 'animations'],
  },
  handler: async (client, args) =>
    client.mutate('tripo.animateCharacter', {
      ...args,
      animations: toStringArray(args.animations) ?? [],
    }),
};

const animationCatalog: ToolDefinition = {
  name: 'loar_animation_catalog',
  description:
    'List the animation clip ids a skeleton type accepts, grouped, plus the per-job maximum. Call before loar_animate_character.',
  inputSchema: {
    type: 'object',
    properties: {
      rigType: { type: 'string', description: 'Skeleton type', enum: RIG_TYPES },
    },
    required: ['rigType'],
  },
  handler: async (client, args) => client.query('tripo.animationCatalog', args),
};

const generateSoundEffect: ToolDefinition = {
  name: 'loar_generate_sound_effect',
  description: 'Generate a sound effect from a text description',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'Description of the sound effect (max 500 chars)' },
      durationSeconds: {
        type: 'number',
        description: 'Duration in seconds, 0.5–22 (optional)',
        minimum: 0.5,
        maximum: 22,
      },
      entityId: { type: 'string', description: 'Entity to attach audio to (optional)' },
    },
    required: ['text'],
  },
  handler: async (client, args) => {
    // The server reads `text`; this tool asked for `prompt` before 0.3.0.
    const { prompt, ...rest } = args;
    return client.mutate('voice.soundEffect', { ...rest, text: rest.text ?? prompt });
  },
};

const createContent: ToolDefinition = {
  name: 'loar_create_content',
  description: 'Create a content item (episode, artwork, etc.) in the gallery',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Content title' },
      description: { type: 'string', description: 'Content description' },
      mediaUrl: { type: 'string', description: 'URL of the media file' },
      mediaType: {
        type: 'string',
        description: 'Media type (use ai-image / ai-video for AI-generated media)',
        enum: ['image', 'video', 'ai-image', 'ai-video', 'audio', '3d'],
      },
      universeId: { type: 'string', description: 'Universe to associate with (optional)' },
      classification: {
        type: 'string',
        description:
          "Rights: original (the user made it), fan (fan work on someone else's IP), licensed (they hold a licence). Ask the user; do not guess.",
        enum: ['fan', 'original', 'licensed'],
      },
      license: {
        type: 'string',
        description: 'Licence the user publishes under (default all-rights-reserved)',
        enum: ['all-rights-reserved', 'cc-by', 'cc-by-sa', 'cc-by-nc', 'cc0', 'fan-work'],
      },
      usesCopyrightedMaterial: {
        type: 'boolean',
        description: 'Whether it includes copyrighted material owned by others (default false)',
      },
      visibility: {
        type: 'string',
        description: 'Default public',
        enum: ['public', 'private', 'unlisted'],
      },
      sourceGenerationId: {
        type: 'string',
        description: 'Generation this media came from (optional)',
      },
    },
    required: ['title', 'mediaUrl', 'mediaType', 'classification'],
  },
  handler: async (client, args) => {
    // content.create requires an ipDeclaration; build it from the flat fields.
    const { license, usesCopyrightedMaterial, mediaType, ...rest } = args;
    const declaration =
      (rest.ipDeclaration as Record<string, unknown> | undefined) ??
      ({
        isOriginal: rest.classification === 'original',
        usesCopyrightedMaterial: toBoolean(usesCopyrightedMaterial) ?? false,
        license: license ?? (rest.classification === 'fan' ? 'fan-work' : 'all-rights-reserved'),
      } as Record<string, unknown>);
    return client.mutate('content.create', {
      ...rest,
      mediaType: mediaType === 'model' ? '3d' : mediaType,
      ipDeclaration: declaration,
    });
  },
};

const mintContentNFT: ToolDefinition = {
  name: 'loar_mint_content_nft',
  description: 'Mint gallery content as an NFT (pins to IPFS and creates listing)',
  inputSchema: {
    type: 'object',
    properties: {
      contentId: { type: 'string', description: 'Content item ID from gallery' },
      mintPrice: { type: 'string', description: 'Mint price in wei (default 0)' },
      maxSupply: { type: 'number', description: 'Max editions (0 = unlimited)' },
      royaltyBps: { type: 'number', description: 'Royalty basis points (default 500 = 5%)' },
    },
    required: ['contentId'],
  },
  handler: async (client, args) => {
    return client.mutate('nft.mintContent', args);
  },
};

const createListing: ToolDefinition = {
  name: 'loar_create_listing',
  description: 'Create a marketplace listing for an NFT, merch, subscription, or license',
  inputSchema: {
    type: 'object',
    properties: {
      productType: {
        type: 'string',
        description: 'Product type',
        enum: [
          'EPISODE_NFT',
          'CHARACTER_NFT',
          'ARTIFACT',
          'SUBSCRIPTION_TIER',
          'CANON_LICENSE',
          'MERCH',
          'SPONSORED_SLOT',
          'IP_LICENSE',
        ],
      },
      title: { type: 'string', description: 'Listing title' },
      description: { type: 'string', description: 'Listing description' },
      price: { type: 'string', description: 'Price (in wei for ETH/LOAR)' },
      currency: {
        type: 'string',
        description: 'Currency',
        enum: ['ETH', 'LOAR', 'CREDITS', 'USD'],
      },
      universeId: { type: 'string', description: 'Universe ID (optional)' },
      publishImmediately: { type: 'boolean', description: 'Publish immediately (default false)' },
    },
    required: ['productType', 'title', 'price'],
  },
  handler: async (client, args) => {
    return client.mutate('listings.create', args);
  },
};

// ── Credit Tools ───────────────────────────────────────────────────────

const getCredits: ToolDefinition = {
  name: 'loar_get_credits',
  description: 'Get the current credit balance and usage stats',
  inputSchema: {
    type: 'object',
    properties: {},
  },
  handler: async (client) => {
    return client.query('credits.getBalance', {});
  },
};

// ── Job Control Tools (status polling + cancellation) ──────────────────

const getJobStatus: ToolDefinition = {
  name: 'loar_get_job_status',
  description:
    'Check normalized status of any async generation job (video, image, voice, 3D, or studio pack). Returns { jobId, kind, status, progress, resultUrl, errorCode }. Use once when the user asks "is it done?" — do NOT poll in a loop.',
  inputSchema: {
    type: 'object',
    properties: {
      jobId: {
        type: 'string',
        description: 'Job ID returned by any generation tool (generationId, jobId, etc.).',
      },
      kind: {
        type: 'string',
        description: 'Optional hint to skip cross-collection probes',
        enum: ['video', 'image', 'voice', '3d', 'studio'],
      },
    },
    required: ['jobId'],
  },
  handler: async (client, args) => {
    return client.query('jobs.status', args);
  },
};

const cancelGeneration: ToolDefinition = {
  name: 'loar_cancel_generation',
  description:
    'Cancel an in-flight generation job (any kind: video, image, voice, 3D, studio pack). Cancelled jobs are not refunded. Terminal jobs return an idempotent no-op. Use when the user says "cancel that".',
  inputSchema: {
    type: 'object',
    properties: {
      jobId: { type: 'string', description: 'Job ID to cancel' },
      kind: {
        type: 'string',
        description: 'Optional hint to skip cross-collection probes',
        enum: ['video', 'image', 'voice', '3d', 'studio'],
      },
      reason: { type: 'string', description: 'Optional user-provided reason' },
    },
    required: ['jobId'],
  },
  handler: async (client, args) => {
    return client.mutate('jobs.cancel', args);
  },
};

// ── Z.AI (GLM / CogView / CogVideoX) Tools ────────────────────────────

const zaiWorldbuild: ToolDefinition = {
  name: 'loar_zai_worldbuild',
  description:
    'Generate a full LOAR universe bundle (universe + 6–12 entities) from a single prompt using Z.AI GLM-4.6. Auto-creates entities in Firestore unless persist=false.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'High-level concept for the universe' },
      universeAddress: {
        type: 'string',
        description: 'Universe contract address to attach entities to (optional)',
      },
      persist: {
        type: 'boolean',
        description: 'Set false to preview without writing entities. Default true.',
      },
    },
    required: ['prompt'],
  },
  handler: async (client, args) => {
    const persist = toBoolean(args.persist) ?? true;
    return client.mutate('zai.worldbuild', { ...args, persist });
  },
};

const zaiSeedFromUrl: ToolDefinition = {
  name: 'loar_zai_seed_from_url',
  description:
    'Fetch a real-world URL via Z.AI Web Reader and turn it into a LOAR universe with entities.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Public URL (Wikipedia, news article, etc.)' },
      universeAddress: { type: 'string', description: 'Universe to attach entities to (optional)' },
    },
    required: ['url'],
  },
  handler: async (client, args) => client.mutate('zai.seedFromUrl', args),
};

const zaiGenerateVideo: ToolDefinition = {
  name: 'loar_zai_generate_video',
  description:
    "Generate a video with Google Veo 3.1 (text-to-video, or image-to-video with imageUrl). Uses the user's Google key if set, else platform credits. Output is rehosted on LOAR storage.",
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Motion prompt' },
      imageUrl: { type: 'string', description: 'Reference frame for image-to-video (optional)' },
      duration: { type: 'number', description: 'Duration in seconds (2–15)' },
      aspectRatio: {
        type: 'string',
        description: 'Aspect ratio',
        enum: ['1:1', '16:9', '9:16', '4:3', '3:4', '21:9'],
      },
      withAudio: { type: 'boolean', description: 'Include an inline audio track' },
    },
    required: ['prompt'],
  },
  handler: async (client, args) =>
    client.mutate('zai.generateVideo', {
      ...args,
      withAudio: toBoolean(args.withAudio) ? true : undefined,
    }),
};

const zaiCanonCheck: ToolDefinition = {
  name: 'loar_zai_canon_check',
  description:
    'Run a vision consistency check on one or more frames against a universe lore summary. Returns 0–100 score + flagged contradictions.',
  inputSchema: {
    type: 'object',
    properties: {
      imageUrls: stringArray('Image URLs to evaluate'),
      universeName: { type: 'string', description: 'Universe display name' },
      loreSummary: { type: 'string', description: 'Lore summary to score against' },
    },
    required: ['imageUrls', 'universeName', 'loreSummary'],
  },
  handler: async (client, args) => {
    const urls = toStringArray(args.imageUrls) ?? [];
    return client.mutate('zai.canonCheck', { ...args, imageUrls: urls });
  },
};

const zaiGovernanceAgent: ToolDefinition = {
  name: 'loar_zai_governance_agent',
  description:
    'Summarize a DAO proposal against a universe charter and recommend a vote with rationale. Powered by GLM-4.6 with deep-thinking enabled.',
  inputSchema: {
    type: 'object',
    properties: {
      proposalTitle: { type: 'string', description: 'Proposal title' },
      proposalBody: { type: 'string', description: 'Full proposal text' },
      charter: { type: 'string', description: 'Universe charter / mission (optional)' },
    },
    required: ['proposalTitle', 'proposalBody'],
  },
  handler: async (client, args) => client.mutate('zai.governanceAgent', args),
};

// ── Uniswap (DeFi swaps for agents) ────────────────────────────────────
// Lets an AI agent price and execute on-chain swaps through the Uniswap
// Trading API, settled via the user's Circle DCW wallet. Native ETH is the
// zero address 0x0000000000000000000000000000000000000000.

const uniswapQuote: ToolDefinition = {
  name: 'loar_uniswap_quote',
  description:
    'Get a Uniswap price quote + route for swapping one token to another (read-only, no transaction). Use the zero address for native ETH. Returns the expected output amount, gas estimate, and whether an ERC20 approval is required.',
  inputSchema: {
    type: 'object',
    properties: {
      tokenIn: {
        type: 'string',
        description: 'Input token address (0x0000…0000 for native ETH)',
      },
      tokenOut: { type: 'string', description: 'Output token address' },
      amount: {
        type: 'string',
        description: 'Amount of tokenIn in wei (base-10 string), for EXACT_INPUT',
      },
      chainId: {
        type: 'number',
        description: 'Chain id: 11155111 (Sepolia, default) or 1 (Ethereum mainnet)',
      },
    },
    required: ['tokenIn', 'tokenOut', 'amount'],
  },
  handler: async (client, args) => client.query('uniswap.quote', args),
};

const uniswapSwap: ToolDefinition = {
  name: 'loar_uniswap_swap',
  description:
    'Execute a token swap on-chain via Uniswap, signed by the agent owner’s Circle wallet. Use the zero address for native ETH. Returns the on-chain transaction hash. For ERC20 inputs, approval + Permit2 are handled automatically.',
  inputSchema: {
    type: 'object',
    properties: {
      tokenIn: {
        type: 'string',
        description: 'Input token address (0x0000…0000 for native ETH)',
      },
      tokenOut: { type: 'string', description: 'Output token address' },
      amount: { type: 'string', description: 'Amount of tokenIn in wei (base-10 string)' },
      chainId: {
        type: 'number',
        description: 'Chain id: 11155111 (Sepolia, default) or 1 (Ethereum mainnet)',
      },
      slippageTolerance: {
        type: 'string',
        description: 'Optional slippage percent, e.g. "0.5". Omit for auto.',
      },
    },
    required: ['tokenIn', 'tokenOut', 'amount'],
  },
  handler: async (client, args) => client.mutate('uniswap.swap', args),
};

const uniswapSwapToLoar: ToolDefinition = {
  name: 'loar_uniswap_swap_to_loar',
  description:
    'Swap any token (default native ETH) into $LOAR — the LOAR credit/discount currency — via Uniswap, signed by the agent owner’s Circle wallet. The on-ramp for buying platform credits with crypto. Returns the on-chain transaction hash.',
  inputSchema: {
    type: 'object',
    properties: {
      tokenIn: {
        type: 'string',
        description: 'Input token (default 0x0000…0000 = native ETH)',
      },
      amount: { type: 'string', description: 'Amount of tokenIn in wei (base-10 string)' },
      chainId: {
        type: 'number',
        description: 'Chain id where $LOAR is deployed: 11155111 (Sepolia, default)',
      },
      slippageTolerance: {
        type: 'string',
        description: 'Optional slippage percent, e.g. "0.5". Omit for auto.',
      },
    },
    required: ['amount'],
  },
  handler: async (client, args) => client.mutate('uniswap.swapToLoar', args),
};

// ── ENS (agent identity) ───────────────────────────────────────────────

const ensResolve: ToolDefinition = {
  name: 'loar_ens_resolve',
  description:
    'Resolve an ENS name to an address, or reverse-resolve an address to its primary ENS name. Provide exactly one of {name, address}.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'ENS name to resolve to an address' },
      address: { type: 'string', description: '0x address to reverse-resolve to a name' },
    },
  },
  handler: async (client, args) => {
    if (args.address) return client.query('ens.reverse', { address: args.address });
    return client.query('ens.resolve', { name: args.name });
  },
};

const ensAgentCard: ToolDefinition = {
  name: 'loar_ens_agent_card',
  description:
    'Read an ENS name as an AI-agent identity (ENSIP-25/26): its MCP / A2A endpoints, description, and address. Use to discover how to reach an agent by its ENS name.',
  inputSchema: {
    type: 'object',
    properties: { name: { type: 'string', description: 'Agent ENS name' } },
    required: ['name'],
  },
  handler: async (client, args) => client.query('ens.agentCard', args),
};

const ensClaimAgentSubname: ToolDefinition = {
  name: 'loar_ens_claim_agent_subname',
  description:
    'Claim a gasless ENS subname for one of your AI agents (e.g. showrunner.agents.loar.eth). The name resolves to your wallet and advertises ENSIP-26 agent endpoints, making the agent discoverable via ENS.',
  inputSchema: {
    type: 'object',
    properties: {
      label: { type: 'string', description: 'Leftmost label, a–z 0–9 hyphen (e.g. "showrunner")' },
      aiAgentId: { type: 'string', description: 'The LOAR AI agent id to attach the name to' },
      description: { type: 'string', description: 'Short agent description (optional)' },
      mcpEndpoint: { type: 'string', description: 'MCP endpoint URL (optional)' },
    },
    required: ['label', 'aiAgentId'],
  },
  handler: async (client, args) => client.mutate('ens.claimAgentSubname', args),
};

// ── Arc (USDC agent-to-agent payments) ─────────────────────────────────

const arcPay: ToolDefinition = {
  name: 'loar_arc_pay',
  description:
    'Pay another agent (or address) in USDC on Arc (Circle’s USDC-native L1). Use for agent-to-agent settlement — paying for a service, render, or data. Returns the on-chain tx hash + explorer URL.',
  inputSchema: {
    type: 'object',
    properties: {
      to: { type: 'string', description: 'Recipient 0x address' },
      amountUsdc: { type: 'string', description: 'USDC amount, up to 6 decimals (e.g. "0.05")' },
      memo: { type: 'string', description: 'Optional memo' },
      toAgentId: { type: 'string', description: 'Optional recipient agent id' },
    },
    required: ['to', 'amountUsdc'],
  },
  handler: async (client, args) => client.mutate('arc.pay', args),
};

const arcBalance: ToolDefinition = {
  name: 'loar_arc_balance',
  description: 'Get the USDC balance of an address on Arc.',
  inputSchema: {
    type: 'object',
    properties: { address: { type: 'string', description: '0x address' } },
    required: ['address'],
  },
  handler: async (client, args) => client.query('arc.balance', args),
};

// ── Agent reputation (ERC-8004 via BigQuery) ───────────────────────────

const agentRank: ToolDefinition = {
  name: 'loar_agent_rank',
  description:
    'Rank on-chain AI agents by ERC-8004 reputation (feedback volume), computed from Ethereum mainnet via BigQuery. Use to discover trustworthy, payable agents.',
  inputSchema: {
    type: 'object',
    properties: { limit: { type: 'number', description: 'Max agents to return (1–100)' } },
  },
  handler: async (client, args) => client.query('agentRegistry.rank', args),
};

const agentReputation: ToolDefinition = {
  name: 'loar_agent_reputation',
  description: 'Get the ERC-8004 reputation summary for a single agent id (on-chain identifier).',
  inputSchema: {
    type: 'object',
    properties: { agentId: { type: 'string', description: 'ERC-8004 agent id (0x-hex)' } },
    required: ['agentId'],
  },
  handler: async (client, args) => client.query('agentRegistry.reputation', args),
};

// ── Universe API (game devs + artists, docs/universe-api.md) ──────────

const universeAccess: ToolDefinition = {
  name: 'loar_universe_access',
  description:
    'What the caller can do in a universe (owner, team, grant, license, public, or none) and how to get more access.',
  inputSchema: {
    type: 'object',
    properties: { universeId: { type: 'string', description: 'Universe ID or address' } },
    required: ['universeId'],
  },
  handler: async (client, args) => client.query('universeApi.access', args),
};

const universeManifest: ToolDefinition = {
  name: 'loar_universe_manifest',
  description:
    "Pull a universe's canon as one JSON manifest: entities, relations, house style, and (if allowed) 3D models, rigs, animation clips, reference sheets, and audio. Cache by `version`.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      kinds: stringArray('Optional entity kinds to include', ENTITY_KINDS),
      includeAssets: {
        type: 'boolean',
        description: 'Set false to skip asset URLs and get a smaller response',
      },
    },
    required: ['universeId'],
  },
  handler: async (client, args) => client.query('universeApi.manifest', args),
};

const universeRequestAccess: ToolDefinition = {
  name: 'loar_universe_request_access',
  description:
    "Ask a universe's owner for access to its assets and, optionally, permission to submit work.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      wantSubmit: { type: 'boolean', description: 'Also ask to submit work (default true)' },
      message: {
        type: 'string',
        description: 'Note to the owner: who you are, what you are building',
      },
    },
    required: ['universeId'],
  },
  handler: async (client, args) => client.mutate('universeApi.requestAccess', args),
};

const universeAcceptTerms: ToolDefinition = {
  name: 'loar_universe_accept_terms',
  description:
    "Accept a universe's usage terms (commercial use, royalty, credit, what is covered). Read them first from loar_universe_access or the manifest's license block; assets are withheld until the current termsId is accepted. Only accept terms the user has agreed to.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      termsId: { type: 'string', description: 'The termsId shown in the license block' },
    },
    required: ['universeId', 'termsId'],
  },
  handler: async (client, args) => client.mutate('universeApi.acceptTerms', args),
};

const universeListOffers: ToolDefinition = {
  name: 'loar_universe_list_offers',
  description:
    "License offers for using a universe's IP in a game: price in wei, duration, payout address, and usage terms.",
  inputSchema: {
    type: 'object',
    properties: { universeId: { type: 'string', description: 'Universe ID or address' } },
    required: ['universeId'],
  },
  handler: async (client, args) => client.query('universeApi.listOffers', args),
};

const universeBuyLicense: ToolDefinition = {
  name: 'loar_universe_buy_license',
  description:
    "Record the purchase of a universe license offer. For a priced offer the user must first send priceWei to the offer's payoutAddress from their own wallet; pass that txHash. The server verifies it. Free offers need no txHash. Only do this when the user has agreed to buy.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      offerId: { type: 'string', description: 'Offer to buy' },
      txHash: { type: 'string', description: 'Payment transaction hash (priced offers)' },
    },
    required: ['universeId', 'offerId'],
  },
  handler: async (client, args) => client.mutate('universeApi.buyLicense', args),
};

const universeReportRoyalty: ToolDefinition = {
  name: 'loar_universe_report_royalty',
  description:
    "Report a royalty period for a universe license and the on-chain royalty payment the user already sent to the universe's payout address.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      periodStart: { type: 'string', description: 'ISO date-time' },
      periodEnd: { type: 'string', description: 'ISO date-time' },
      grossRevenue: {
        type: 'string',
        description: 'What the work earned in the period, e.g. 1250.00',
      },
      currency: { type: 'string', description: 'Currency of grossRevenue, e.g. USD' },
      amountWei: { type: 'string', description: 'Royalty paid, in wei' },
      txHash: { type: 'string', description: 'Royalty payment transaction hash' },
      notes: { type: 'string', description: 'Optional notes' },
    },
    required: [
      'universeId',
      'periodStart',
      'periodEnd',
      'grossRevenue',
      'currency',
      'amountWei',
      'txHash',
    ],
  },
  handler: async (client, args) => client.mutate('universeApi.reportRoyalty', args),
};

const universeSubmit: ToolDefinition = {
  name: 'loar_universe_submit',
  description:
    "Submit an image, 3D model, audio, or a proposed new entity to a universe. It waits in the owner's review queue; nothing changes canon until approved.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      kind: {
        type: 'string',
        description: 'What is being submitted',
        enum: ['image', 'model', 'audio', 'entity'],
      },
      title: { type: 'string', description: 'Short title' },
      rights: {
        type: 'string',
        description: 'original (you made it) or licensed (you hold the rights)',
        enum: ['original', 'licensed'],
      },
      url: { type: 'string', description: 'Public https URL of the file (not for kind=entity)' },
      entityId: { type: 'string', description: 'Existing entity this is for' },
      proposedEntity: {
        type: 'object',
        description: 'New entity to propose instead of entityId',
        properties: {
          name: { type: 'string', description: 'Entity name' },
          kind: { type: 'string', description: 'Entity kind, e.g. person, place, thing' },
          description: { type: 'string', description: 'What it is' },
        },
        required: ['name', 'kind', 'description'],
      },
      referenceSlot: {
        type: 'string',
        description: 'Image slot',
        enum: ['character', 'outfit', 'prop', 'environment', 'style'],
      },
      audioRole: {
        type: 'string',
        description: 'Audio role',
        enum: ['voice', 'sfx', 'music', 'ambience'],
      },
      notes: { type: 'string', description: 'Notes for the reviewer' },
      credit: { type: 'string', description: 'How to credit you (defaults to your wallet)' },
    },
    required: ['universeId', 'kind', 'title', 'rights'],
  },
  handler: async (client, args) => client.mutate('universeApi.submit', args),
};

const universeListSubmissions: ToolDefinition = {
  name: 'loar_universe_list_submissions',
  description:
    'List submissions to a universe: all of them if you own it, otherwise your own. Filter by status.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      status: {
        type: 'string',
        description: 'Filter',
        enum: ['pending', 'approved', 'rejected', 'withdrawn'],
      },
    },
    required: ['universeId'],
  },
  handler: async (client, args) => client.query('universeApi.listSubmissions', args),
};

const universeCreateWebhook: ToolDefinition = {
  name: 'loar_universe_create_webhook',
  description:
    'Register an https endpoint that LOAR POSTs to when something happens in a universe, instead of polling. The owner can take owner events (submission.created, access.requested, license.purchased, royalty.reported, terms.accepted, submission.withdrawn); anyone can take events about themselves (submission.reviewed, grant.updated). The response includes `secret` once: the receiver checks X-Loar-Signature = sha256=HMAC(secret, `${X-Loar-Timestamp}.${body}`).',
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      url: { type: 'string', description: 'https endpoint that receives the events' },
      events: {
        type: 'array',
        description: 'Events to receive. Default: every event you may have.',
        items: {
          type: 'string',
          enum: [
            'submission.created',
            'submission.withdrawn',
            'access.requested',
            'terms.accepted',
            'license.purchased',
            'royalty.reported',
            'submission.reviewed',
            'grant.updated',
          ],
        },
      },
    },
    required: ['universeId', 'url'],
  },
  handler: async (client, args) => client.mutate('universeApi.createWebhook', args),
};

const universeListWebhooks: ToolDefinition = {
  name: 'loar_universe_list_webhooks',
  description:
    'List your webhooks on a universe, with their events, whether they are on, and how the last delivery went.',
  inputSchema: {
    type: 'object',
    properties: { universeId: { type: 'string', description: 'Universe ID or address' } },
    required: ['universeId'],
  },
  handler: async (client, args) => client.query('universeApi.listWebhooks', args),
};

const universeDeleteWebhook: ToolDefinition = {
  name: 'loar_universe_delete_webhook',
  description: 'Delete one of your webhooks on a universe. Deliveries to it stop.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId: { type: 'string', description: 'Universe ID or address' },
      webhookId: { type: 'string', description: 'Webhook ID (whk_…)' },
    },
    required: ['universeId', 'webhookId'],
  },
  handler: async (client, args) => client.mutate('universeApi.deleteWebhook', args),
};

// ── Annotations ────────────────────────────────────────────────────────
//
// Hints that let MCP clients decide what to auto-approve and what to confirm
// with the user. Read-only tools are safe to call freely; destructive ones
// move money, sign on-chain, or mint credentials and should be confirmed.
// Everything else writes (and usually spends credits) but is not destructive.

const READ_ONLY = new Set([
  'loar_list_models',
  'loar_list_presets',
  'loar_estimate_cost',
  'loar_list_entities',
  'loar_get_entity',
  'loar_list_universes',
  'loar_get_universe',
  'loar_get_canon',
  'loar_list_ai_agents',
  'loar_get_pipeline_run',
  'loar_get_profile',
  'loar_discover_profiles',
  'loar_discover_talent_agents',
  'loar_get_credits',
  'loar_get_job_status',
  'loar_animation_catalog',
  'loar_zai_canon_check',
  'loar_zai_governance_agent',
  'loar_uniswap_quote',
  'loar_ens_resolve',
  'loar_ens_agent_card',
  'loar_arc_balance',
  'loar_agent_rank',
  'loar_agent_reputation',
  'loar_universe_access',
  'loar_universe_manifest',
  'loar_universe_list_submissions',
  'loar_universe_list_offers',
  'loar_universe_list_webhooks',
  'loar_npc_list',
  'loar_npc_setup',
  'loar_npc_voices',
]);

const DESTRUCTIVE = new Set([
  // Stops a running job; work done so far is lost.
  'loar_cancel_generation',
  'loar_uniswap_swap',
  'loar_uniswap_swap_to_loar',
  'loar_arc_pay',
  'loar_mint_content_nft',
  'loar_create_api_key',
  'loar_ens_claim_agent_subname',
  // Pays nothing itself, but records a purchase against an on-chain payment.
  'loar_universe_buy_license',
  'loar_universe_delete_webhook',
]);

/** Tools that reach outside LOAR: chains, ENS, external URLs. */
const OPEN_WORLD = new Set([
  'loar_uniswap_quote',
  'loar_uniswap_swap',
  'loar_uniswap_swap_to_loar',
  'loar_arc_pay',
  'loar_arc_balance',
  'loar_universe_buy_license',
  'loar_universe_accept_terms',
  'loar_universe_report_royalty',
  'loar_ens_resolve',
  'loar_ens_agent_card',
  'loar_ens_claim_agent_subname',
  'loar_agent_rank',
  'loar_agent_reputation',
  'loar_mint_content_nft',
  'loar_zai_seed_from_url',
]);

const IDEMPOTENT = new Set([
  'loar_npc_set_voice',
  'loar_npc_configure',
  'loar_cancel_generation',
  'loar_universe_accept_terms',
  'loar_universe_delete_webhook',
]);

/** Human title from a tool name: "loar_generate_3d" → "Generate 3D". */
function titleFromName(name: string): string {
  const words = name.replace(/^loar_/, '').split('_');
  const text = words
    .join(' ')
    .replace(/\bai\b/g, 'AI')
    .replace(/\bapi\b/g, 'API')
    .replace(/\bnft\b/g, 'NFT')
    .replace(/\bens\b/g, 'ENS')
    .replace(/\bnpc\b/g, 'NPC')
    .replace(/\bzai\b/g, 'Z.AI')
    .replace(/\b3d\b/g, '3D');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Fill in a tool's MCP annotations from the sets above. Destructive and
 * idempotent hints only apply to tools that write. Annotations set on the
 * tool itself win.
 */
function annotate(tool: ToolDefinition): ToolDefinition {
  const readOnly = READ_ONLY.has(tool.name);
  return {
    ...tool,
    annotations: {
      title: titleFromName(tool.name),
      readOnlyHint: readOnly,
      ...(readOnly ? {} : { destructiveHint: DESTRUCTIVE.has(tool.name) }),
      ...(readOnly ? {} : { idempotentHint: IDEMPOTENT.has(tool.name) }),
      openWorldHint: OPEN_WORLD.has(tool.name),
      ...tool.annotations,
    },
  };
}

// ── Export All Tools ───────────────────────────────────────────────────

/** Every tool, in the order clients list them. */
const TOOLS: ToolDefinition[] = [
  // Z.AI integrations
  zaiWorldbuild,
  zaiSeedFromUrl,
  zaiGenerateVideo,
  zaiCanonCheck,
  zaiGovernanceAgent,
  // Entities
  createEntity,
  listEntities,
  getEntity,
  // Generation
  generateVideo,
  generateImage,
  createAssetPack,
  // Universes
  listUniverses,
  getUniverse,
  // Marketplace
  submitToCanon,
  getCanon,
  // AI Agents
  listAIAgents,
  createAIAgent,
  runPipeline,
  updatePipeline,
  getPipelineRun,
  createApiKey,
  // Profiles
  getProfile,
  discoverProfiles,
  // Talent Agents
  discoverTalentAgents,
  // Pipeline Step Tools (for AI agent pipeline execution)
  generateVoice,
  generate3D,
  generateSoundEffect,
  createContent,
  mintContentNFT,
  createListing,
  // Characters in 3D (Tripo)
  entityTo3D,
  characterPuppet,
  rigCharacter,
  animateCharacter,
  animationCatalog,
  // Credits
  getCredits,
  // Job control (polling + cancellation)
  getJobStatus,
  cancelGeneration,
  // Uniswap (DeFi swaps + swap-to-buy-credits on-ramp for agents)
  uniswapQuote,
  uniswapSwap,
  uniswapSwapToLoar,
  // ENS (agent identity)
  ensResolve,
  ensAgentCard,
  ensClaimAgentSubname,
  // Arc (USDC agent-to-agent payments)
  arcPay,
  arcBalance,
  // Agent reputation (ERC-8004 via BigQuery)
  agentRank,
  agentReputation,
  // Universe API (game devs + artists)
  universeAccess,
  universeManifest,
  universeRequestAccess,
  universeSubmit,
  universeListSubmissions,
  universeAcceptTerms,
  universeListOffers,
  universeBuyLicense,
  universeReportRoyalty,
  universeCreateWebhook,
  universeListWebhooks,
  universeDeleteWebhook,
  // Characters as NPCs in games
  ...NPC_TOOLS,
  // Creation (genre presets, editing, episodes, music)
  ...CREATION_TOOLS,
];

/** Every tool with annotations filled in. Filter per session with toolsForSession. */
export const ALL_TOOLS: ToolDefinition[] = TOOLS.map(annotate);
