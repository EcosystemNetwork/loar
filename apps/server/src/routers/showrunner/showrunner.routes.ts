/**
 * AI showrunner endpoints. The server pays for these calls, so each is rate
 * limited per user, and all of them stop when the admin switch is off.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { protectedProcedure, requirePermission, router, t } from '../../lib/trpc';
import { assertUniverseReadable } from '../../lib/universe-access';
import { db } from '../../lib/firebase';
import { isUniverseCollaborator } from '../../lib/universe-admin';
import { NPC_CLOSED_MESSAGE, canUseNpcs } from '../../services/npc-access';
import { isShowrunnerEnabled } from '../../services/platformConfig';
import {
  compareLine,
  findPlotHoles,
  getStoryMemory,
  isStockVoice,
  listBranches,
  loadCanon,
  nextScene,
  canSearchWeb,
  npcSettingsInput,
  npcSettingsOf,
  npcUsageOf,
  reviewScript,
  saveNpcSettings,
  storedVoice,
  storyPoints,
  talkTo,
  useQuota,
  UNKNOWN_VOICE,
  voiceSchema,
  writeEpisode,
} from '../../services/showrunner';
import { listCharacters } from '../../services/showrunner/directory';
import { withTrpcErrors } from '../../services/gpu-agent';
import { assertMayGenerate, loadGenRules } from '../../services/universe-gen-rules';

const universeInput = z.object({ universeId: z.string().min(1).max(200) });

const enabledProcedure = protectedProcedure
  .use(requirePermission('universes.read'))
  .use(async (opts) => {
    if (!(await isShowrunnerEnabled())) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'The AI showrunner is turned off' });
    }
    return opts.next();
  });

/** Anyone who can read the universe: viewers talk to characters and branch stories. */
const viewerProcedure = enabledProcedure.input(universeInput).use(async (opts) => {
  await assertUniverseReadable(opts.input.universeId, opts.ctx.user);
  return opts.next();
});

/** People who may also generate in the universe. */
const showrunnerProcedure = viewerProcedure.use(async (opts) => {
  const { universeId } = opts.input;
  await assertMayGenerate(await loadGenRules(universeId), universeId, opts.ctx.user);
  return opts.next();
});

const paidProcedure = showrunnerProcedure.use(async (opts) => {
  await useQuota(opts.ctx.user.uid, 'write');
  return opts.next();
});

const id = z.string().min(1).max(200);
const history = z
  .array(z.object({ who: z.enum(['visitor', 'character']), text: z.string().max(1_500) }))
  .max(30)
  .default([]);

/** NPCs are open to a few accounts only. Branching a story is not an NPC feature. */
const requireNpcAccess = t.middleware(async ({ ctx, next }) => {
  if (!(await canUseNpcs(ctx.user))) {
    throw new TRPCError({ code: 'FORBIDDEN', message: NPC_CLOSED_MESSAGE });
  }
  return next();
});

/** The universe's own team. */
const teamProcedure = viewerProcedure.use(requireNpcAccess).use(async (opts) => {
  const { user } = opts.ctx;
  if (!(await isUniverseCollaborator(opts.input.universeId, user.address ?? user.uid))) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: "Only the universe's team can change its characters",
    });
  }
  return opts.next();
});

/** Changes to one character, who has to be a visible person in this universe. */
const characterProcedure = teamProcedure
  .use(requirePermission('entities.update'))
  .input(z.object({ characterId: id }))
  .use(async (opts) => {
    const { universeId, characterId } = opts.input;
    const canon = await loadCanon(universeId);
    if (!canon.sources.some((s) => s.refId === characterId && s.entityKind === 'person')) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Character not found' });
    }
    return opts.next();
  });

/** Characters a viewer can talk to, with the voice the creators gave them. */
async function loadCast(universeId: string) {
  const canon = await loadCanon(universeId);
  const people = canon.sources.filter((s) => s.entityKind === 'person');
  const docs = people.length
    ? await db.getAll(...people.map((p) => db.collection('entities').doc(p.refId)))
    : [];
  const settings = await npcSettingsOf(people.map((p) => p.refId));
  return {
    universeName: canon.universeName,
    storyPoints: storyPoints(canon),
    characters: people.map((p, i) => ({
      id: p.refId,
      name: p.title,
      imageUrl: (docs[i].data()?.imageUrl as string | undefined) ?? null,
      voice: storedVoice(docs[i].data()),
      /** What they say first, if the team wrote something. */
      greeting: settings[i].greeting,
    })),
  };
}

export const showrunnerRouter = router({
  /** Open threads and character states from the caller's earlier episodes. */
  storySoFar: showrunnerProcedure.query(({ input, ctx }) =>
    getStoryMemory(input.universeId, ctx.user.uid)
  ),

  /** Contradictions in the universe's canon, each with two verified quotes. */
  findPlotHoles: paidProcedure.mutation(({ input, ctx }) =>
    findPlotHoles(input.universeId, ctx.user.uid)
  ),

  writeEpisode: paidProcedure
    .input(
      z.object({
        premise: z.string().max(2_000).default(''),
        sceneCount: z.number().int().min(2).max(12).default(4),
        clipDurationSec: z.number().min(1).max(60).default(10),
      })
    )
    .mutation(({ input, ctx }) => writeEpisode({ ...input, userId: ctx.user.uid })),

  /** Rewrites scenes that contradict canon. Works on hand-written scripts too. */
  reviewScript: paidProcedure
    .input(z.object({ scenes: z.array(z.string().min(1).max(4_000)).min(1).max(60) }))
    .mutation(({ input, ctx }) => reviewScript({ ...input, userId: ctx.user.uid })),

  // ── Talk to characters ──────────────────────────────────────────────

  /** The NPCs page: published characters, the caller's own and approved ones from elsewhere. */
  characters: enabledProcedure
    .use(requireNpcAccess)
    .query(({ ctx }) => listCharacters(ctx.user.address ?? ctx.user.uid)),

  /** Without NPC access there are no characters, only the points a branch can start from. */
  cast: viewerProcedure.query(async ({ input, ctx }) => {
    const [cast, canTalk] = await Promise.all([loadCast(input.universeId), canUseNpcs(ctx.user)]);
    return {
      ...cast,
      characters: canTalk ? cast.characters : [],
      canTalk,
      canEditNpcs:
        canTalk &&
        (await isUniverseCollaborator(input.universeId, ctx.user.address ?? ctx.user.uid)),
    };
  }),

  /** The character answers from what they know at that point in the story. */
  talk: viewerProcedure
    .use(requireNpcAccess)
    .input(
      z.object({
        characterId: id,
        /** A story point id from `cast`. Defaults to the latest. */
        at: id.optional(),
        message: z.string().trim().min(1).max(1_000),
        history,
      })
    )
    .mutation(async ({ input, ctx }) => {
      await useQuota(ctx.user.uid, 'talk');
      return talkTo({
        ...input,
        canon: await loadCanon(input.universeId),
        userId: ctx.user.uid,
      });
    }),

  /**
   * One line from our model and from a small one on the caller's own GPU, to see
   * whether a game could run the character on the player's computer. Team only:
   * it shows what each model said before the secrets check.
   */
  compareLocal: teamProcedure
    .input(
      z.object({
        characterId: id,
        at: id.optional(),
        message: z.string().trim().min(1).max(1_000),
        history,
        /** The small model's own conversation so far. Defaults to `history`. */
        localHistory: history.optional(),
        situation: z.string().trim().max(1_000).optional(),
        actions: z
          .array(
            z.object({
              name: z.string().min(1).max(60),
              description: z.string().min(1).max(300),
              args: z
                .array(
                  z.object({
                    name: z.string().min(1).max(60),
                    description: z.string().max(300).optional(),
                    options: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
                  })
                )
                .max(5)
                .optional(),
            })
          )
          .max(20)
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await useQuota(ctx.user.uid, 'talk');
      return withTrpcErrors(async () =>
        compareLine({
          ...input,
          canon: await loadCanon(input.universeId),
          userId: ctx.user.uid,
        })
      );
    }),

  /** Give a character a stock voice. Cloned voices aren't offered: they belong to people. */
  setVoice: characterProcedure
    .input(z.object({ voice: voiceSchema.nullable() }))
    .mutation(async ({ input: { characterId, voice } }) => {
      if (voice && !isStockVoice(voice)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: UNKNOWN_VOICE });
      }
      await db.collection('entities').doc(characterId).update({ characterVoice: voice });
      return { ok: true };
    }),

  /** How each character behaves as an NPC. Team only: off-limits topics can be spoilers. */
  npcSettings: teamProcedure.query(async ({ input }) => {
    const { sources } = await loadCanon(input.universeId);
    const people = sources.filter((s) => s.entityKind === 'person');
    const settings = await npcSettingsOf(people.map((p) => p.refId));
    // `canSearch`: whether LOAR has web search at all, so the switch isn't a dead one.
    const canSearch = canSearchWeb();
    return people.map((p, i) => ({
      characterId: p.refId,
      name: p.title,
      ...settings[i],
      canSearch,
    }));
  }),

  /** How much games used the characters this month. */
  npcUsage: teamProcedure.query(({ input }) => npcUsageOf(input.universeId)),

  /** Changes only the fields given. */
  setNpc: characterProcedure
    .input(npcSettingsInput)
    .mutation(({ input: { universeId: _, characterId, ...changes } }) =>
      saveNpcSettings(characterId, changes)
    ),

  // ── Branch the story ────────────────────────────────────────────────

  /** The caller's own branches. */
  branches: viewerProcedure.query(({ input, ctx }) => listBranches(input.universeId, ctx.user.uid)),

  startBranch: viewerProcedure
    .input(z.object({ startPoint: id.optional() }))
    .mutation(({ input, ctx }) =>
      nextScene({
        universeId: input.universeId,
        uid: ctx.user.uid,
        from: { startPoint: input.startPoint },
        beforeWrite: () => useQuota(ctx.user.uid, 'branch'),
      })
    ),

  /** `choice` is one of the scene's choices, or the viewer's own idea. */
  choose: viewerProcedure
    .input(z.object({ nodeId: id, choice: z.string().trim().min(1).max(200) }))
    .mutation(({ input, ctx }) =>
      nextScene({
        universeId: input.universeId,
        uid: ctx.user.uid,
        from: { nodeId: input.nodeId, choice: input.choice },
        beforeWrite: () => useQuota(ctx.user.uid, 'branch'),
      })
    ),
});
