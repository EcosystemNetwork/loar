/**
 * Universe API for game developers and artists. See docs/universe-api.md.
 *
 * Read a universe as one versioned manifest (canon, relations, house style,
 * 3D models, rigs, animation clips, reference sheets, audio), submit work for
 * the owner to review, and, as the owner, review submissions and decide who
 * gets in.
 *
 * Scopes: reads need `universes.read`; requesting access, submitting,
 * accepting terms, managing webhooks, and withdrawing need `universes.submit`;
 * owner actions need `universes.manage`.
 * Session (cookie / JWT) callers are unscoped, as everywhere else.
 * The REST mirror lives at /v1/universes (routes/universe-api.ts).
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hasScope } from '../../lib/apiKeys';
import { protectedProcedure, requirePermission, router } from '../../lib/trpc';
import { isOperatorUpload } from '../../lib/operator-upload';
import {
  CREATOR_KINDS,
  ENTITY_KINDS,
  REFERENCE_SLOTS,
  type EntityKind,
  type ReferenceSlot,
} from '../entities/entities.types';
import {
  GRANT_PERMISSIONS,
  callerId,
  peekUniverseAccess as peekRealUniverse,
  resolveUniverseAccess as resolveRealUniverse,
  type Caller,
  type ResolvedUniverse,
} from '../../services/universe-api/access';
import {
  buildLicenseBlock,
  computeTermsId,
  getAcceptedAt,
  listAcceptances,
  recordAcceptance,
  termsFor,
  usageTermsInput,
  type TermsBasis,
} from '../../services/universe-api/terms';
import { reasonOf, UniverseApiError } from '../../services/universe-api/errors';
import {
  listGrants,
  requestGrant,
  revokeGrant,
  updateSettings,
  upsertGrant,
} from '../../services/universe-api/grants';
import { loadManifest, loadManifestEntity } from '../../services/universe-api/manifest';
import { PRODUCTION_STAGES, productionReport } from '../../services/universe-api/production';
import {
  buyLicense,
  createOffer,
  listDeals,
  listOffers,
  listRoyaltyReports,
  updateOffer,
} from '../../services/universe-api/licensing';
import {
  AUDIO_ROLES,
  SUBMISSION_KINDS,
  getSubmission,
  listSubmissions,
  reviewSubmission,
  submit,
  isReplay,
  withdrawSubmission,
} from '../../services/universe-api/submissions';
import {
  WEBHOOK_EVENTS,
  createWebhook,
  deleteWebhook,
  emitUniverseEvent,
  listWebhooks,
  testWebhook,
  updateWebhook,
} from '../../services/universe-api/webhooks';
import {
  isSandbox,
  resolveSandbox,
  sandboxBuyLicense,
  sandboxEntity,
  sandboxListLicenses,
  sandboxListRoyalties,
  sandboxGetSubmission,
  sandboxListSubmissions,
  sandboxManifest,
  sandboxOffers,
  sandboxRequestAccess,
  sandboxSubmit,
  sandboxWithdraw,
  sandboxBarks,
  sandboxDialogue,
  sandboxPlayer,
  sandboxQuestReport,
  sandboxScene,
  sandboxNpcs,
  sandboxNpcStatus,
  sandboxQuests,
  sandboxStoryPoints,
} from '../../services/universe-api/sandbox';

import { isOutOfCredits, metered } from '../../services/credits';
import { NPC_CLOSED_MESSAGE, canUseNpcs } from '../../services/npc-access';
import { isShowrunnerEnabled } from '../../services/platformConfig';
import {
  barksFrom,
  countNpcCall,
  lineWithoutCredits,
  prepareSpareLines,
  type LineSource,
  forgetPlayer,
  isStockVoice,
  loadCanon,
  canonForGames,
  npcSettingsOf,
  questsFrom,
  recallPlayer,
  questIdSchema,
  questInput,
  rememberPlayer,
  reportQuest,
  startQuest,
  sceneBetween,
  storyPoints,
  talkTo,
  useQuota,
  UNKNOWN_VOICE,
  voiceOf,
  voiceSchema,
  type CharacterLine,
} from '../../services/showrunner';

import { getTtsModelById } from '../../services/tts-models';
import type { WordTiming } from '../../services/tts-models/timings';
import { clipInput, hear } from '../../services/voice-listen';
import { ttsRouter } from '../generation/tts.routes';

const creatorKinds = CREATOR_KINDS as unknown as [EntityKind, ...EntityKind[]];
const allKinds = ENTITY_KINDS as unknown as [EntityKind, ...EntityKind[]];
const slots = REFERENCE_SLOTS as unknown as [ReferenceSlot, ...ReferenceSlot[]];
const universeId = z.string().min(1).max(200);
const webhookEvents = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length);
const webhookId = z.string().min(1).max(64);

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof UniverseApiError) {
      // `cause` keeps the error's `reason` for the REST layer.
      throw new TRPCError({ code: err.code, message: err.message, cause: err });
    }
    throw err;
  }
}

/** The `sandbox` universe resolves to a built-in demo (services/universe-api/sandbox.ts). */
function resolveUniverseAccess(id: string, user: Caller) {
  return isSandbox(id) ? resolveSandbox(user) : resolveRealUniverse(id, user);
}

function peekUniverseAccess(id: string, user: Caller) {
  return isSandbox(id) ? resolveSandbox(user) : peekRealUniverse(id, user);
}

function asCaller(user: { uid: string; address?: string | null }): Caller {
  return { uid: user.uid, address: user.address ?? null };
}

/** The caller's usage terms and whether they have accepted them. */
async function licenseFor(r: ResolvedUniverse, user: Caller) {
  const terms = termsFor({
    level: r.access.level,
    universe: r.data,
    publicAssets: r.settings.publicAssets,
    grant: r.grant,
    license: r.license,
  });
  const acceptedAt = terms
    ? await getAcceptedAt(
        r.id,
        callerId(user),
        computeTermsId(r.id, r.access.level as TermsBasis, terms)
      )
    : null;
  return buildLicenseBlock({ universeId: r.id, access: r.access, terms, acceptedAt });
}

/** Owner with the manage scope: may subscribe to owner events. */
function managesUniverse(r: ResolvedUniverse, perms: string[] | undefined | null) {
  return r.access.canManage && hasScope(perms, 'universes.manage');
}

async function requireOwner(id: string, user: Caller) {
  const resolved = await resolveUniverseAccess(id, user);
  if (!resolved.access.canManage) {
    throw new UniverseApiError('FORBIDDEN', 'Only the universe owner can do this');
  }
  return resolved;
}

/** Owners with a manage-capable key see every pending submission; others their own. */
function viewerFor(
  user: { uid: string; address?: string | null; apiKeyPermissions?: string[] },
  canManage: boolean
) {
  return {
    id: callerId(asCaller(user)),
    seesAll: canManage && hasScope(user.apiKeyPermissions, 'universes.manage'),
  };
}

export interface NpcStatus {
  character: { id: string; name: string };
  ready: boolean;
  blockers: Awaited<ReturnType<typeof npcBlockers>>;
  voice: { modelId: string; voiceId: string } | null;
  greeting: string | null;
  storyPoints: Array<{ id: string; title: string }>;
}

export interface SpokenLine extends CharacterLine {
  /** Where the reply came from: not `ai` once your credits have run out. */
  source: LineSource;
  audio: { contentType: string; base64: string; timings?: WordTiming[] | null } | null;
  audioError: string | null;
}

const characterId = z.string().min(1).max(200);
const playerId = z
  .string()
  .min(1)
  .max(128)
  .describe('Your own id for this player and save game. Not a name or an email address.');

const sceneInput = {
  universeId,
  storyPoint: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('From GET /story-points. The character knows nothing later. Default: the latest.'),
  situation: z
    .string()
    .max(1000)
    .optional()
    .describe('What has happened in your game that this character knows about'),
  language: z
    .string()
    .regex(/^[\p{L}\p{M}\d ()-]{2,40}$/u, 'A language, such as "French" or "pt-BR"')
    .optional()
    .describe(
      'Language to speak, such as `French` or `pt-BR`. Default: the language of the canon.'
    ),
};
const npcInput = { ...sceneInput, characterId };

const actionName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, 'Letters, digits and _');
const npcActions = z
  .array(
    z.object({
      name: actionName,
      description: z.string().min(1).max(300).describe('What it does, and when it is right'),
      args: z
        .array(
          z.object({
            name: actionName,
            description: z.string().max(200).optional(),
            options: z
              .array(z.string().min(1).max(100))
              .min(1)
              .max(50)
              .optional()
              .describe('The only values allowed, such as the items they carry'),
          })
        )
        .max(5)
        .optional(),
    })
  )
  .max(12);

/**
 * What stops this caller from using a universe's characters as NPCs. A talking
 * character is the owner's IP, like a model or audio, so the same rule applies:
 * asset access, with the usage terms accepted. The team also picks which
 * characters games may use at all.
 */
async function npcBlockers(r: ResolvedUniverse, user: Caller, enabled: boolean) {
  const blockers: Array<{
    reason: 'NPC_UNAVAILABLE' | 'NPC_NOT_OFFERED' | 'NO_ASSET_ACCESS' | 'TERMS_NOT_ACCEPTED';
    message: string;
  }> = [];
  if (!(await isShowrunnerEnabled())) {
    blockers.push({
      reason: 'NPC_UNAVAILABLE',
      message: 'NPC dialogue and quests are not enabled on this server',
    });
  }
  if (!enabled) {
    blockers.push({
      reason: 'NPC_NOT_OFFERED',
      message: "The universe's team has not turned this character on for games",
    });
  }
  if (!r.access.canReadAssets) {
    blockers.push({
      reason: 'NO_ASSET_ACCESS',
      message: 'Request access from the owner, or buy a license, to use these characters',
    });
  } else if ((await licenseFor(r, user)).assetsWithheld) {
    blockers.push({
      reason: 'TERMS_NOT_ACCEPTED',
      message: "Accept this universe's usage terms to use its characters",
    });
  }
  return blockers;
}

/** A person this universe shows, or NOT_FOUND. */
function npcCharacter(canon: Awaited<ReturnType<typeof loadCanon>>, characterId: string) {
  const character = canon.sources.find((c) => c.refId === characterId && c.entityKind === 'person');
  if (!character) {
    throw new UniverseApiError('NOT_FOUND', 'Character not found', 'ENTITY_NOT_FOUND');
  }
  return character;
}

/** Canon for an NPC call, once the caller may use every character in it. */
async function npcCanon(id: string, characterIds: string[], user: Caller) {
  const r = await resolveUniverseAccess(id, user);
  const canon = await canonForGames(r.id);
  characterIds.forEach((c) => npcCharacter(canon, c));
  const enabled = (await npcSettingsOf(characterIds)).every((s) => s.enabled);
  const [blocker] = await npcBlockers(r, user, enabled);
  if (blocker) {
    throw new UniverseApiError(
      blocker.reason === 'NPC_UNAVAILABLE' ? 'PRECONDITION_FAILED' : 'FORBIDDEN',
      blocker.message,
      blocker.reason
    );
  }
  return {
    canon,
    /** The caller is on the universe's own team. */
    team: r.access.canManage,
    playerKey: (characterId: string, playerId: string) => ({
      uid: user.uid,
      universeId: r.id,
      characterId,
      playerId,
    }),
    count: () => countNpcCall(r.id, characterIds, user.uid),
  };
}

/** Whose memory a developer may read or change: their own players' only. */
async function npcPlayerKey(
  input: { universeId: string; characterId: string; playerId: string },
  user: Caller
) {
  const r = await resolveUniverseAccess(input.universeId, user);
  return { ...input, universeId: r.id, uid: user.uid };
}
const npcPlayerInput = z.object({ universeId, characterId, playerId });

const readProcedure = protectedProcedure.use(requirePermission('universes.read'));
/** NPCs are open to a few accounts only, the sandbox included. */
const npcProcedure = readProcedure.use(async ({ ctx, next }) => {
  if (!(await canUseNpcs(ctx.user))) {
    const cause = new UniverseApiError(
      'PRECONDITION_FAILED',
      NPC_CLOSED_MESSAGE,
      'NPC_UNAVAILABLE'
    );
    throw new TRPCError({ code: cause.code, message: cause.message, cause });
  }
  return next();
});
const submitProcedure = protectedProcedure.use(requirePermission('universes.submit'));
const manageProcedure = protectedProcedure.use(requirePermission('universes.manage'));
const licenseProcedure = protectedProcedure.use(requirePermission('universes.license'));

const wei = z.string().regex(/^\d{1,40}$/, 'A whole number of wei');
const offerFields = {
  title: z.string().min(1).max(200),
  description: z.string().max(4000).optional(),
  dealType: z.enum(['LICENSE', 'BUY']),
  priceWei: wei,
  durationDays: z.number().int().min(1).max(3650).nullable().optional(),
  terms: usageTermsInput.optional(),
};

const httpsUrl = z
  .string()
  .url()
  .max(2000)
  .refine((u) => u.startsWith('https://'), 'Must be an https URL');

/**
 * A fit-check result, so the reviewer sees it next to the model. Tools fill
 * what they have; LOAR shows it and does not act on it.
 */
export const fitCheckSchema = z.object({
  pass: z.boolean(),
  overlapPairs: z.number().int().min(0).optional(),
  tries: z.number().int().min(0).optional(),
  gearBone: z.string().max(100).nullable().optional(),
  gear: z.string().max(200).nullable().optional(),
  renders: z.array(httpsUrl).max(12).optional(),
  tool: z.string().max(100).optional(),
  reportUrl: httpsUrl.optional(),
});

export const submissionMetadataSchema = z
  .object({ fitCheck: fitCheckSchema.optional() })
  .catchall(z.unknown());

export const submitInputSchema = z
  .object({
    universeId,
    kind: z.enum(SUBMISSION_KINDS),
    url: z.string().url().max(2000).optional(),
    dataBase64: z.string().max(17_000_000).optional(),
    filename: z.string().min(1).max(200).optional(),
    mimeType: z.string().min(1).max(100).optional(),
    entityId: z.string().min(1).max(200).optional(),
    proposedEntity: z
      .object({
        name: z.string().min(1).max(200),
        kind: z.enum(creatorKinds),
        description: z.string().min(1).max(8000),
      })
      .optional(),
    referenceSlot: z.enum(slots).optional(),
    audioRole: z.enum(AUDIO_ROLES).optional(),
    title: z.string().min(1).max(200),
    notes: z.string().max(4000).optional(),
    credit: z.string().min(1).max(120).optional(),
    rights: z.enum(['original', 'licensed']),
    metadata: submissionMetadataSchema
      .optional()
      .describe(
        'Context for the reviewer, e.g. { fitCheck }. JSON, at most 16KB. Not applied to canon.'
      ),
    idempotencyKey: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[\x21-\x7e]+$/, 'Printable ASCII, no spaces')
      .optional()
      .describe(
        'Same key, same submitter, same universe: returns the first submission instead of a second. Over REST, send the Idempotency-Key header.'
      ),
  })
  .refine((v) => !(v.url && v.dataBase64), { message: 'Send url or dataBase64, not both' });

export const universeApiRouter = router({
  /**
   * What the caller can do in this universe, and how to get more. Works for
   * callers with no access yet, as long as the universe is not private.
   */
  access: readProcedure.input(z.object({ universeId })).query(({ ctx, input }) =>
    run(async () => {
      const user = asCaller(ctx.user);
      const r = await peekUniverseAccess(input.universeId, user);
      return {
        universeId: r.id,
        name: String(r.data.name ?? ''),
        ...r.access,
        license: await licenseFor(r, user),
        settings: r.access.canManage
          ? {
              ...r.settings,
              publicTerms: termsFor({
                level: 'public',
                universe: r.data,
                publicAssets: r.settings.publicAssets,
                grant: null,
                license: null,
              })!,
              customPublicTerms:
                ((r.data.gameApi ?? {}) as Record<string, unknown>).publicTerms != null,
            }
          : undefined,
        howToGetAccess:
          r.access.level === 'none' || !r.access.canSubmit
            ? {
                requestGrant: 'universeApi.requestAccess',
                licenseOffers: 'universeApi.listOffers',
              }
            : null,
      };
    })
  ),

  /** Moments a character can be placed at, in story order. */
  storyPoints: readProcedure.input(z.object({ universeId })).query(({ ctx, input }) =>
    run(async () => {
      if (isSandbox(input.universeId)) return sandboxStoryPoints();
      const r = await resolveUniverseAccess(input.universeId, asCaller(ctx.user));
      return storyPoints(await loadCanon(r.id));
    })
  ),

  /** Characters the universe's team offers to games. */
  npcs: npcProcedure.input(z.object({ universeId })).query(({ ctx, input }) =>
    run(async () => {
      if (isSandbox(input.universeId)) return sandboxNpcs();
      const r = await resolveUniverseAccess(input.universeId, asCaller(ctx.user));
      const people = (await loadCanon(r.id)).sources.filter((s) => s.entityKind === 'person');
      const settings = await npcSettingsOf(people.map((p) => p.refId));
      return people
        .filter((_, i) => settings[i].enabled)
        .map((p) => ({ id: p.refId, name: p.title }));
    })
  ),

  /** Can this caller put this character in a game, and if not, what is missing? */
  npcStatus: npcProcedure
    .input(z.object({ universeId, characterId: npcInput.characterId }))
    .query(({ ctx, input }) =>
      run(async (): Promise<NpcStatus> => {
        if (isSandbox(input.universeId)) return sandboxNpcStatus(input.characterId);
        const user = asCaller(ctx.user);
        const r = await resolveUniverseAccess(input.universeId, user);
        const canon = await loadCanon(r.id);
        const character = npcCharacter(canon, input.characterId);
        const [{ enabled, greeting }] = await npcSettingsOf([character.refId]);
        const blockers = await npcBlockers(r, user, enabled);
        return {
          character: { id: character.refId, name: character.title },
          ready: blockers.length === 0,
          blockers,
          voice: await voiceOf(character.refId),
          greeting: greeting || null,
          storyPoints: storyPoints(canon),
        };
      })
    ),

  /** One line of NPC dialogue. Stateless: send the conversation back each time. */
  npcDialogue: npcProcedure
    .input(
      z.object({
        ...npcInput,
        message: z
          .string()
          .trim()
          .min(1)
          .max(1000)
          .optional()
          .describe(
            "What the player says. Leave it out to have the character speak first: the team's greeting, or one written on the spot."
          ),
        history: z
          .array(z.object({ who: z.enum(['visitor', 'character']), text: z.string().max(1500) }))
          .max(30)
          .optional()
          .describe('Earlier lines, oldest first. The player is `visitor`.'),
        speak: z
          .boolean()
          .optional()
          .describe('Also return MP3 audio. Uses your own voice provider key or your credits.'),
        timings: z
          .boolean()
          .optional()
          .describe(
            'With `speak`: also return when each word is said, to move the mouth. ElevenLabs and Cartesia voices; with Cartesia the audio is then WAV.'
          ),
        voice: voiceSchema
          .optional()
          .describe("A stock voice to speak with. Default: the one the universe's team picked."),
        playerId: playerId
          .optional()
          .describe(
            'Your own id for this player and save game, not a name or an email address. The character then remembers them and trusts them more or less over time.'
          ),
        actions: npcActions
          .optional()
          .describe('What the character can do in your game now. They may choose one.'),
        quests: z
          .array(questInput)
          .max(5)
          .refine((q) => new Set(q.map((x) => x.id)).size === q.length, 'Each quest id once')
          .optional()
          .describe(
            'Quests the character may hand out now. Needs `playerId`. When the player agrees to one, it is saved for them and returned as `quest`. Ones they already took are skipped.'
          ),
        suggestions: z
          .number()
          .int()
          .min(1)
          .max(4)
          .optional()
          .describe('Also suggest this many things the player could say next'),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async (): Promise<SpokenLine> => {
        if (input.voice && !isStockVoice(input.voice)) {
          throw new UniverseApiError('BAD_REQUEST', UNKNOWN_VOICE);
        }
        if (input.quests?.length && !input.playerId) {
          throw new UniverseApiError('BAD_REQUEST', 'Send playerId with quests');
        }
        if (isSandbox(input.universeId)) {
          return {
            ...sandboxDialogue(input),
            source: 'ai',
            audio: null,
            audioError: input.speak ? 'The sandbox has no audio' : null,
          };
        }
        const npc = await npcCanon(input.universeId, [input.characterId], asCaller(ctx.user));
        if (input.playerId) await useQuota(`${ctx.user.uid}:${input.playerId}`, 'npcPlayer');
        await useQuota(ctx.user.uid, 'npc');
        const ask = {
          canon: npc.canon,
          characterId: input.characterId,
          at: input.storyPoint,
          situation: input.situation,
          language: input.language,
          message: input.message,
          history: input.history ?? [],
          actions: input.actions,
          suggestions: input.suggestions,
          quests: input.quests,
          player: input.playerId ? npc.playerKey(input.characterId, input.playerId) : undefined,
          userId: ctx.user.uid,
        };
        const voiced = async (line: CharacterLine, source: LineSource): Promise<SpokenLine> => {
          await npc.count();
          if (!input.speak) return { ...line, source, audio: null, audioError: null };
          // The line is already written, so a voice problem must not lose it.
          try {
            const voice = input.voice ?? (await voiceOf(input.characterId));
            if (!voice) throw new Error('This character has no voice. Pass `voice`.');
            // The normal endpoint, so its scope, key and credit rules apply.
            const spoken = await ttsRouter.createCaller(ctx).synthesize({
              ...voice,
              text: line.reply,
              instructions:
                line.mood !== 'neutral' && getTtsModelById(voice.modelId)?.supportsStyleSteer
                  ? `Sound ${line.mood}.`
                  : undefined,
              format: 'mp3',
              persist: false,
              timings: input.timings,
            });
            return {
              ...line,
              source,
              audio: {
                contentType: spoken.contentType,
                base64: spoken.audioBase64 ?? '',
                ...(input.timings ? { timings: spoken.timings } : {}),
              },
              audioError: null,
            };
          } catch (err) {
            return { ...line, source, audio: null, audioError: (err as Error).message };
          }
        };
        try {
          const spoken = await metered(ctx.user.uid, 'npc', async () =>
            voiced(await talkTo(ask), 'ai')
          );
          void prepareSpareLines(ask);
          return spoken;
        } catch (err) {
          if (!isOutOfCredits(err)) throw err;
          const spare = await lineWithoutCredits({
            ...ask,
            team: npc.team,
            // A daily limit passes by itself: no need to tell them to buy more.
            tell: reasonOf(err) === 'INSUFFICIENT_CREDITS',
          });
          if (!spare) throw err;
          return voiced(spare.line, spare.source);
        }
      })
    ),

  /**
   * What a player said into their microphone. Reads nothing from the universe and
   * the caller pays for it, so it needs no asset access.
   */
  npcHear: npcProcedure
    .use(requirePermission('generation.audio'))
    .input(
      z.object({
        universeId,
        audioBase64: clipInput.audioBase64.describe('One recording, up to 1 MB: about a minute'),
        mimeType: clipInput.mimeType.describe('Its type, e.g. `audio/webm` or `audio/mp4`'),
        modelId: clipInput.modelId.describe(
          'Speech-to-text model. Default: the fastest one your keys or credits cover.'
        ),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async (): Promise<{ text: string }> => {
        if (isSandbox(input.universeId)) return { text: 'Hello there.' };
        await useQuota(ctx.user.uid, 'hear');
        const { text } = await hear({
          userId: ctx.user.uid,
          audio: Buffer.from(input.audioBase64, 'base64'),
          mimeType: input.mimeType,
          modelId: input.modelId,
        });
        return { text };
      })
    ),

  /** Quests a character would give, tied to real entities and quoted canon. */
  npcQuests: npcProcedure
    .input(z.object({ ...npcInput, count: z.number().int().min(1).max(5).optional() }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        if (isSandbox(input.universeId)) return sandboxQuests(input.characterId);
        const npc = await npcCanon(input.universeId, [input.characterId], asCaller(ctx.user));
        await useQuota(ctx.user.uid, 'quests');
        const quests = await metered(ctx.user.uid, 'npc', () =>
          questsFrom({
            canon: npc.canon,
            characterId: input.characterId,
            at: input.storyPoint,
            situation: input.situation,
            language: input.language,
            count: input.count ?? 3,
            userId: ctx.user.uid,
          })
        );
        await npc.count();
        return quests;
      })
    ),

  /** Short lines to play as players pass by. Written ahead of play, then free to use. */
  npcBarks: npcProcedure
    .input(z.object({ ...npcInput, count: z.number().int().min(1).max(20).optional() }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        if (isSandbox(input.universeId)) return sandboxBarks(input.characterId);
        const npc = await npcCanon(input.universeId, [input.characterId], asCaller(ctx.user));
        await useQuota(ctx.user.uid, 'ambient');
        const barks = await metered(ctx.user.uid, 'npc', () =>
          barksFrom({
            canon: npc.canon,
            characterId: input.characterId,
            at: input.storyPoint,
            situation: input.situation,
            language: input.language,
            count: input.count ?? 10,
            userId: ctx.user.uid,
          })
        );
        await npc.count();
        return barks;
      })
    ),

  /** Characters talking to each other, each from what they know themselves. */
  npcScene: npcProcedure
    .input(
      z.object({
        ...sceneInput,
        characterIds: z
          .array(characterId)
          .min(2)
          .max(4)
          .refine((ids) => new Set(ids).size === ids.length, 'Each character once')
          .describe('Two to four characters, in the order they speak'),
        topic: z.string().max(500).optional().describe('What they talk about'),
        count: z.number().int().min(2).max(10).optional().describe('Lines in all. Default 6.'),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        if (isSandbox(input.universeId)) return sandboxScene(input.characterIds);
        const npc = await npcCanon(input.universeId, input.characterIds, asCaller(ctx.user));
        await useQuota(ctx.user.uid, 'ambient');
        const scene = await metered(ctx.user.uid, 'npc', () =>
          sceneBetween({
            canon: npc.canon,
            characterIds: input.characterIds,
            at: input.storyPoint,
            situation: input.situation,
            language: input.language,
            topic: input.topic,
            count: input.count ?? 6,
            userId: ctx.user.uid,
          })
        );
        await npc.count();
        return scene;
      })
    ),

  /** What a character remembers about one of your players. */
  npcPlayer: npcProcedure.input(npcPlayerInput).query(({ ctx, input }) =>
    run(async () => {
      if (isSandbox(input.universeId)) return sandboxPlayer(input);
      return recallPlayer(await npcPlayerKey(input, asCaller(ctx.user)));
    })
  ),

  /** Tell a character about something that happened in your game. */
  npcRemember: npcProcedure
    .input(
      npcPlayerInput.extend({
        facts: z
          .array(z.string().trim().min(1).max(200))
          .max(5)
          .optional()
          .describe('Short facts about the player, as the character would remember them'),
        trustChange: z.number().int().min(-100).max(100).optional(),
      })
    )
    .mutation(({ ctx, input: { facts, trustChange, ...player } }) =>
      run(async () => {
        if (isSandbox(player.universeId)) return sandboxPlayer(player);
        // Only a character this developer may use, or anyone could fill the store.
        const npc = await npcCanon(player.universeId, [player.characterId], asCaller(ctx.user));
        await useQuota(ctx.user.uid, 'remember');
        return rememberPlayer(npc.playerKey(player.characterId, player.playerId), {
          facts,
          trustChange,
        });
      })
    ),

  /** Give a player a quest from a character without a conversation. Safe to repeat. */
  npcStartQuest: npcProcedure
    .input(npcPlayerInput.extend({ quest: questInput }))
    .mutation(({ ctx, input: { quest, ...player } }) =>
      run(async () => {
        if (isSandbox(player.universeId)) return sandboxPlayer({ ...player, quest });
        const npc = await npcCanon(player.universeId, [player.characterId], asCaller(ctx.user));
        await useQuota(ctx.user.uid, 'remember');
        return startQuest(npc.playerKey(player.characterId, player.playerId), quest);
      })
    ),

  /** Report how far a player is with a quest. All objectives done finishes it. */
  npcReportQuest: npcProcedure
    .input(
      npcPlayerInput.extend({
        questId: questIdSchema,
        progress: z
          .array(z.number().int().min(0).max(100))
          .min(1)
          .max(6)
          .optional()
          .describe('How many of each objective are done in all, in order'),
        failed: z.boolean().optional().describe('The player failed or gave up'),
      })
    )
    .mutation(({ ctx, input: { questId, progress, failed, ...player } }) =>
      run(async () => {
        if (isSandbox(player.universeId)) {
          return sandboxQuestReport({ ...player, questId, progress, failed });
        }
        const npc = await npcCanon(player.universeId, [player.characterId], asCaller(ctx.user));
        await useQuota(ctx.user.uid, 'remember');
        return reportQuest(npc.playerKey(player.characterId, player.playerId), questId, {
          progress,
          failed,
        });
      })
    ),

  /** Delete everything a character remembers about one of your players. */
  npcForget: npcProcedure.input(npcPlayerInput).mutation(({ ctx, input }) =>
    run(async () => {
      if (!isSandbox(input.universeId)) {
        await forgetPlayer(await npcPlayerKey(input, asCaller(ctx.user)));
      }
      return { playerId: input.playerId, deleted: true };
    })
  ),

  /** The whole universe as one JSON document. Cache by `version`. */
  manifest: readProcedure
    .input(
      z.object({
        universeId,
        kinds: z.array(z.enum(allKinds)).max(30).optional(),
        includeAssets: z.boolean().optional(),
      })
    )
    .query(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await resolveUniverseAccess(input.universeId, user);
        const license = await licenseFor(r, user);
        if (isSandbox(r.id)) {
          return sandboxManifest({
            access: r.access,
            kinds: input.kinds,
            includeAssets: input.includeAssets,
            license,
          });
        }
        return loadManifest({
          universeId: r.id,
          universe: r.data,
          access: r.access,
          kinds: input.kinds,
          includeAssets: input.includeAssets,
          license,
          viewer: viewerFor(ctx.user, r.access.canManage),
        });
      })
    ),

  /**
   * Production status for every entity: which pipeline stages are done,
   * missing, blocked or in review, and what to make next. No canon text and
   * no asset URLs, so it is cheap to poll. Filter with `missing` and `kinds`.
   */
  production: readProcedure
    .input(
      z.object({
        universeId,
        kinds: z.array(z.enum(allKinds)).max(30).optional(),
        missing: z.array(z.enum(PRODUCTION_STAGES)).max(4).optional(),
        incompleteOnly: z.boolean().optional(),
      })
    )
    .query(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await resolveUniverseAccess(input.universeId, user);
        const manifest = isSandbox(r.id)
          ? sandboxManifest({ access: r.access, kinds: input.kinds, includeAssets: false })
          : await loadManifest({
              universeId: r.id,
              universe: r.data,
              access: r.access,
              kinds: input.kinds,
              includeAssets: false,
              viewer: viewerFor(ctx.user, r.access.canManage),
            });
        return productionReport(manifest, {
          missing: input.missing,
          incompleteOnly: input.incompleteOnly,
        });
      })
    ),

  entity: readProcedure
    .input(z.object({ universeId, entityId: z.string().min(1).max(200) }))
    .query(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await resolveUniverseAccess(input.universeId, user);
        const license = await licenseFor(r, user);
        if (isSandbox(r.id)) {
          return sandboxEntity(
            input.entityId,
            r.access.canReadAssets && license.assetsWithheld !== true
          );
        }
        return loadManifestEntity({
          universeId: r.id,
          entityId: input.entityId,
          access: r.access,
          license,
          viewer: viewerFor(ctx.user, r.access.canManage),
        });
      })
    ),

  /**
   * Accept the usage terms shown in `access` or the manifest's `license`
   * block. Assets are withheld until the current termsId is accepted. If the
   * owner changed the terms since you read them, this fails with CONFLICT.
   */
  acceptTerms: submitProcedure
    .input(z.object({ universeId, termsId: z.string().min(4).max(64) }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await resolveUniverseAccess(input.universeId, user);
        const current = await licenseFor(r, user);
        if (!current.termsId || !current.terms) {
          throw new UniverseApiError('BAD_REQUEST', current.summary || 'No terms to accept');
        }
        if (current.termsId !== input.termsId) {
          throw new UniverseApiError(
            'CONFLICT',
            `The terms changed. Read them again and accept ${current.termsId}.`
          );
        }
        await recordAcceptance({
          universeId: r.id,
          wallet: callerId(user),
          basis: r.access.level,
          termsId: current.termsId,
          terms: current.terms,
          apiKeyId: (ctx.user as { apiKeyId?: string | null }).apiKeyId ?? null,
        });
        emitUniverseEvent(r.id, 'terms.accepted', {
          wallet: callerId(user),
          basis: r.access.level,
          termsId: current.termsId,
          summary: current.summary,
        });
        return licenseFor(r, user);
      })
    ),

  /** Ask the owner for a grant. The owner approves with `setGrant`. */
  requestAccess: submitProcedure
    .input(
      z.object({
        universeId,
        wantSubmit: z.boolean().default(true),
        message: z.string().max(2000).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await peekUniverseAccess(input.universeId, user);
        if (r.access.level === 'owner' || r.access.level === 'team') {
          throw new UniverseApiError('BAD_REQUEST', 'You already have full access');
        }
        if (isSandbox(r.id)) return sandboxRequestAccess(user, input);
        const grant = await requestGrant(r.id, user, input);
        // requestGrant returns an existing pending grant unchanged; only a new
        // request is news to the owner.
        const created = grant.createdAt ? Date.parse(grant.createdAt) : 0;
        if (grant.status === 'pending' && Date.now() - created < 10_000) {
          emitUniverseEvent(r.id, 'access.requested', grant);
        }
        return grant;
      })
    ),

  submit: submitProcedure.input(submitInputSchema).mutation(({ ctx, input }) =>
    run(async () => {
      const user = asCaller(ctx.user);
      const r = await resolveUniverseAccess(input.universeId, user);
      if (!r.access.canSubmit) {
        throw new UniverseApiError(
          'FORBIDDEN',
          'You can read this universe but not submit to it. Ask the owner with universeApi.requestAccess.',
          'NO_SUBMIT_ACCESS'
        );
      }
      const { universeId: _u, ...rest } = input;
      // Sandbox review is instant and sends its own events.
      const opts = { operatorOwned: isOperatorUpload(ctx.user) };
      if (isSandbox(r.id)) return sandboxSubmit(user, r.access.level, rest, opts);
      const created = await submit(r.id, user, r.access.level, rest, opts);
      // A replay (same Idempotency-Key) already sent its event.
      if (!isReplay(created)) {
        emitUniverseEvent(r.id, 'submission.created', created, created.submitter);
      }
      return created;
    })
  ),

  /** Owners see every submission; everyone else sees their own. */
  listSubmissions: protectedProcedure
    .input(
      z.object({
        universeId,
        status: z.enum(['pending', 'approved', 'rejected', 'withdrawn']).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
    )
    .query(({ ctx, input }) =>
      run(async () => {
        const perms = ctx.user.apiKeyPermissions;
        const canManageScope = hasScope(perms, 'universes.manage');
        if (!canManageScope && !hasScope(perms, 'universes.submit')) {
          throw new UniverseApiError(
            'FORBIDDEN',
            'API key lacks required permission: universes.submit or universes.manage'
          );
        }
        const user = asCaller(ctx.user);
        const r = await peekUniverseAccess(input.universeId, user);
        if (isSandbox(r.id)) {
          return sandboxListSubmissions(user, { status: input.status, limit: input.limit });
        }
        return listSubmissions(r.id, user, {
          asReviewer: r.access.canManage && canManageScope,
          status: input.status,
          limit: input.limit,
        });
      })
    ),

  /** One submission: poll this to see whether the owner approved it. */
  getSubmission: protectedProcedure
    .input(z.object({ universeId, submissionId: z.string().min(1).max(200) }))
    .query(({ ctx, input }) =>
      run(async () => {
        const perms = ctx.user.apiKeyPermissions;
        const canManageScope = hasScope(perms, 'universes.manage');
        if (!canManageScope && !hasScope(perms, 'universes.submit')) {
          throw new UniverseApiError(
            'FORBIDDEN',
            'API key lacks required permission: universes.submit or universes.manage'
          );
        }
        const user = asCaller(ctx.user);
        const r = await peekUniverseAccess(input.universeId, user);
        if (isSandbox(r.id)) return sandboxGetSubmission(user, input.submissionId);
        return getSubmission(r.id, user, input.submissionId, {
          asReviewer: r.access.canManage && canManageScope,
        });
      })
    ),

  withdrawSubmission: submitProcedure
    .input(z.object({ universeId, submissionId: z.string().min(1).max(200) }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        if (isSandbox(input.universeId)) {
          return sandboxWithdraw(asCaller(ctx.user), input.submissionId);
        }
        const withdrawn = await withdrawSubmission(
          input.universeId,
          asCaller(ctx.user),
          input.submissionId
        );
        emitUniverseEvent(withdrawn.universeId, 'submission.withdrawn', withdrawn);
        return withdrawn;
      })
    ),

  // ── Owner ────────────────────────────────────────────────────────────

  reviewSubmission: manageProcedure
    .input(
      z.object({
        universeId,
        submissionId: z.string().min(1).max(200),
        decision: z.enum(['approve', 'reject']),
        note: z.string().max(2000).optional(),
        setAsPortrait: z.boolean().optional(),
        setAsPrimaryModel: z.boolean().optional(),
        referenceSlot: z.enum(slots).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await requireOwner(input.universeId, user);
        const { universeId: _u, ...rest } = input;
        const reviewed = await reviewSubmission(r.id, user, rest);
        emitUniverseEvent(r.id, 'submission.reviewed', reviewed, reviewed.submitter);
        return reviewed;
      })
    ),

  /** Create, approve, or change a collaborator's grant. */
  setGrant: manageProcedure
    .input(
      z.object({
        universeId,
        grantee: z.string().min(3).max(100),
        permissions: z.array(z.enum(GRANT_PERMISSIONS)).max(2).default(['read']),
        expiresAt: z.string().datetime().nullable().optional(),
        label: z.string().max(120).optional(),
        /** What the grantee may do with the IP. Omitted: keep current (or defaults). */
        terms: usageTermsInput.optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await requireOwner(input.universeId, user);
        const { universeId: _u, ...rest } = input;
        const grant = await upsertGrant(r.id, user, rest);
        emitUniverseEvent(r.id, 'grant.updated', grant, grant.grantee);
        return grant;
      })
    ),

  revokeGrant: manageProcedure
    .input(z.object({ universeId, grantee: z.string().min(3).max(100) }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await requireOwner(input.universeId, user);
        const grant = await revokeGrant(r.id, user, input.grantee);
        emitUniverseEvent(r.id, 'grant.updated', grant, grant.grantee);
        return grant;
      })
    ),

  listGrants: manageProcedure
    .input(z.object({ universeId, status: z.enum(['pending', 'active', 'revoked']).optional() }))
    .query(({ ctx, input }) =>
      run(async () => {
        const r = await requireOwner(input.universeId, asCaller(ctx.user));
        return listGrants(r.id, input.status);
      })
    ),

  updateSettings: manageProcedure
    .input(
      z.object({
        universeId,
        publicRead: z.boolean().optional(),
        publicAssets: z.boolean().optional(),
        openSubmissions: z.boolean().optional(),
        /** Terms for public readers. null resets to "reference only". */
        publicTerms: usageTermsInput.nullable().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const r = await requireOwner(input.universeId, asCaller(ctx.user));
        const { universeId: _u, ...patch } = input;
        return updateSettings(r.id, r.data, patch);
      })
    ),

  /** Who accepted which terms, and when. The record behind every grant and license. */
  listAcceptances: manageProcedure
    .input(z.object({ universeId, wallet: z.string().min(3).max(100).optional() }))
    .query(({ ctx, input }) =>
      run(async () => {
        const r = await requireOwner(input.universeId, asCaller(ctx.user));
        return listAcceptances(r.id, input.wallet);
      })
    ),

  // ── Licenses ────────────────────────────────────────────────────

  /** License offers a dev can take up. Owners also see inactive ones. */
  listOffers: readProcedure.input(z.object({ universeId })).query(({ ctx, input }) =>
    run(async () => {
      const r = await peekUniverseAccess(input.universeId, asCaller(ctx.user));
      if (isSandbox(r.id)) return sandboxOffers();
      return listOffers(r.id, { includeInactive: r.access.canManage });
    })
  ),

  createOffer: manageProcedure
    .input(z.object({ universeId, ...offerFields }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await requireOwner(input.universeId, user);
        const { universeId: _u, ...rest } = input;
        return createOffer(r.id, r.data, user, rest);
      })
    ),

  /** Changes apply to future buyers only. `active: false` stops new sales. */
  updateOffer: manageProcedure
    .input(
      z.object({
        universeId,
        offerId: z.string().min(1).max(200),
        title: offerFields.title.optional(),
        description: offerFields.description,
        dealType: offerFields.dealType.optional(),
        priceWei: wei.optional(),
        durationDays: offerFields.durationDays,
        terms: offerFields.terms,
        active: z.boolean().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const r = await requireOwner(input.universeId, asCaller(ctx.user));
        const { universeId: _u, offerId, ...patch } = input;
        return updateOffer(r.id, offerId, patch);
      })
    ),

  /** Take up an offer. Every offer is free: there is no way to charge for one. */
  buyLicense: licenseProcedure
    .input(
      z.object({
        universeId,
        offerId: z.string().min(1).max(200),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await peekUniverseAccess(input.universeId, user);
        if (isSandbox(r.id)) {
          return sandboxBuyLicense(user, { offerId: input.offerId });
        }
        const deal = await buyLicense(r.id, user, { offerId: input.offerId });
        emitUniverseEvent(r.id, 'license.purchased', deal);
        return deal;
      })
    ),

  /** Owners see every license sold; everyone else sees their own. */
  listLicenses: readProcedure.input(z.object({ universeId })).query(({ ctx, input }) =>
    run(async () => {
      const user = asCaller(ctx.user);
      const r = await peekUniverseAccess(input.universeId, user);
      if (isSandbox(r.id)) return sandboxListLicenses(user);
      const reviewer =
        r.access.canManage && hasScope(ctx.user.apiKeyPermissions, 'universes.manage');
      return listDeals(r.id, { buyer: reviewer ? undefined : callerId(user) });
    })
  ),

  /** Owners see every royalty report; licensees see their own. */
  listRoyaltyReports: readProcedure.input(z.object({ universeId })).query(({ ctx, input }) =>
    run(async () => {
      const user = asCaller(ctx.user);
      const r = await peekUniverseAccess(input.universeId, user);
      if (isSandbox(r.id)) return sandboxListRoyalties(user);
      const reviewer =
        r.access.canManage && hasScope(ctx.user.apiKeyPermissions, 'universes.manage');
      return listRoyaltyReports(r.id, { licensee: reviewer ? undefined : callerId(user) });
    })
  ),
  // ── Webhooks ─────────────────────────────────────────────────────────

  /**
   * Your webhooks on this universe. Owners (with universes.manage) can take
   * owner events; everyone can take events about themselves.
   */
  listWebhooks: readProcedure.input(z.object({ universeId })).query(({ ctx, input }) =>
    run(async () => {
      const user = asCaller(ctx.user);
      const r = await peekUniverseAccess(input.universeId, user);
      return listWebhooks(r.id, user);
    })
  ),

  /** The response carries `secret` once. Keep it to verify X-Loar-Signature. */
  createWebhook: submitProcedure
    .input(
      z.object({ universeId, url: z.string().url().max(2000), events: webhookEvents.optional() })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await peekUniverseAccess(input.universeId, user);
        return createWebhook(r.id, user, {
          url: input.url,
          events: input.events,
          isOwner: managesUniverse(r, ctx.user.apiKeyPermissions),
        });
      })
    ),

  /** Change url or events, switch it on or off, or rotate the secret. */
  updateWebhook: submitProcedure
    .input(
      z.object({
        universeId,
        webhookId,
        url: z.string().url().max(2000).optional(),
        events: webhookEvents.optional(),
        active: z.boolean().optional(),
        rotateSecret: z.boolean().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await peekUniverseAccess(input.universeId, user);
        const { universeId: _u, webhookId: hookId, ...patch } = input;
        return updateWebhook(
          r.id,
          user,
          hookId,
          patch,
          managesUniverse(r, ctx.user.apiKeyPermissions)
        );
      })
    ),

  deleteWebhook: submitProcedure
    .input(z.object({ universeId, webhookId }))
    .mutation(({ ctx, input }) =>
      run(() => deleteWebhook(input.universeId, asCaller(ctx.user), input.webhookId))
    ),

  /** Queue a signed `ping` delivery to check your receiver. */
  testWebhook: submitProcedure
    .input(z.object({ universeId, webhookId }))
    .mutation(({ ctx, input }) =>
      run(() => testWebhook(input.universeId, asCaller(ctx.user), input.webhookId))
    ),
});
