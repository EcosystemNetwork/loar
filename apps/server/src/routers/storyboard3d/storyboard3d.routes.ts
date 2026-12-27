/**
 * 3D storyboards: describe a scene, get Blender-rendered panels and a .blend.
 *
 *   storyboard3d.status   public: is a render worker configured?
 *   storyboard3d.create   plan a scene from a prompt and queue the render
 *   storyboard3d.revise   ask for a change to a finished board (makes a new board)
 *   storyboard3d.get      one of the caller's boards; also moves its render forward
 *   storyboard3d.list     the caller's boards, newest first
 *   storyboard3d.remove   delete one of the caller's boards
 *
 * Boards are private to their creator and are not published to the gallery.
 * Planning uses the creator's own Google or OpenAI key, or LOAR's SambaNova key.
 * The creator picks how it renders (RENDER_WITH): GPUs cost them nothing, and frontier
 * image APIs bill their own key. No credits are charged; a per-user hourly limit and
 * one render at a time keep the queue fair.
 */
import { randomUUID } from 'crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  expensiveProcedure,
  protectedProcedure,
  publicProcedure,
  requirePermission,
  router,
} from '../../lib/trpc';
import { assertGenerationAllowed } from '../../lib/generation-guards';
import { assertUniverseReadable } from '../../lib/universe-access';
import { consumeRateLimit } from '../../middleware/rate-limit';
import { buildGenerationContext } from '../../services/wiki-context';
import { isFrontier } from '../../services/storyboard-frontier';
import { NoKeyAvailableError } from '../../services/provider-keys/types';
import {
  RENDER_WITH,
  StoryboardError,
  assertCanRender,
  cancelRender,
  millis,
  planStoryboard,
  sharedStoryboardsEnabled,
  storyboardsCol,
  storyboardsEnabled,
  submitRender,
  syncStoryboard,
  type PlanInput,
  type RenderWith,
  type SceneSpec,
  type StoryboardDoc,
} from '../../services/storyboard3d';

export const BOARDS_PER_HOUR = 10;
const LIST_LIMIT = 50;

const idInput = z.object({ id: z.string().uuid() });

const ERROR_CODE = {
  unavailable: 'SERVICE_UNAVAILABLE',
  busy: 'TOO_MANY_REQUESTS',
  planning: 'UNPROCESSABLE_CONTENT',
} as const;

function toTrpc(err: unknown): never {
  if (err instanceof StoryboardError) {
    throw new TRPCError({ code: ERROR_CODE[err.kind], message: err.message, cause: err });
  }
  if (err instanceof NoKeyAvailableError) {
    throw new TRPCError({ code: 'FORBIDDEN', message: err.message, cause: err });
  }
  throw err;
}

async function ownBoard(id: string, uid: string): Promise<StoryboardDoc> {
  const board = (await storyboardsCol().doc(id).get()).data() as StoryboardDoc | undefined;
  if (!board || board.userId !== uid) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Storyboard not found' });
  }
  return board;
}

/** What the client sees. */
function view(b: StoryboardDoc) {
  return {
    id: b.id,
    title: b.title,
    prompt: b.prompt,
    parentId: b.parentId,
    universeId: b.universeId,
    status: b.status,
    renderer: b.renderer ?? 'worker',
    renderWith: b.renderWith ?? 'auto',
    shotCount: b.shotCount,
    done: b.done,
    ahead: b.ahead,
    panels: b.panels,
    sheetUrl: b.sheetUrl,
    blendUrl: b.blendUrl,
    error: b.error,
    createdAt: millis(b.createdAt),
  };
}

async function start(
  uid: string,
  plan: Omit<PlanInput, 'userId'>,
  extra: { parentId: string | null; universeId: string | null; renderWith: RenderWith }
) {
  if (!storyboardsEnabled()) {
    toTrpc(new StoryboardError('3D storyboards are not available right now.', 'unavailable'));
  }
  // Platform kill switch and spend guard. 0: no credits are charged.
  await assertGenerationAllowed(uid, 0);

  await assertCanRender(uid, extra.renderWith).catch(toTrpc);

  const open = await storyboardsCol()
    .where('userId', '==', uid)
    .where('status', 'in', ['queued', 'running'])
    .limit(1)
    .get();
  if (!open.empty) {
    // It may have finished, or been lost, with nobody watching.
    const current = await syncStoryboard(open.docs[0].data() as StoryboardDoc);
    if (current.status === 'queued' || current.status === 'running') {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'You already have a storyboard rendering. Start the next one when it finishes.',
      });
    }
  }
  const { blocked } = await consumeRateLimit(
    `storyboard3d:${uid}`,
    60 * 60 * 1000,
    BOARDS_PER_HOUR
  );
  if (blocked) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: `You can make ${BOARDS_PER_HOUR} storyboards an hour. Try again later.`,
    });
  }

  let spec: SceneSpec;
  try {
    spec = await planStoryboard({ ...plan, userId: uid });
  } catch (err) {
    return toTrpc(err);
  }

  const now = new Date();
  const id = randomUUID();
  // Submit first: a doc is only written for a render that is really queued.
  const renderer = await submitRender(id, uid, spec, extra).catch(toTrpc);
  const board: StoryboardDoc = {
    id,
    userId: uid,
    title: (typeof spec.title === 'string' && spec.title.trim().slice(0, 100)) || 'Storyboard',
    prompt: plan.prompt,
    ...extra,
    status: 'queued',
    renderer,
    specJson: JSON.stringify(spec),
    shotCount: spec.shots.length,
    done: 0,
    ahead: 0,
    panels: [],
    sheetUrl: null,
    blendUrl: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  await storyboardsCol().doc(board.id).set(board);
  // Frontier panels start now; a queued render has nothing to report yet.
  return view(isFrontier(renderer) ? await syncStoryboard(board) : board);
}

const generate = expensiveProcedure.use(requirePermission('generation.3d'));

export const storyboard3dRouter = router({
  status: publicProcedure.query(() => ({
    enabled: storyboardsEnabled(),
    /** Whether creators may offer a board to other members' GPUs. */
    sharedGpus: storyboardsEnabled() && sharedStoryboardsEnabled(),
  })),

  create: generate
    .input(
      z.object({
        prompt: z.string().trim().min(10).max(4000),
        shotCount: z.number().int().min(2).max(12).default(6),
        aspect: z.enum(['16:9', '9:16', '1:1', '2.39:1']).default('16:9'),
        style: z.enum(['color', 'clay', 'noir']).default('color'),
        universeId: z.string().min(1).max(100).optional(),
        /** `shared` lets another member's GPU render it; its owner can see the scene. */
        renderWith: z.enum(RENDER_WITH).default('auto'),
      })
    )
    .mutation(async ({ input, ctx }) => {
      let universeContext: string | null = null;
      if (input.universeId) {
        await assertUniverseReadable(input.universeId, ctx.user);
        universeContext = await buildGenerationContext({ universeId: input.universeId });
      }
      const { universeId, renderWith, ...plan } = input;
      return start(
        ctx.user.uid,
        { ...plan, universeContext },
        { parentId: null, universeId: universeId ?? null, renderWith }
      );
    }),

  revise: generate
    .input(idInput.extend({ change: z.string().trim().min(3).max(2000) }))
    .mutation(async ({ input, ctx }) => {
      const board = await ownBoard(input.id, ctx.user.uid);
      return start(
        ctx.user.uid,
        { prompt: input.change, previous: JSON.parse(board.specJson) as SceneSpec },
        {
          parentId: board.id,
          universeId: board.universeId,
          renderWith: board.renderWith ?? 'auto',
        }
      );
    }),

  get: protectedProcedure
    .input(idInput)
    .query(async ({ input, ctx }) =>
      view(await syncStoryboard(await ownBoard(input.id, ctx.user.uid)))
    ),

  list: protectedProcedure.query(async ({ ctx }) => {
    // Sorted here so no composite index is needed.
    const snap = await storyboardsCol().where('userId', '==', ctx.user.uid).limit(500).get();
    return snap.docs
      .map((d) => view(d.data() as StoryboardDoc))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, LIST_LIMIT);
  }),

  remove: protectedProcedure.input(idInput).mutation(async ({ input, ctx }) => {
    const board = await ownBoard(input.id, ctx.user.uid);
    await storyboardsCol().doc(input.id).delete();
    await cancelRender(board);
    return { ok: true };
  }),
});
