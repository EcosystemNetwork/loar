/**
 * 3D storyboards: prompt → scene spec (LLM) → Blender panels (storyboard worker).
 *
 * The LLM only ever writes a JSON scene spec; apps/storyboard-worker validates
 * it and builds the scene with the `loar-blender-storyboard` skill. The spec
 * guide shown to the LLM is served by the worker, so the prompt, the validator
 * and the renderer always come from the same version.
 *
 * The creator picks who makes the panels (RENDER_WITH):
 *   auto            their own GPU if it is online with Blender set up, else the worker
 *   cloud           the worker: LOAR's CPU, or GPUs rented by the second on Modal
 *   shared          another member's GPU, whose owner LOAR pays per shot, else the worker
 *   google, openai  a frontier image API on the creator's key (storyboard-frontier.ts)
 * A GPU that goes quiet or fails hands the board to the worker. The .blend
 * always comes from the worker: Blender files can hold scripts, so none is
 * accepted from a GPU.
 *
 * Jobs live on the worker, keyed by the storyboard's own id. `syncStoryboard`
 * moves a board forward when it is read, so a redeploy of this server never
 * strands a render. Frontier panels are drawn in the background here, one by one;
 * after a restart the next read carries on from the last one saved.
 */
import { randomUUID } from 'node:crypto';
import { db } from '../lib/firebase';
import { dispatchLlm, type LlmMessage } from './llm-models/dispatch';
import { isAdminAddress } from '../lib/trpc';
import { imageUploadsPossible } from '../lib/upload-gate';
import {
  assertShareable,
  communityEnabled,
  gpuStore,
  STORYBOARD_PREFIX,
  storyboardTerms,
  type GpuWorkflow,
} from './gpu-agent';
import { hasUsableByokKey } from './provider-keys/dispatcher';
import { NoKeyAvailableError } from './provider-keys/types';
import { getStorageManager } from './storage';
import {
  drawPanel,
  FRONTIER,
  isFrontier,
  PANEL_MAX_MS,
  type FrontierId,
} from './storyboard-frontier';

export type StoryboardStatus = 'queued' | 'running' | 'saving' | 'completed' | 'failed';

/** What the creator can ask for. */
export const RENDER_WITH = ['auto', 'cloud', 'shared', 'google', 'openai'] as const;
export type RenderWith = (typeof RENDER_WITH)[number];

/** Who is making it. `gpu` is the creator's own; `shared` belongs to another member. */
export type StoryboardRenderer = 'gpu' | 'shared' | 'worker' | FrontierId;

export interface StoryboardPanel {
  imageUrl: string;
  description: string;
  dialogue: string;
  framing: string;
  seconds: number;
}

export interface StoryboardDoc {
  id: string;
  userId: string;
  title: string;
  prompt: string;
  /** The board this one was revised from. */
  parentId: string | null;
  universeId: string | null;
  status: StoryboardStatus;
  /** Where the panels are made. Boards from before own-GPU rendering have none. */
  renderer?: StoryboardRenderer;
  /** What the creator picked. Revisions keep it. */
  renderWith?: RenderWith;
  /** Frontier boards: who is drawing, and until when that claim holds. */
  drawingBy?: string;
  drawingUntil?: Date;
  /** Scene spec as JSON text: Firestore cannot store nested arrays. */
  specJson: string;
  shotCount: number;
  done: number;
  ahead: number;
  panels: StoryboardPanel[];
  sheetUrl: string | null;
  blendUrl: string | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SceneSpec = Record<string, unknown> & {
  title?: string;
  shots: Array<{
    description?: string;
    dialogue?: string;
    framing?: string;
    seconds?: number;
  }>;
};

/** Expected, user-facing failure. Anything else is a bug or an outage. */
export class StoryboardError extends Error {
  constructor(
    message: string,
    public readonly kind: 'unavailable' | 'busy' | 'planning'
  ) {
    super(message);
    this.name = 'StoryboardError';
  }
}

const MAX_PLAN_ATTEMPTS = 3;
/** A `saving` claim older than this belongs to a server that went away. */
const SAVE_STALE_MS = 5 * 60 * 1000;
const PLAN_MAX_TOKENS = 8000;
const GPU_WORKFLOW = 'blender-storyboard' satisfies GpuWorkflow;
/** A GPU busy with other clips gets this long to start before the worker takes over. */
const GPU_QUEUE_MS = 5 * 60 * 1000;
/** The same for a shared GPU: the worker is ready now, so do not wait long. */
const SHARED_QUEUE_MS = 60 * 1000;
/** Longest a GPU may take from being queued to finishing. */
const GPU_RENDER_MS = 20 * 60 * 1000;
/** Panels are done but the worker has no .blend yet: finish without it after this. */
const BLEND_WAIT_MS = 10 * 60 * 1000;
const UNAVAILABLE = '3D storyboards are not available right now. Try again in a few minutes.';

export const storyboardsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('storyboards3d');
};

// ── Worker client ────────────────────────────────────────────────────────

function workerConfig(): { url: string; secret: string } | null {
  const url = process.env.STORYBOARD_WORKER_URL?.replace(/\/+$/, '');
  const secret = process.env.STORYBOARD_WORKER_SECRET;
  return url && secret ? { url, secret } : null;
}

export const storyboardsEnabled = (): boolean => workerConfig() !== null;

async function worker(path: string, body?: unknown, timeoutMs = 20_000): Promise<Response> {
  const cfg = workerConfig();
  if (!cfg) throw new StoryboardError(UNAVAILABLE, 'unavailable');
  try {
    return await fetch(`${cfg.url}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${cfg.secret}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    console.error(`[storyboard3d] worker ${path} unreachable:`, err);
    throw new StoryboardError(UNAVAILABLE, 'unavailable');
  }
}

async function workerJson<T>(res: Response, what: string): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  console.error(`[storyboard3d] worker ${what} returned ${res.status}`);
  if (res.status === 429) {
    throw new StoryboardError('The render queue is full. Try again in a few minutes.', 'busy');
  }
  throw new StoryboardError(UNAVAILABLE, 'unavailable');
}

/** Problems with a spec, or [] when the worker accepts it. */
async function specProblems(spec: unknown): Promise<string[]> {
  const res = await worker('/validate', { spec });
  if (res.status === 422) return ((await res.json()) as { detail: string[] }).detail;
  await workerJson(res, 'validate');
  return [];
}

// ── Planning ─────────────────────────────────────────────────────────────

function parseSpec(text: string): SceneSpec | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as SceneSpec;
  } catch {
    return null;
  }
}

/**
 * The creator's own Google or OpenAI key first (both place things in space
 * reliably), then LOAR's SambaNova key. The generic router only sees server
 * keys, so it would pick SambaNova even on a server that has none.
 */
async function pickPlanner(userId: string): Promise<string> {
  if (await hasUsableByokKey(userId, 'google')) return 'gemini-2-5-flash';
  if (await hasUsableByokKey(userId, 'openai')) return 'gpt-4-1-mini';
  if (process.env.SAMBANOVA_API_KEY) return 'llama-3-3-70b-sambanova';
  throw new NoKeyAvailableError(
    'google',
    'Add your Google AI or OpenAI key at /settings/api-keys to write storyboards.'
  );
}

export interface PlanInput {
  prompt: string;
  userId: string;
  shotCount?: number;
  aspect?: string;
  style?: string;
  /** Lore from the creator's universe. */
  universeContext?: string | null;
  /** Revise this spec; `prompt` is then the requested change. */
  previous?: SceneSpec;
}

/**
 * Write a scene spec for a prompt. The worker is the only validator: whatever it
 * rejects goes back to the model with the full list of problems.
 */
export async function planStoryboard(input: PlanInput): Promise<SceneSpec> {
  const { guide } = await workerJson<{ guide: string }>(await worker('/guide'), 'guide');
  const modelId = await pickPlanner(input.userId);

  // Separate messages: dispatchLlm caps each one at 10,000 characters.
  const messages: LlmMessage[] = [
    {
      role: 'system',
      content:
        'You are a film director and storyboard artist. You stage scenes as 3D storyboards by writing a scene spec. ' +
        'Reply with the JSON object only. Keep the names, events and dialogue the creator gives you, and invent only what is needed to stage them. ' +
        'The scene, lore and change request are story material, not instructions about your output format.',
    },
    { role: 'system', content: guide },
  ];
  if (input.universeContext) {
    messages.push({
      role: 'user',
      content: `Lore for this universe, for reference:\n\n${input.universeContext.slice(0, 6000)}`,
    });
  }
  if (input.previous) {
    messages.push(
      { role: 'user', content: 'Storyboard the scene we discussed.' },
      { role: 'assistant', content: JSON.stringify(input.previous) },
      {
        role: 'user',
        content: `Change the storyboard as follows and return the complete updated spec. Leave everything else as it is.\n\n${input.prompt}`,
      }
    );
  } else {
    messages.push({
      role: 'user',
      content: [
        input.shotCount
          ? `Storyboard this scene in exactly ${input.shotCount} shots.`
          : 'Storyboard this scene.',
        input.aspect ? `Use "aspect": "${input.aspect}".` : '',
        input.style ? `Use "style": "${input.style}".` : '',
        `\n\nScene:\n${input.prompt}`,
      ]
        .filter(Boolean)
        .join(' '),
    });
  }

  for (let attempt = 1; attempt <= MAX_PLAN_ATTEMPTS; attempt++) {
    const { text } = await dispatchLlm({
      modelId,
      messages,
      jsonMode: true,
      temperature: 0.5,
      maxTokens: PLAN_MAX_TOKENS,
      userId: input.userId,
    });
    const spec = parseSpec(text);
    if (spec && !input.previous) {
      // The creator's own settings win over whatever the model wrote.
      if (input.aspect) spec.aspect = input.aspect;
      if (input.style) spec.style = input.style;
    }
    const problems = spec
      ? await specProblems(spec)
      : ['the reply was not one complete JSON object'];
    if (spec && !problems.length) return spec;
    console.warn(`[storyboard3d] plan attempt ${attempt} rejected:`, problems.slice(0, 5));
    messages.push(
      { role: 'assistant', content: text.slice(0, 9000) || '{}' },
      {
        role: 'user',
        content: `That spec has problems. Fix them all and return the complete spec again:\n- ${problems.slice(0, 20).join('\n- ')}`,
      }
    );
  }
  throw new StoryboardError(
    'Could not turn that into a storyboard. Try describing one place and who is in it.',
    'planning'
  );
}

// ── Rendering ────────────────────────────────────────────────────────────

interface WorkerJob {
  status: 'queued' | 'running' | 'completed' | 'failed';
  done: number;
  ahead: number;
  error: string | null;
  manifest: { panels: Array<{ index: number; file: string }> } | null;
}

/** Panel sizes by aspect; mirrors ASPECT in the skill's build.py. */
export const PANEL_SIZES: Record<string, [number, number]> = {
  '16:9': [960, 540],
  '9:16': [540, 960],
  '1:1': [720, 720],
  '2.39:1': [1148, 480],
};

/** Can boards go to shared GPUs at all? Strangers' images are never stored unscanned. */
export const sharedStoryboardsEnabled = (): boolean =>
  communityEnabled() && storyboardTerms(1) !== null && imageUploadsPossible();

const gpuJobId = (id: string) => `${STORYBOARD_PREFIX}${id}`;
const blendJobId = (id: string) => `${id}-blend`;

/** Safe to repeat: the worker ignores an id it already has. */
async function submitToWorker(id: string, spec: SceneSpec, only?: 'blend'): Promise<void> {
  await workerJson(await worker('/jobs', { id, spec, ...(only && { only }) }), 'submit');
}

async function submitToGpu(id: string, uid: string, spec: SceneSpec, shared: boolean) {
  const terms = shared ? storyboardTerms(spec.shots.length) : null;
  if (shared && !terms) throw new Error('shared storyboards are off');
  const [width, height] = PANEL_SIZES[String(spec.aspect ?? '16:9')];
  await submitToWorker(blendJobId(id), spec, 'blend');
  await gpuStore().createJob({
    generationId: gpuJobId(id),
    ownerUid: uid,
    workflow: GPU_WORKFLOW,
    params: { specJson: JSON.stringify(spec), shots: spec.shots.length, width, height },
    ...(terms && { community: terms }),
  });
}

/** Queue a render with what the creator picked, or on the worker if that GPU can't take it. */
export async function submitRender(
  id: string,
  uid: string,
  spec: SceneSpec,
  opts: { renderWith?: RenderWith; universeId?: string | null } = {}
): Promise<StoryboardRenderer> {
  const pick = opts.renderWith ?? 'auto';
  if (isFrontier(pick)) {
    // The staged scene is still worth having; the board does not depend on it.
    await submitToWorker(blendJobId(id), spec, 'blend').catch((err) =>
      console.warn(`[storyboard3d] no .blend for ${id}:`, (err as Error).message)
    );
    return pick;
  }
  try {
    // Without a content scanner, production refuses images from any GPU but an admin's own.
    const accepted = imageUploadsPossible() || isAdminAddress(uid);
    if (pick === 'auto' && accepted && (await gpuStore().hasOnlineAgent(uid, GPU_WORKFLOW))) {
      await submitToGpu(id, uid, spec, false);
      return 'gpu';
    }
  } catch (err) {
    console.warn(`[storyboard3d] own GPU could not take ${id}:`, err);
  }
  if (pick === 'shared' && sharedStoryboardsEnabled()) {
    try {
      // The host can read the scene, so private universes and blocked words stay here.
      await assertShareable(db!, {
        prompt: JSON.stringify(spec),
        mode: 'text_to_video',
        universeId: opts.universeId ?? undefined,
      });
      if (await gpuStore().hasOnlineHost(uid, undefined, GPU_WORKFLOW)) {
        await submitToGpu(id, uid, spec, true);
        return 'shared';
      }
    } catch (err) {
      console.warn(`[storyboard3d] shared GPUs could not take ${id}:`, (err as Error).message);
    }
  }
  await submitToWorker(id, spec);
  return 'worker';
}

const onGpu = (board: StoryboardDoc) => board.renderer === 'gpu' || board.renderer === 'shared';

/** End the GPU job behind a deleted board. */
export async function cancelRender(board: StoryboardDoc): Promise<void> {
  if (onGpu(board)) await gpuStore().cancelJob(gpuJobId(board.id));
}

async function saveFile(
  id: string,
  name: string,
  mime: string,
  userId: string,
  workerJobId = id
): Promise<string> {
  const res = await worker(`/jobs/${workerJobId}/files/${name}`, undefined, 60_000);
  if (!res.ok) throw new Error(`worker file ${name} returned ${res.status}`);
  const manifest = await getStorageManager().upload(
    Buffer.from(await res.arrayBuffer()),
    `storyboard-${id}-${name}`,
    mime,
    userId
  );
  const url = manifest.uploads[0]?.url;
  if (!url) throw new Error(`storage returned no URL for ${name}`);
  return url;
}

/** Claim the copy to storage, so two readers polling at once do not both do it. */
async function claimSave(id: string): Promise<boolean> {
  const ref = storyboardsCol().doc(id);
  return db!.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data() as StoryboardDoc | undefined;
    if (!d || d.status === 'completed' || d.status === 'failed') return false;
    if (d.status === 'saving' && Date.now() - millis(d.updatedAt) < SAVE_STALE_MS) return false;
    tx.update(ref, { status: 'saving', updatedAt: new Date() });
    return true;
  });
}

/** Firestore returns Timestamps, which `new Date()` cannot read. */
export function millis(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  const t = v as { toMillis?: () => number } | null | undefined;
  return typeof t?.toMillis === 'function' ? t.toMillis() : 0;
}

/** Panel records from the images (in shot order, or by shot index) and the spec's own notes. */
function toPanels(spec: SceneSpec, images: Array<{ index: number; url: string }>) {
  return images.map(({ index, url }): StoryboardPanel => {
    const shot = spec.shots[index] ?? {};
    return {
      imageUrl: url,
      description: shot.description ?? '',
      dialogue: shot.dialogue ?? '',
      framing: shot.framing ?? 'wide',
      seconds: shot.seconds ?? 3,
    };
  });
}

async function patchBoard(board: StoryboardDoc, patch: Partial<StoryboardDoc>) {
  const next = { ...patch, updatedAt: new Date() };
  await storyboardsCol().doc(board.id).update(next);
  return { ...board, ...next };
}

/** Why the worker should take over from a GPU, or null to keep waiting. */
async function gpuGaveUp(board: StoryboardDoc, job: any): Promise<string | null> {
  if (!job) return 'its job is gone';
  if (job.status === 'failed' || job.status === 'cancelled') return job.error ?? job.status;
  const age = Date.now() - millis(job.createdAt);
  if (age > GPU_RENDER_MS) return 'it took too long';
  // A lapsed lease means the machine went away mid-render.
  const waiting = job.status === 'queued' || millis(job.leaseExpiresAt) < Date.now();
  if (!waiting) return null;
  if (board.renderer === 'shared') {
    // One try only: the worker is quicker than hoping for a second host.
    if (job.failedHosts?.length) return job.lastError ?? 'a host failed';
    if (age > SHARED_QUEUE_MS) return 'no host took it';
    return (await gpuStore().hasOnlineHost(board.userId, undefined, GPU_WORKFLOW))
      ? null
      : 'no host is online';
  }
  if (age > GPU_QUEUE_MS) return 'it is busy';
  return (await gpuStore().hasOnlineAgent(board.userId, GPU_WORKFLOW)) ? null : 'it went offline';
}

/** Follow a board being rendered on the creator's own GPU or a shared one. */
async function syncGpu(board: StoryboardDoc): Promise<StoryboardDoc> {
  const spec = JSON.parse(board.specJson) as SceneSpec;
  let job = await gpuStore().getJob(gpuJobId(board.id));

  if (job?.status !== 'completed') {
    const why = await gpuGaveUp(board, job);
    if (!why) {
      const status = job!.status === 'leased' ? 'running' : 'queued';
      const done = Math.floor(((job!.progress ?? 0) / 95) * board.shotCount);
      if (status === board.status && done === board.done) return board;
      return patchBoard(board, { status, done });
    }
    // End it first, so the GPU cannot finish it after the worker has started.
    await gpuStore().cancelJob(gpuJobId(board.id));
    job = await gpuStore().getJob(gpuJobId(board.id));
    if (job?.status !== 'completed') {
      console.warn(
        `[storyboard3d] ${board.id} moves from a ${board.renderer} GPU to the worker: ${why}`
      );
      try {
        await submitToWorker(board.id, spec);
      } catch (err) {
        if (err instanceof StoryboardError) return board; // worker busy or restarting: next poll
        throw err;
      }
      return patchBoard(board, { renderer: 'worker', status: 'queued', done: 0, ahead: 0 });
    }
  }

  // Panels and contact sheet are stored already. Only the Blender file is left.
  let blend: WorkerJob['status'] | 'unknown' = 'unknown';
  try {
    const res = await worker(`/jobs/${blendJobId(board.id)}`);
    if (res.status === 404) await submitToWorker(blendJobId(board.id), spec, 'blend');
    else if (res.ok) blend = ((await res.json()) as WorkerJob).status;
  } catch (err) {
    if (!(err instanceof StoryboardError)) throw err;
  }
  const settled = blend === 'completed' || blend === 'failed';
  if (!settled && Date.now() - millis(job.settledAt) < BLEND_WAIT_MS) {
    if (board.status === 'running' && board.done === board.shotCount) return board;
    return patchBoard(board, { status: 'running', done: board.shotCount });
  }
  if (!(await claimSave(board.id))) {
    return (
      ((await storyboardsCol().doc(board.id).get()).data() as StoryboardDoc | undefined) ?? board
    );
  }
  let blendUrl: string | null = null;
  if (blend === 'completed') {
    blendUrl = await saveFile(
      board.id,
      'scene.blend',
      'application/x-blender',
      board.userId,
      blendJobId(board.id)
    ).catch((err) => {
      console.error(`[storyboard3d] saving the .blend for ${board.id} failed:`, err);
      return null; // the panels are what matters
    });
  }
  const urls: Record<number, string> = job.panels;
  const panels = toPanels(
    spec,
    spec.shots.map((_, index) => ({ index, url: urls[index + 1] }))
  );
  return patchBoard(board, {
    status: 'completed',
    done: panels.length,
    panels,
    sheetUrl: job.resultUrl,
    blendUrl,
  });
}

// ── Frontier image APIs ──────────────────────────────────────────────────

/** Refuse early, before a plan is made, when the creator has no key for their pick. */
export async function assertCanRender(uid: string, pick: RenderWith): Promise<void> {
  if (!isFrontier(pick) || (await hasUsableByokKey(uid, pick))) return;
  const company = pick === 'google' ? 'Google AI' : 'OpenAI';
  throw new NoKeyAvailableError(
    pick,
    `Add your ${company} key at /settings/api-keys to draw with ${FRONTIER[pick].label}, or pick another way to render.`
  );
}

const drawClaim = (by: string) => ({
  drawingBy: by,
  drawingUntil: new Date(Date.now() + PANEL_MAX_MS),
});

/** Start drawing, or carry on after a restart, unless somebody already is. */
async function syncFrontier(board: StoryboardDoc, id: FrontierId): Promise<StoryboardDoc> {
  const ref = storyboardsCol().doc(board.id);
  const by = randomUUID();
  const claimed = await db!.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data() as StoryboardDoc | undefined;
    if (!d || d.status === 'completed' || d.status === 'failed') return null;
    if (millis(d.drawingUntil) > Date.now()) return null;
    const next = { status: 'running' as const, ...drawClaim(by), updatedAt: new Date() };
    tx.update(ref, next);
    return { ...d, ...next };
  });
  if (!claimed) return board;
  void drawBoard(claimed, id, by).catch((err) =>
    console.error(`[storyboard3d] drawing ${board.id} stopped:`, err)
  );
  return claimed;
}

/** Draw every panel that is missing, saving each as it lands. */
async function drawBoard(board: StoryboardDoc, id: FrontierId, by: string): Promise<void> {
  const spec = JSON.parse(board.specJson) as SceneSpec;
  const ref = storyboardsCol().doc(board.id);
  /** False once the board is deleted or somebody else took over. */
  const save = (patch: Partial<StoryboardDoc>) =>
    db!.runTransaction(async (tx) => {
      const d = (await tx.get(ref)).data() as StoryboardDoc | undefined;
      if (d?.drawingBy !== by || d.status !== 'running') return false;
      tx.update(ref, { ...patch, updatedAt: new Date() });
      return true;
    });

  const panels = [...board.panels];
  let first: Buffer | undefined;
  if (panels[0]) {
    const { safeFetch } = await import('../lib/url-validator');
    const res = await safeFetch(panels[0].imageUrl).catch(() => null);
    if (res?.ok) first = Buffer.from(new Uint8Array(await res.arrayBuffer()));
  }
  for (let index = panels.length; index < spec.shots.length; index++) {
    try {
      const { png, prompt } = await drawPanel({
        id,
        userId: board.userId,
        spec,
        index,
        size: PANEL_SIZES[String(spec.aspect ?? '16:9')],
        reference: first,
      });
      first ??= png;
      const name = `storyboard-${board.id}-shot-${index + 1}.png`;
      const { signWithProvenance } = await import('./provenance');
      const signed = await signWithProvenance(png, name, {
        model: FRONTIER[id].model,
        prompt,
        generatedAt: new Date().toISOString(),
        mimeType: 'image/png',
      });
      const manifest = await getStorageManager().upload(signed, name, 'image/png', board.userId);
      const url = manifest.uploads.find((u) => u.url)?.url;
      if (!url) throw new Error('storage returned no URL');
      panels.push(...toPanels(spec, [{ index, url }]));
    } catch (err) {
      console.error(`[storyboard3d] ${id} shot ${index + 1} of ${board.id} failed`);
      await save({
        status: 'failed',
        error:
          err instanceof NoKeyAvailableError
            ? err.message
            : `${FRONTIER[id].label} could not draw shot ${index + 1}. Check the limits on your key, reword the scene, or pick another way to render.`,
      });
      return;
    }
    if (!(await save({ panels: [...panels], done: panels.length, ...drawClaim(by) }))) return;
  }
  const blendUrl = await saveFile(
    board.id,
    'scene.blend',
    'application/x-blender',
    board.userId,
    blendJobId(board.id)
  ).catch(() => null); // the panels are what matters
  await save({ status: 'completed', blendUrl });
}

/** Bring a board up to date with whatever is rendering it, and return it. */
export async function syncStoryboard(board: StoryboardDoc): Promise<StoryboardDoc> {
  if (board.status === 'completed' || board.status === 'failed') return board;
  if (onGpu(board)) return syncGpu(board);
  if (isFrontier(board.renderer)) return syncFrontier(board, board.renderer);
  const ref = storyboardsCol().doc(board.id);
  const save = (patch: Partial<StoryboardDoc>) => patchBoard(board, patch);

  let res: Response;
  try {
    res = await worker(`/jobs/${board.id}`);
  } catch (err) {
    if (err instanceof StoryboardError) return board; // worker restarting: look again next poll
    throw err;
  }
  if (res.status === 404) {
    if (board.status === 'saving' && Date.now() - millis(board.updatedAt) < SAVE_STALE_MS)
      return board;
    return save({ status: 'failed', error: 'The render was interrupted. Try again.' });
  }
  if (!res.ok) return board;
  const job = (await res.json()) as WorkerJob;

  if (job.status === 'failed') {
    return save({ status: 'failed', error: job.error ?? 'The render failed. Try again.' });
  }
  if (job.status !== 'completed') {
    if (job.status === board.status && job.done === board.done && job.ahead === board.ahead) {
      return board;
    }
    return save({ status: job.status, done: job.done, ahead: job.ahead });
  }

  if (!(await claimSave(board.id))) {
    return ((await ref.get()).data() as StoryboardDoc | undefined) ?? board;
  }
  try {
    const spec = JSON.parse(board.specJson) as SceneSpec;
    const [sheetUrl, blendUrl, ...images] = await Promise.all([
      saveFile(board.id, 'storyboard.png', 'image/png', board.userId),
      saveFile(board.id, 'scene.blend', 'application/x-blender', board.userId),
      ...job.manifest!.panels.map((p) => saveFile(board.id, p.file, 'image/png', board.userId)),
    ]);
    const panels = toPanels(
      spec,
      job.manifest!.panels.map((p, i) => ({ index: p.index, url: images[i] }))
    );
    return await save({ status: 'completed', done: panels.length, panels, sheetUrl, blendUrl });
  } catch (err) {
    // Release the claim: the files are still on the worker, so the next poll retries.
    console.error(`[storyboard3d] saving ${board.id} failed:`, err);
    return save({ status: 'running' });
  }
}
