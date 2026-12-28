/**
 * Branching stories: a viewer picks what happens next from a point in canon.
 *
 * A scene is written from canon up to that point plus its own ancestors, so
 * one branch can't leak into another. Branches belong to the viewer who made
 * them and never become canon.
 */
import { createHash } from 'crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';
import { askJson } from './ask';
import { canonAt, canonParts, loadCanon, verifyQuote, type Canon } from './canon';
import { toParts } from './parts';

export const MAX_DEPTH = 20;

const text = (max: number) => z.string().transform((s) => s.trim().slice(0, max));
const beat = z.object({
  title: text(120),
  scene: text(3_000).refine((s) => s.length > 0),
  facts: z.array(text(200)).transform((a) => a.filter(Boolean).slice(0, 12)),
  choices: z
    .array(text(200))
    .transform((a) => [...new Set(a.filter(Boolean))].slice(0, 4))
    .refine((a) => a.length >= 2),
});

export interface BranchNode extends z.infer<typeof beat> {
  id: string;
  universeId: string;
  uid: string;
  parentId: string | null;
  startPoint: { id: string; title: string };
  depth: number;
  /** What the viewer picked to get here. Null for the opening scene. */
  choice: string | null;
  /** `unchecked`: the continuity check couldn't run. */
  check: 'passed' | 'fixed' | 'unchecked';
  createdAt: string;
}

const branches = () => db.collection('storyBranches');

/** The scenes from the opening to `id`, all owned by `uid`. */
async function loadPath(universeId: string, uid: string, id: string): Promise<BranchNode[]> {
  const path: BranchNode[] = [];
  let next: string | null = id;
  while (next && path.length <= MAX_DEPTH) {
    const node = (await branches().doc(next).get()).data() as BranchNode | undefined;
    if (!node || node.uid !== uid || node.universeId !== normalizeUniverseId(universeId)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Scene not found' });
    }
    path.unshift(node);
    next = node.parentId;
  }
  return path;
}

const SHAPE =
  'JSON shape: {"title": string, "scene": string, "facts": string[], "choices": string[]}';

const reviewSchema = z.object({
  conflicts: z.array(z.object({ source: z.string(), quote: z.string(), problem: z.string() })),
  fixed: beat.nullish(),
});

async function writeScene(past: Canon, path: BranchNode[], choice: string | null, uid: string) {
  // Earlier scenes of this branch are canon to it, and quotable like canon.
  const world: Canon = {
    ...past,
    sources: [
      ...past.sources,
      ...path.map((n, i) => ({
        id: `B${i + 1}`,
        kind: 'episode' as const,
        refId: n.id,
        title: `This branch, scene ${i + 1}: ${n.title}`,
        text: `${n.choice ? `Chosen: ${n.choice}\n` : ''}${n.scene}\nNow true: ${n.facts.join('; ')}`,
      })),
    ],
  };
  const ending = path.length + 1 >= MAX_DEPTH;
  const draft = await askJson({
    schema: beat,
    userId: uid,
    system: `You write an interactive story set in this canon. ${choice ? 'Write the next scene, in which the choice happens and has consequences.' : 'Write an opening scene that follows directly from the canon and puts someone in front of a decision.'} Everything in the canon and in this branch so far stays true. Wiki entries may describe later events: those have not happened here and may never happen.
${ending ? 'Bring the story to an end in this scene.' : 'Two short paragraphs, then the decision.'} "facts" are the things that are now true and matter later, such as deaths, injuries, promises, and who knows what. "choices" are three different things a character could do next. Keep it suitable for a general audience.
${SHAPE}`,
    parts: [...canonParts(world), ...(choice ? [`CHOICE: ${choice}`] : [])],
  });

  try {
    const review = await askJson({
      schema: reviewSchema,
      userId: uid,
      system: `You are a continuity editor. Find anything in the new scene that contradicts the canon or earlier scenes of this branch, such as the dead walking, lost items reappearing, or someone knowing what they were never told. The choice itself may change the future but not the past. Quote the passage it breaks word for word with its source label. If there are conflicts, return the whole scene corrected as "fixed"; otherwise "fixed" is null.
JSON shape: {"conflicts": [{"source": "B1", "quote": string, "problem": string}], "fixed": null | {"title": string, "scene": string, "facts": string[], "choices": string[]}}`,
      parts: [
        ...canonParts(world),
        ...toParts('NEW SCENE', [
          ...(choice ? [`Choice: ${choice}`] : []),
          draft.title,
          draft.scene,
          `Facts: ${draft.facts.join('; ')}`,
          `Choices: ${draft.choices.join('; ')}`,
        ]),
      ],
    });
    const real = review.conflicts.some((c) => verifyQuote(world, c.source, c.quote));
    if (real && review.fixed) return { ...review.fixed, check: 'fixed' as const };
    return { ...draft, check: real ? ('unchecked' as const) : ('passed' as const) };
  } catch (err) {
    console.warn('[showrunner] branch check failed:', (err as Error).message);
    return { ...draft, check: 'unchecked' as const };
  }
}

/** Same viewer, same choice: the same scene, so going back is free. */
const nodeId = (...key: string[]) =>
  createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 40);

/**
 * Open a branch at a story point, or continue one with a choice. `beforeWrite`
 * runs only when a new scene has to be written.
 */
export async function nextScene(opts: {
  universeId: string;
  uid: string;
  from: { startPoint?: string } | { nodeId: string; choice: string };
  beforeWrite: () => Promise<void>;
}): Promise<BranchNode> {
  const universeId = normalizeUniverseId(opts.universeId);
  const canon = await loadCanon(universeId);
  let path: BranchNode[] = [];
  let choice: string | null = null;
  if ('nodeId' in opts.from) {
    path = await loadPath(universeId, opts.uid, opts.from.nodeId);
    if (path.length >= MAX_DEPTH) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'This branch has reached its end.' });
    }
    choice = opts.from.choice.replace(/\s+/g, ' ').trim();
  }
  const now = canonAt(
    canon,
    path[0]?.startPoint.id ?? ('startPoint' in opts.from ? opts.from.startPoint : undefined)
  );
  if (!now) throw new TRPCError({ code: 'NOT_FOUND', message: 'Story point not found' });
  if (now.past.sources.length === 0) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'This universe has no written canon to branch from yet.',
    });
  }

  const parentId = path.at(-1)?.id ?? null;
  const id = nodeId(
    opts.uid,
    universeId,
    now.point.id,
    parentId ?? '',
    choice?.toLowerCase() ?? ''
  );
  const existing = (await branches().doc(id).get()).data() as BranchNode | undefined;
  if (existing) return existing;

  await opts.beforeWrite();
  const scene = await writeScene(now.past, path, choice, opts.uid);
  const node: BranchNode = {
    ...scene,
    // No choices means the end.
    choices: path.length + 1 >= MAX_DEPTH ? [] : scene.choices,
    id,
    universeId,
    uid: opts.uid,
    parentId,
    startPoint: now.point,
    depth: path.length,
    choice,
    createdAt: new Date().toISOString(),
  };
  // Two clicks at once: the first scene saved wins.
  return db.runTransaction(async (tx) => {
    const saved = await tx.get(branches().doc(id));
    if (saved.exists) return saved.data() as BranchNode;
    tx.set(branches().doc(id), node);
    return node;
  });
}

/** Everything a viewer has explored in a universe, oldest first. */
export async function listBranches(universeId: string, uid: string): Promise<BranchNode[]> {
  const snap = await branches()
    .where('uid', '==', uid)
    .where('universeId', '==', normalizeUniverseId(universeId))
    .limit(500)
    .get();
  return snap.docs
    .map((d) => d.data() as BranchNode)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
