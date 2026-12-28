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

const language = {
  type: 'string',
  description: 'Language to speak, e.g. "French" or "pt-BR". Default: the language of the canon.',
};

interface Status {
  character: { id: string; name: string };
  ready: boolean;
  blockers: Array<{ reason: string; message: string }>;
  voice: { modelId: string; voiceId: string } | null;
  greeting: string | null;
  storyPoints: Array<{ id: string; title: string }>;
}

/** What to do about each reason the server gives. */
const FIXES: Record<string, string> = {
  NPC_UNAVAILABLE:
    'NPCs are off, or not open to this account yet. Only a LOAR admin can change that.',
  NPC_NOT_OFFERED:
    "The universe's team has to turn this character on. If the user runs the universe, offer to call loar_npc_configure with enabled: true. loar_npc_list shows the characters that are on.",
  NO_ASSET_ACCESS:
    'Call loar_universe_request_access, or show the user loar_universe_list_offers to buy a license.',
  TERMS_NOT_ACCEPTED:
    'Show the user the terms from loar_universe_access. If they agree, call loar_universe_accept_terms.',
};

const list: ToolDefinition = {
  name: 'loar_npc_list',
  description:
    'Characters a universe offers to games as talking NPCs, with the IDs loar_npc_setup needs. Empty when its team has not turned any on.',
  inputSchema: { type: 'object', properties: { universeId }, required: ['universeId'] },
  handler: async (client, args) => client.query('universeApi.npcs', args),
};

const setup: ToolDefinition = {
  name: 'loar_npc_setup',
  description:
    'Put a LOAR character in a game as a talking NPC. Says whether the user may use the character and what is still missing, and returns its 3D model, voice, story points, and the files and steps to connect it for web (three.js and others), Unity, Unreal, Godot, or another engine.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterId,
      engine: {
        type: 'string',
        description: 'The game engine (default web)',
        enum: ['web', 'unity', 'unreal', 'godot', 'other'],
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
      web: `Copy ${KIT}/loar-npc.js into the game. const npc = new LoarNpc({ relay: RELAY_URL, characterId: '${status.character.id}' }); await npc.greet() when the player walks up, and await npc.say(playerText) after that; both return { reply, mood } and plays the voice. For three.js: const mouth = mouthOf(model), then each frame after mixer.update() call mouth(npc.level()). Pass \`output\` (an AudioNode) to place the sound in the world. ${KIT}/example.html is a complete page.`,
      unity: `Copy ${KIT}/LoarNpc.cs into Assets. Add it to the character with an AudioSource (spatial blend 1 for 3D sound), set relayUrl and characterId (${status.character.id}), and pick a mouth blend shape or jaw bone. Call Greet() when the player walks up and Say(playerText) from the dialogue UI and connect OnLine to subtitles and OnMood to the Animator. For the microphone, call StartListening() and StopListening() from a push-to-talk key. Import the GLB with glTFast.`,
      unreal: `Unzip ${KIT}/LoarNpc-unreal.zip into the project's Plugins folder (Unreal Engine 5, C++ tools installed) and rebuild. Add the Loar Npc component to the character, set RelayUrl, CharacterId (${status.character.id}), an Attenuation for 3D sound and the MouthMorphTarget. Call Greet when the player walks up and Say from the dialogue UI, in Blueprint or C++, and bind OnLine to subtitles and OnMood to the Animation Blueprint. A character with a jaw bone and no morph target can read GetMouthOpen there. SayRecording takes a WAV of the player's voice. Import the GLB with Interchange.`,
      godot: `Copy ${KIT}/loar_npc.gd into the project (Godot 4). Add it as a node under the character with an AudioStreamPlayer3D, set relay_url, character_id (${status.character.id}) and voice_player, and a mouth blend shape. Call greet() when the player walks up and say(text) from the dialogue UI, and connect the line, mood_changed, action and failed signals.`,
      other: `POST RELAY_URL/talk with {"characterId":"${status.character.id}","message":"…","history":[{"who":"visitor","text":"…"},{"who":"character","text":"…"}]}. The answer is {"reply","mood","action","suggestions","trust","audio":{"contentType","base64"}|null}. Send "greet":true instead of a message to have them speak first. Play the MP3 from the character's position and open the mouth with its loudness.`,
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
        "To let the character act, pass `actions` to createRelay (what they can do in the game), and carry out `action` when an answer has one. Grant anything valuable in the relay's `onLine` on the server, never in the game client.",
        "For memory between sessions, return a `player` id from the relay's `context`. Use an id of your own, not a name or email.",
        "For quests, generate them with loar_npc_quests, have the user review them, give each an `id`, and pass them as `quests` to createRelay. A player takes one by agreeing to it in conversation, and the answer's `quest` says so. Report progress with `relay.reportQuest` from the game's server, never from the game client. It needs the `player` id.",
        'For lines that play all the time, generate them once with loar_npc_barks and loar_npc_scene and ship them with the game.',
        'Try a few lines with loar_npc_talk before shipping, especially about later events.',
      ],
    };
  },
};

const talk: ToolDefinition = {
  name: 'loar_npc_talk',
  description:
    'Say something to a character and get their reply and mood, or leave out the message to hear them speak first, to try them out before connecting them to a game. Text only; the game gets the audio through its relay. No credits, but it counts toward the hourly NPC limit.',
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
      language,
      playerId: {
        type: 'string',
        description:
          'A made-up player id, to try memory: the character then remembers this player between calls. Never a real name or email.',
      },
      actions: {
        type: 'array',
        description:
          'What the character can do in the game now, e.g. {"name":"give_item","description":"Hand over something they carry","args":[{"name":"item","options":["lute","key"]}]}. The answer\'s `action` is the one they chose, or null.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            description: { type: 'string' },
            args: { type: 'array', items: { type: 'object' } },
          },
          required: ['name', 'description'],
        },
      },
      suggestions: {
        type: 'number',
        description: 'Also suggest this many things the player could say next, 1 to 4',
      },
    },
    required: ['universeId', 'characterId'],
  },
  handler: async (client, args) => client.mutate('universeApi.npcDialogue', args),
};

const compare: ToolDefinition = {
  name: 'loar_npc_compare',
  description:
    "Say one line to a character twice: LOAR's hosted model, and a small model on the user's own GPU, the size a game could run on a player's computer. Shows what each wrote, whether the secrets check had to replace it, the action chosen, and how long it took. Only the universe's own team can. The user's LOAR GPU app must be running with game characters added. Takes up to a few minutes. No credits.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterId,
      message: { type: 'string', description: 'What the player says' },
      at: storyPoint,
      situation,
      history: talk.inputSchema.properties.history,
      localHistory: {
        ...talk.inputSchema.properties.history,
        description:
          "The small model's own earlier lines, when the two conversations have drifted apart. Default: history.",
      },
      actions: talk.inputSchema.properties.actions,
    },
    required: ['universeId', 'characterId', 'message'],
  },
  handler: async (client, args) => client.mutate('showrunner.compareLocal', args),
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
      language,
    },
    required: ['universeId', 'characterId'],
  },
  handler: async (client, args) => client.mutate('universeApi.npcQuests', args),
};

const barks: ToolDefinition = {
  name: 'loar_npc_barks',
  description:
    'Up to 20 short lines a character mutters or calls out as players pass by. Save them in the game: playing them again needs no AI call and no hourly limit.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterId,
      count: { type: 'number', description: 'How many, 1 to 20 (default 10)' },
      storyPoint,
      situation,
      language,
    },
    required: ['universeId', 'characterId'],
  },
  handler: async (client, args) => client.mutate('universeApi.npcBarks', args),
};

const scene: ToolDefinition = {
  name: 'loar_npc_scene',
  description:
    'A conversation between two to four characters for the player to overhear. Each speaks only from what they know themselves. Can take minutes. Generate it ahead of play and have the user review it.',
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Entity IDs of two to four people, in the order they speak',
      },
      topic: { type: 'string', description: 'What they talk about' },
      count: { type: 'number', description: 'Lines in all, 2 to 10 (default 6)' },
      storyPoint,
      situation,
      language,
    },
    required: ['universeId', 'characterIds'],
  },
  handler: async (client, args) => client.mutate('universeApi.npcScene', args),
};

const voices: ToolDefinition = {
  name: 'loar_npc_voices',
  description:
    'Stock ElevenLabs, Cartesia and Deepgram voices a character can speak with, from the providers the user can use now (their own key or credits). Returns modelId and voiceId pairs.',
  inputSchema: { type: 'object', properties: {} },
  handler: async (client) => {
    const models = (await client.query('tts.listModels')) as Array<{
      id: string;
      displayName: string;
      usableByMe: boolean;
      unusableReason: string | null;
      /** Missing on servers that don't limit NPC voices. */
      forNpcs?: boolean;
      voices: Array<{ id: string; name: string; gender?: string; style?: string }>;
    }>;
    const withVoices = models.filter((m) => m.forNpcs !== false && m.voices.length > 0);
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

const configure: ToolDefinition = {
  name: 'loar_npc_configure',
  description:
    "Set how a character behaves as an NPC, for LOAR's chat page and every game: whether games may use them, how they speak, topics they never discuss, their greeting, and whether they may search the web. Changes only the fields given and returns the result. Only the universe's own team can. Turning a character on lets everyone with asset access to the universe use them, so ask first.",
  inputSchema: {
    type: 'object',
    properties: {
      universeId,
      characterId,
      enabled: { type: 'boolean', description: 'Games may use this character' },
      style: {
        type: 'string',
        description: 'How they speak and behave, e.g. "Short, dry sentences." Max 600 characters.',
      },
      background: {
        type: 'string',
        description:
          "Their past, opinions, relationships and secrets, known to them at every point in the story. Only the character's AI and the universe's team see it. Max 4000 characters. Ask the user to write or approve it: it is their story.",
      },
      offLimits: {
        type: 'array',
        items: { type: 'string' },
        description: 'Topics they never discuss (max 20). Replaces the whole list.',
      },
      greeting: {
        type: 'string',
        description:
          'What they say when a player walks up. Max 500 characters. Empty: written by AI each time.',
      },
      search: {
        type: 'boolean',
        description:
          'They may look things up on the web when a player asks about the real world. Off by default. Suits guides, hosts and companions; a character from a fictional world is better without it.',
      },
    },
    required: ['universeId', 'characterId'],
  },
  handler: async (client, args) => client.mutate('showrunner.setNpc', args),
};

export const NPC_TOOLS: ToolDefinition[] = [
  list,
  setup,
  talk,
  compare,
  quests,
  barks,
  scene,
  voices,
  setVoice,
  configure,
];
