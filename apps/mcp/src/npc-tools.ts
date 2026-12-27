/**
 * Tools for putting a universe's characters into a game as talking NPCs.
 * See "NPC dialogue and quests" in docs/universe-api.md.
 */
import type { ToolDefinition } from './tools.js';

const KIT = 'https://loar.fun/npc-kit';

const universeId = { type: 'string', description: 'Universe ID or address' };
const characterId = { type: 'string', description: 'Entity ID of a `person`' };
const storyPoint = {
  type: 'string',
  description:
    'Where the character is in the story: an id from loar_npc_setup. They know nothing later. Default: the latest episode.',
};
const situation = {
  type: 'string',
  description: 'What has happened in the game that this character knows about',
};

interface Status {
  character: { id: string; name: string };
  ready: boolean;
  blockers: Array<{ reason: string; message: string }>;
  voice: { modelId: string; voiceId: string } | null;
  storyPoints: Array<{ id: string; title: string }>;
}

/** What to do about each reason the server gives. */
const FIXES: Record<string, string> = {
  NPC_UNAVAILABLE: 'A LOAR admin has to turn on the AI showrunner. Nothing you can do from here.',
  NO_ASSET_ACCESS:
    'Call loar_universe_request_access, or show the user loar_universe_list_offers to buy a license.',
  TERMS_NOT_ACCEPTED:
    'Show the user the terms from loar_universe_access. If they agree, call loar_universe_accept_terms.',
};

const setup: ToolDefinition = {
  name: 'loar_npc_setup',
  description:
    'Start here to put a LOAR character in a game as a talking NPC. Says whether the user may use the character and what is still missing, and returns its 3D model, voice, story points, and the files and steps to connect it for web (three.js and others), Unity, or another engine.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterId,
      engine: {
        type: 'string',
        description: 'The game engine (default web)',
        enum: ['web', 'unity', 'other'],
      },
    },
    required: ['universeId', 'characterId'],
  },
  handler: async (client, args) => {
    const [status, entity] = (await Promise.all([
      client.query('universeApi.npcStatus', {
        universeId: args.universeId,
        characterId: args.characterId,
      }),
      client.query('universeApi.entity', {
        universeId: args.universeId,
        entityId: args.characterId,
      }),
    ])) as [Status, { assets?: { model?: unknown } | null }];

    const engine = args.engine ?? 'web';
    const connect: Record<string, string> = {
      web: `Copy ${KIT}/loar-npc.js into the game. const npc = new LoarNpc({ relay: RELAY_URL, characterId: '${status.character.id}' }); await npc.say(playerText) returns { reply, mood } and plays the voice. For three.js: const mouth = mouthOf(model), then each frame after mixer.update() call mouth(npc.level()). Pass \`output\` (an AudioNode) to place the sound in the world. ${KIT}/example.html is a complete page.`,
      unity: `Copy ${KIT}/LoarNpc.cs into Assets. Add it to the character with an AudioSource (spatial blend 1 for 3D sound), set relayUrl and characterId (${status.character.id}), and pick a mouth blend shape or jaw bone. Call Say(playerText) from the dialogue UI and connect OnLine to subtitles and OnMood to the Animator. Import the GLB with glTFast.`,
      other: `POST RELAY_URL/talk with {"characterId":"${status.character.id}","message":"…","history":[{"who":"visitor","text":"…"},{"who":"character","text":"…"}]}. The answer is {"reply","mood","audio":{"contentType","base64"}|null}. Play the MP3 from the character's position and open the mouth with its loudness.`,
    };
    return {
      ...status,
      blockers: status.blockers.map((b) => ({ ...b, fix: FIXES[b.reason] })),
      model: entity.assets?.model ?? null,
      voiceNote: status.voice
        ? 'Voice picked. Audio is billed to the account behind LOAR_API_KEY: its own voice provider key, or credits.'
        : 'No voice picked. Set LOAR_VOICE on the relay to a modelId:voiceId from loar_npc_voices, or, if the user runs this universe, call loar_npc_set_voice.',
      steps: [
        'Never put a LOAR API key in the game: players can extract it. The relay holds it.',
        "The user creates an API key on LOAR with the scopes universes.read and generation.audio, and stores it in their server's secrets. Do not ask them to paste it into this chat.",
        `Put ${KIT}/loar-npc-relay.mjs on their server (Node 18+, no dependencies). It reads LOAR_API_KEY, LOAR_UNIVERSE=${args.universeId}, LOAR_CHARACTERS=${status.character.id}, and optionally LOAR_STORY_POINT, LOAR_VOICE and ALLOW_ORIGIN (the page origin of a web game). For a real game, import createRelay and pass \`context\` to check the player's login and set the story point from their progress.`,
        connect[engine as string] ?? connect.other,
        'Try a few lines with loar_npc_talk before shipping, especially about later events.',
      ],
    };
  },
};

const talk: ToolDefinition = {
  name: 'loar_npc_talk',
  description:
    'Say something to a character and get their reply and mood, to try them out before connecting them to a game. Text only; the game gets the audio through its relay. No credits, but it counts toward the hourly NPC limit.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterId,
      message: { type: 'string', description: 'What the player says' },
      storyPoint,
      situation,
      history: {
        type: 'array',
        description: 'Earlier lines, oldest first (max 30). Nothing is stored between calls.',
        items: {
          type: 'object',
          properties: {
            who: { type: 'string', enum: ['visitor', 'character'] },
            text: { type: 'string' },
          },
          required: ['who', 'text'],
        },
      },
    },
    required: ['universeId', 'characterId', 'message'],
  },
  handler: async (client, args) => client.mutate('universeApi.npcDialogue', args),
};

const quests: ToolDefinition = {
  name: 'loar_npc_quests',
  description:
    'Quests a character would give: spoken lines, objectives aimed at real entities, and the canon each one grows out of. Can take minutes. Generate them ahead of play and have the user review them.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterId,
      count: { type: 'number', description: 'How many, 1 to 5 (default 3)' },
      storyPoint,
      situation,
    },
    required: ['universeId', 'characterId'],
  },
  handler: async (client, args) => client.mutate('universeApi.npcQuests', args),
};

const voices: ToolDefinition = {
  name: 'loar_npc_voices',
  description:
    'Stock voices a character can speak with, from the providers the user can use now (their own key or credits). Returns modelId and voiceId pairs.',
  inputSchema: { type: 'object', properties: {} },
  handler: async (client) => {
    const models = (await client.query('tts.listModels')) as Array<{
      id: string;
      displayName: string;
      usableByMe: boolean;
      unusableReason: string | null;
      voices: Array<{ id: string; name: string; gender?: string; style?: string }>;
    }>;
    const withVoices = models.filter((m) => m.voices.length > 0);
    return {
      usable: withVoices
        .filter((m) => m.usableByMe)
        .map((m) => ({
          modelId: m.id,
          name: m.displayName,
          voices: m.voices.map((v) => ({
            voiceId: v.id,
            name: v.name,
            gender: v.gender,
            style: v.style,
          })),
        })),
      needsKey: withVoices
        .filter((m) => !m.usableByMe)
        .map((m) => ({ modelId: m.id, name: m.displayName, reason: m.unusableReason })),
    };
  },
};

const setVoice: ToolDefinition = {
  name: 'loar_npc_set_voice',
  description:
    "Give a character its voice for everyone: LOAR's chat page and every game. Only the universe's own team can. A game dev using someone else's universe sets LOAR_VOICE on their relay instead.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterId,
      modelId: { type: 'string', description: 'From loar_npc_voices' },
      voiceId: { type: 'string', description: 'From loar_npc_voices' },
    },
    required: ['universeId', 'characterId', 'modelId', 'voiceId'],
  },
  handler: async (client, { modelId, voiceId, ...character }) =>
    client.mutate('showrunner.setVoice', { ...character, voice: { modelId, voiceId } }),
};

export const NPC_TOOLS: ToolDefinition[] = [setup, talk, quests, voices, setVoice];
