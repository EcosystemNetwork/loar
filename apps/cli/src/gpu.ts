/**
 * `loar gpu` — render your own LOAR clips on your own GPU.
 *
 * Dials out only: claims a job over HTTPS, runs it on the local ComfyUI, and
 * uploads the result. No ports are opened. See docs/own-gpu.md.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FAST_LORA,
  FAST_NODES,
  FAST_WORKFLOW,
  MODEL_FILES,
  REQUIRED_NODES,
  WORKFLOWS,
} from './gpu-workflows.js';
import { forgetClip, type SavedClip } from './gpu-cleanup.js';
import type { Workflow } from './gpu-workflows.js';
import {
  buildModelGraph,
  fpsOf,
  kindOf,
  LOADERS,
  modelById,
  MODELS,
  OUTPUT,
  type GpuModel,
  type ModelParams,
} from './gpu-models.js';
import {
  blenderReady,
  renderStoryboard,
  type StoryboardParams,
  BLENDER_WORKFLOW,
  blenderCard,
} from './gpu-blender.js';
import {
  answerTexts,
  keepTextModel,
  textReady,
  type TextModel,
  type TextParams,
} from './gpu-text.js';
import { synthesize, voiceReady, type VoiceEngine, type VoiceParams } from './gpu-voice.js';

const HEARTBEAT_MS = 20_000;
const IDLE_MS = 5_000;
/** While the text model is loaded: someone is talking to a character, and waits. */
const TALKING_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;
const COMFY_POLL_MS = 2_000;
const RENDER_TIMEOUT_MS = 90 * 60_000;
const UPLOAD_ATTEMPTS = 4;
const VERSION = '0.1.0';

export interface GpuConfig {
  agentId: string;
  token: string;
  serverUrl: string;
}

interface Job {
  id: string;
  leaseId: string;
  workflow: string;
  params: ModelParams;
  hasImage: boolean;
  /** Someone else's clip, rendered for pay. */
  shared?: boolean;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}
/** The job was cancelled or given to another run: drop it, report nothing. */
class JobLostError extends Error {}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** The token and prompts must not cross the network in clear text. */
export function assertSecureServer(serverUrl: string): void {
  const u = new URL(serverUrl);
  if (u.protocol === 'https:') return;
  if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return;
  throw new Error(`Refusing to use ${serverUrl}: GPU agents need https.`);
}

async function loarFetch(
  cfg: { serverUrl: string; token?: string },
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const res = await fetch(`${cfg.serverUrl}/api/gpu${path}`, {
    ...init,
    redirect: 'error',
    signal: init.signal ?? AbortSignal.timeout(60_000),
    headers: {
      ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
      ...(init.headers as Record<string, string>),
    },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new HttpError(res.status, body?.error ?? `LOAR returned ${res.status}`);
  }
  return res;
}

export interface HostInfo {
  enabled: boolean;
  status: 'requested' | 'approved' | 'suspended' | null;
  shared: boolean;
  idle: string | null;
  earnings: {
    clips: number;
    waiting: number;
    ready: number;
    disputed: number;
    paid: number;
    hourly: number;
  };
}

/** Sharing status and earnings (micro-dollars) for this machine's owner. */
export async function hostInfo(cfg: GpuConfig): Promise<HostInfo> {
  assertSecureServer(cfg.serverUrl);
  return (await (await loarFetch(cfg, '/host')).json()) as HostInfo;
}

const IDLE_TEXT: Record<string, string> = {
  busy: 'ComfyUI is busy with your own work',
  failing: 'paused after repeated failures; turn sharing on again in My GPU',
  hours: 'outside your sharing hours',
  'daily-limit': 'daily limit reached',
};

function sharingText(h: HostInfo): string {
  if (h.status === null) return 'not joined; ask to join in My GPU';
  if (h.status !== 'approved') return h.status;
  if (!h.enabled) return 'the trial is switched off';
  if (!h.shared) return 'off for this GPU';
  return h.idle ? `on, but waiting: ${IDLE_TEXT[h.idle] ?? h.idle}` : 'on';
}

export function describeHost(h: HostInfo): string {
  const usd = (micros: number) =>
    `$${(micros / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  const e = h.earnings;
  return [
    `Sharing:       ${sharingText(h)}`,
    `Shared clips:  ${e.clips}`,
    `In 7-day hold: ${usd(e.waiting)}`,
    `Ready to pay:  ${usd(e.ready)}`,
    `Paid:          ${usd(e.paid)}`,
    ...(e.hourly ? [`While working: ${usd(e.hourly)} an hour, before electricity`] : []),
  ].join('\n');
}

const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

const CONNECT_POLL_MS = 3_000;

/** Open the owner's browser. Best effort: the link is always printed too. */
export function openBrowser(url: string): void {
  // No shell, and nothing but a web link: the URL comes from the server.
  if (!/^https?:$/.test(new URL(url).protocol)) return;
  const [cmd, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

/** Ask the owner to allow this machine in their browser, and wait for the answer. */
export async function connectGpu(
  serverUrl: string,
  opts: {
    name?: string;
    log: (s: string) => void;
    signal: AbortSignal;
    open?: (url: string) => void;
    pollMs?: number;
  }
): Promise<GpuConfig> {
  assertSecureServer(serverUrl);
  const { log, signal, open = openBrowser, pollMs = CONNECT_POLL_MS } = opts;
  const started = (await (
    await loarFetch(
      { serverUrl },
      '/connect',
      post({ name: (opts.name ?? hostname()).slice(0, 60) })
    )
  ).json()) as { deviceCode: string; userCode: string; url: string; expiresAt: string };
  log(`Open this link and click Allow to connect this GPU:\n`);
  log(`  ${started.url}\n`);
  log(`Check that the page shows this code: ${started.userCode}`);
  open(started.url);

  const giveUpAt = new Date(started.expiresAt).getTime();
  while (Date.now() < giveUpAt) {
    await sleep(pollMs, signal);
    if (signal.aborted) throw new Error('Stopped before the GPU was connected.');
    let res: { status: string; agentId?: string; token?: string };
    try {
      res = (await (
        await loarFetch({ serverUrl }, '/connect/poll', post({ deviceCode: started.deviceCode }))
      ).json()) as typeof res;
    } catch (err) {
      // Ride out a dropped connection or a restart; a 4xx will not get better.
      if (err instanceof HttpError && err.status < 500 && err.status !== 429) throw err;
      continue;
    }
    if (res.status === 'approved' && res.agentId && res.token) {
      return { agentId: res.agentId, token: res.token, serverUrl };
    }
    if (res.status === 'denied') throw new Error('The request was refused in the browser.');
    if (res.status === 'expired') break;
  }
  throw new Error('The link expired. Connect again to get a new one.');
}

// ── ComfyUI ────────────────────────────────────────────────────────────

export interface ComfyInfo {
  gpuName: string | null;
  vramMb: number | null;
  /** Older Wan ids, plus every catalog model whose files and nodes are all here. */
  workflows: string[];
  missing: string[];
  /** What stops this machine taking shared clips; own clips still work. */
  missingForSharing: string[];
}

export async function inspectComfy(comfyUrl: string): Promise<ComfyInfo> {
  const get = async (path: string) => {
    let res: Response;
    try {
      res = await fetch(`${comfyUrl}${path}`, { signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new Error(`ComfyUI is not reachable at ${comfyUrl}. Start it, then try again.`);
    }
    if (!res.ok) throw new Error(`ComfyUI ${path} returned ${res.status}`);
    return (await res.json()) as any;
  };

  const stats = await get('/system_stats');
  const device = stats?.devices?.[0];
  // Several models share loaders, so ask ComfyUI about each node once.
  const seen = new Map<string, Promise<any>>();
  const nodeInfo = (node: string) => {
    if (!seen.has(node)) seen.set(node, get(`/object_info/${node}`));
    return seen.get(node)!;
  };
  const lacksFile = async (node: string, input: string, file: string) => {
    const info = await nodeInfo(node);
    const spec = info?.[node]?.input?.required?.[input];
    // Older ComfyUI lists choices first; newer ones use ["COMBO", { options }].
    const choices = Array.isArray(spec?.[0]) ? spec[0] : (spec?.[1]?.options ?? []);
    return choices.includes(file) ? [] : [`model file ${file}`];
  };
  const lacksNode = async (node: string) =>
    (await nodeInfo(node))?.[node] ? [] : [`node ${node} (update ComfyUI)`];
  const ready = async (m: GpuModel) => {
    if (m.engine === 'blender') return blenderReady();
    if (m.engine === 'llama') return textReady();
    if (m.engine) return voiceReady(m.engine);
    for (const f of m.files) {
      const { node, input } = LOADERS[f.folder];
      if ((await lacksFile(node, input, f.name)).length) return false;
    }
    for (const node of m.nodes) if ((await lacksNode(node)).length) return false;
    return true;
  };

  const missing: string[] = [];
  for (const [node, { input, file }] of Object.entries(MODEL_FILES)) {
    missing.push(...(await lacksFile(node, input, file)));
  }
  for (const node of REQUIRED_NODES) missing.push(...(await lacksNode(node)));
  const missingForSharing = await lacksFile(FAST_LORA.node, FAST_LORA.input, FAST_LORA.file);
  for (const node of FAST_NODES) missingForSharing.push(...(await lacksNode(node)));
  return {
    gpuName: device?.name ? String(device.name).slice(0, 120) : null,
    vramMb: device?.vram_total ? Math.round(device.vram_total / 1024 ** 2) : null,
    workflows: [
      ...(missing.length
        ? []
        : WORKFLOWS.filter((w: Workflow) => w !== FAST_WORKFLOW || !missingForSharing.length)),
      ...(await extraModels(ready)),
    ],
    missing,
    missingForSharing,
  };
}

/** One log line: what is being made, and how big. */
export function describeJob(job: Pick<Job, 'id' | 'workflow' | 'params'>): string {
  const id = job.id.slice(0, 8);
  const p = job.params as unknown as Record<string, unknown>;
  const kind = kindOf(job.workflow);
  if (kind === 'music') return `song ${id}: ${job.workflow}, ${p.seconds}s`;
  if (kind === 'voice') return `voice ${id}: ${job.workflow}, ${String(p.text ?? '').length} chars`;
  if (kind === 'storyboard')
    return `storyboard ${job.id.split('_').pop()!.slice(0, 8)}: ${p.shots} shots`;
  if (kind === 'text')
    return `text ${job.id.split('_').pop()!.slice(0, 8)}: ${job.workflow}, ${(p.requests as unknown[]).length} to answer`;
  const size = `${p.width}x${p.height}`;
  if (kind === 'image')
    return `image ${id}: ${job.workflow}, ${size}${p.upscale ? ' then 4x' : ''}`;
  return `clip ${id}: ${size}, ${(Number(p.length) / fpsOf(job.workflow)).toFixed(1)}s`;
}

/** Catalog models beyond the Wan ones, each reported only when it can run. */
async function extraModels(ready: (m: GpuModel) => Promise<boolean>): Promise<string[]> {
  const ids: string[] = [];
  for (const m of MODELS as readonly GpuModel[]) {
    if ((WORKFLOWS as readonly string[]).includes(m.id)) continue;
    if (await ready(m)) ids.push(m.id);
  }
  return ids;
}

/** Stop only our own prompt. A bare /interrupt would kill the user's render. */
async function stopPrompt(comfyUrl: string, promptId: string): Promise<void> {
  const json = (body: unknown): RequestInit => ({
    ...post(body),
    signal: AbortSignal.timeout(5_000),
  });
  await Promise.allSettled([
    fetch(`${comfyUrl}/queue`, json({ delete: [promptId] })),
    fetch(`${comfyUrl}/interrupt`, json({ prompt_id: promptId })),
  ]);
}

function comfyError(status: any): string {
  const msg = (status?.messages ?? []).find((m: any) => m?.[0] === 'execution_error')?.[1];
  return msg?.exception_message
    ? `${msg.node_type ?? 'ComfyUI'}: ${String(msg.exception_message).trim()}`
    : 'ComfyUI failed to run the workflow';
}

/**
 * Report sampler progress from ComfyUI's socket. Best effort: Node 20 has no
 * built-in WebSocket, and a render must not depend on this.
 */
function watchProgress(comfyUrl: string, clientId: string, onProgress: (pct: number) => void) {
  const Socket = (globalThis as any).WebSocket;
  if (!Socket) return () => {};
  const ws = new Socket(`${comfyUrl.replace(/^http/, 'ws')}/ws?clientId=${clientId}`);
  ws.addEventListener('error', () => {});
  ws.addEventListener('message', (e: { data: unknown }) => {
    if (typeof e.data !== 'string') return; // binary frames are previews
    try {
      const { type, data } = JSON.parse(e.data);
      // The sampler is node 3 in Wan graphs and "sampler" in catalog ones;
      // decoding and saving are the last few percent.
      const sampler = String(data.node) === '3' || data.node === 'sampler';
      if (type === 'progress' && sampler && data.max > 0) {
        onProgress(Math.min(95, Math.round((data.value / data.max) * 95)));
      }
    } catch {
      // ignore anything we can't read
    }
  });
  return () => ws.close();
}

/** Work queued in ComfyUI by someone other than us: this machine is in use. */
async function comfyBusy(comfyUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${comfyUrl}/queue`, { signal: AbortSignal.timeout(5_000) });
    const q = (await res.json()) as { queue_running?: unknown[]; queue_pending?: unknown[] };
    return Boolean(q.queue_running?.length || q.queue_pending?.length);
  } catch {
    return false; // the render itself reports a ComfyUI that is really down
  }
}

async function render(
  comfyUrl: string,
  graph: unknown,
  clientId: string,
  signal: AbortSignal,
  /** Filled in as we go, so a render that fails can still be cleaned up. */
  saved: Partial<SavedClip>,
  ext: string = OUTPUT.video.ext
): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(`${comfyUrl}/prompt`, post({ prompt: graph, client_id: clientId }));
  if (!res.ok) {
    throw new Error(`ComfyUI rejected the workflow: ${(await res.text()).slice(0, 500)}`);
  }
  const { prompt_id: promptId } = (await res.json()) as { prompt_id: string };
  saved.promptId = promptId;

  const giveUpAt = Date.now() + RENDER_TIMEOUT_MS;
  let misses = 0;
  while (Date.now() < giveUpAt) {
    await sleep(COMFY_POLL_MS, signal);
    if (signal.aborted) {
      await stopPrompt(comfyUrl, promptId);
      throw new JobLostError();
    }
    let entry: any;
    try {
      const h = await fetch(`${comfyUrl}/history/${promptId}`, {
        signal: AbortSignal.timeout(15_000),
      });
      entry = ((await h.json()) as any)[promptId];
      misses = 0;
    } catch {
      if (++misses >= 15) throw new Error('ComfyUI stopped responding during the render');
      continue;
    }
    if (entry?.status?.status_str === 'error') throw new Error(comfyError(entry.status));
    if (!entry?.status?.completed) continue;

    const files = Object.values(entry.outputs ?? {}).flatMap((o: any) => [
      ...(o.images ?? []),
      ...(o.videos ?? []),
      ...(o.gifs ?? []),
      ...(o.audio ?? []),
    ]);
    const file = files.find((f: any) => String(f?.filename).toLowerCase().endsWith(ext));
    if (!file) throw new Error(`ComfyUI finished but saved no ${ext} file`);
    saved.file = file;
    const q = new URLSearchParams({
      filename: file.filename,
      subfolder: file.subfolder ?? '',
      type: file.type ?? 'output',
    });
    const out = await fetch(`${comfyUrl}/view?${q}`);
    if (!out.ok) throw new Error(`Could not read the clip from ComfyUI (${out.status})`);
    return new Uint8Array(await out.arrayBuffer());
  }
  await stopPrompt(comfyUrl, promptId);
  throw new Error('Render took longer than 90 minutes');
}

// ── Jobs ───────────────────────────────────────────────────────────────

async function upload(
  cfg: GpuConfig,
  job: Job,
  clip: Uint8Array<ArrayBuffer>,
  renderMs: number,
  path = 'result'
) {
  const { mime } = OUTPUT[kindOf(job.workflow)];
  for (let attempt = 1; ; attempt++) {
    try {
      await loarFetch(cfg, `/jobs/${job.id}/${path}`, {
        method: 'PUT',
        signal: AbortSignal.timeout(10 * 60_000),
        headers: {
          'content-type': mime,
          'x-loar-lease': job.leaseId,
          'x-loar-render-ms': String(renderMs),
        },
        body: clip,
      });
      return;
    } catch (err) {
      const retryable = !(err instanceof HttpError) || err.status >= 500 || err.status === 429;
      if (!retryable || attempt >= UPLOAD_ATTEMPTS) throw err;
      await sleep(attempt * 5_000);
    }
  }
}

/** A voice job: Kokoro or Chatterbox in its own Python, never ComfyUI. */
async function speak(
  cfg: GpuConfig,
  job: Job,
  engine: VoiceEngine,
  signal: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  const dir = await mkdtemp(join(tmpdir(), 'loar-voice-'));
  try {
    let reference: string | undefined;
    if (job.hasImage) {
      // The voice sample, fetched by the server: the agent never follows a URL itself.
      const res = await loarFetch(cfg, `/jobs/${job.id}/image`, {
        headers: { 'x-loar-lease': job.leaseId },
      });
      reference = join(dir, 'reference.audio');
      await writeFile(reference, new Uint8Array(await res.arrayBuffer()));
    }
    const out = join(dir, 'voice.mp3');
    await synthesize(engine, job.params as VoiceParams, out, { reference, signal }).catch((err) => {
      if (signal.aborted) throw new JobLostError();
      throw err;
    });
    return new Uint8Array(await readFile(out));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Ask ComfyUI to give back its video memory. Its models reload on the next clip. */
async function freeComfy(comfyUrl: string): Promise<void> {
  if (await comfyBusy(comfyUrl)) return;
  await fetch(`${comfyUrl}/free`, {
    ...post({ unload_models: true, free_memory: true }),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {});
}

/** A storyboard job: Blender in its own Python. Uploads each panel, then the contact sheet. */
async function storyboard(
  cfg: GpuConfig,
  comfyUrl: string,
  job: Job,
  signal: AbortSignal,
  onProgress: (pct: number) => void,
  log: (s: string) => void
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'loar-blender-'));
  const params = job.params as StoryboardParams;
  try {
    await freeComfy(comfyUrl);
    const started = Date.now();
    const { panels, sheet } = await renderStoryboard(params, dir, {
      signal,
      onPanel: (done) => onProgress(Math.min(95, Math.round((done / params.shots) * 95))),
    });
    const renderMs = Date.now() - started;
    log(`rendered in ${Math.round(renderMs / 1000)}s, uploading`);
    for (const [i, file] of panels.entries()) {
      if (signal.aborted) throw new JobLostError();
      await upload(cfg, job, new Uint8Array(await readFile(file)), renderMs, `panels/${i + 1}`);
    }
    await upload(cfg, job, new Uint8Array(await readFile(sheet)), renderMs);
  } catch (err) {
    if (signal.aborted) throw new JobLostError();
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A text job: a small language model in llama.cpp. Uploads the answers as JSON. */
async function writeTexts(
  cfg: GpuConfig,
  comfyUrl: string,
  job: Job,
  signal: AbortSignal,
  onProgress: (pct: number) => void,
  log: (s: string) => void,
  model?: TextModel
): Promise<void> {
  const params = job.params as TextParams;
  if (!model?.loaded()) await freeComfy(comfyUrl);
  const started = Date.now();
  const answers = await (model?.answer ?? answerTexts)(params, {
    signal,
    onAnswer: (done) => onProgress(Math.min(95, Math.round((done / params.requests.length) * 95))),
  }).catch((err) => {
    if (signal.aborted) throw new JobLostError();
    throw err;
  });
  const renderMs = Date.now() - started;
  log(`answered in ${Math.round(renderMs / 1000)}s, uploading`);
  await upload(cfg, job, new TextEncoder().encode(JSON.stringify({ answers })), renderMs);
}

export async function runJob(
  cfg: GpuConfig,
  comfyUrl: string,
  job: Job,
  log: (s: string) => void,
  stop: AbortSignal,
  heartbeatMs = HEARTBEAT_MS,
  /** Kept between jobs. Without it, a text job loads the model and stops it after. */
  texts?: TextModel
): Promise<'done' | 'dropped' | 'failed' | 'returned'> {
  const lease = { 'x-loar-lease': job.leaseId };
  const clientId = randomUUID();
  let progress = 0;
  const unwatch = watchProgress(comfyUrl, clientId, (pct) => (progress = pct));
  const lost = new AbortController();
  const signal = AbortSignal.any([stop, lost.signal]);
  const beat = setInterval(() => {
    loarFetch(cfg, `/jobs/${job.id}/heartbeat`, post({ progress }, lease))
      .then(async (r) => {
        if (!((await r.json()) as { continue: boolean }).continue) lost.abort();
      })
      .catch(() => {}); // a missed beat is fine; the lease outlives several
  }, heartbeatMs);

  const saved: Partial<SavedClip> = {};
  try {
    let image: string | undefined;
    if (job.hasImage) {
      const res = await loarFetch(cfg, `/jobs/${job.id}/image`, { headers: lease });
      const form = new FormData();
      form.append('image', new Blob([await res.arrayBuffer()]), `loar-${job.id}.png`);
      form.append('overwrite', 'true');
      const up = await fetch(`${comfyUrl}/upload/image`, { method: 'POST', body: form });
      if (!up.ok) throw new Error(`ComfyUI refused the start frame (${up.status})`);
      const d = (await up.json()) as { name: string; subfolder?: string };
      image = d.subfolder ? `${d.subfolder}/${d.name}` : d.name;
    }
    const model = modelById(job.workflow);
    if (model?.engine !== 'llama') await texts?.unload(); // this job needs the memory
    if (model?.engine === 'blender') {
      await storyboard(cfg, comfyUrl, job, signal, (pct) => (progress = pct), log);
      return 'done';
    }
    if (model?.engine === 'llama') {
      await writeTexts(cfg, comfyUrl, job, signal, (pct) => (progress = pct), log, texts);
      return 'done';
    }
    if (model?.engine) {
      const started = Date.now();
      const audio = await speak(cfg, job, model.engine, signal);
      const renderMs = Date.now() - started;
      log(`spoke in ${Math.round(renderMs / 1000)}s, uploading`);
      await upload(cfg, job, audio, renderMs);
      return 'done';
    }
    const started = Date.now();
    const clip = await render(
      comfyUrl,
      buildModelGraph(job.workflow, job.params, image),
      clientId,
      signal,
      saved,
      OUTPUT[kindOf(job.workflow)].ext
    );
    const renderMs = Date.now() - started;
    log(`rendered in ${Math.round(renderMs / 1000)}s, uploading`);
    await upload(cfg, job, clip, renderMs);
    return 'done';
  } catch (err) {
    if (err instanceof JobLostError && stop.aborted && !lost.signal.aborted) {
      // We are shutting down: give the clip back now instead of letting the
      // lease run out and cost the job one of its attempts.
      await loarFetch(cfg, `/jobs/${job.id}/release`, post({}, lease)).catch(() => {});
      return 'returned';
    }
    if (err instanceof JobLostError || (err instanceof HttpError && err.status === 409)) {
      return 'dropped';
    }
    const error = err instanceof Error ? err.message : String(err);
    log(`failed: ${error}`);
    await loarFetch(
      cfg,
      `/jobs/${job.id}/fail`,
      post({ error: error.slice(0, 2000) }, lease)
    ).catch(() => {});
    return 'failed';
  } finally {
    clearInterval(beat);
    unwatch();
    if (job.shared && !(await forgetClip(comfyUrl, saved))) {
      log(
        `please delete ${saved.file?.filename ?? 'the last clip'} from ComfyUI's output/loar folder`
      );
    }
  }
}

export async function startGpu(
  cfg: GpuConfig,
  opts: {
    comfyUrl: string;
    log: (s: string) => void;
    signal: AbortSignal;
    /** Reported to LOAR, e.g. "desktop-0.1.2", so the site can say when to update. */
    version?: string;
  }
): Promise<void> {
  const { comfyUrl, log, signal } = opts;
  assertSecureServer(cfg.serverUrl);
  // Storyboards need only Blender, so a machine can run just those without ComfyUI.
  const info = await inspectComfy(comfyUrl).catch(async (err): Promise<ComfyInfo> => {
    if (!blenderReady()) throw err;
    log(`${(err as Error).message} Until then this GPU only makes storyboards.`);
    return {
      gpuName: await blenderCard(),
      vramMb: null,
      workflows: [BLENDER_WORKFLOW],
      missing: [],
      missingForSharing: [],
    };
  });
  if (info.missing.length && !info.workflows.includes(BLENDER_WORKFLOW)) {
    throw new Error(`ComfyUI is missing:\n  - ${info.missing.join('\n  - ')}`);
  }
  log(`${info.gpuName ?? 'GPU'} ready. Waiting for clips from ${cfg.serverUrl} (Ctrl+C to stop)`);

  const texts = keepTextModel();
  let backoff = IDLE_MS;
  let wasBusy = false;
  try {
    while (!signal.aborted) {
      let job: Job | null;
      const busy = await comfyBusy(comfyUrl);
      if (busy !== wasBusy) {
        log(busy ? 'ComfyUI is busy: only taking your own clips' : 'ComfyUI is free again');
        wasBusy = busy;
      }
      if (busy) await texts.unload();
      try {
        const res = await loarFetch(
          cfg,
          '/claim',
          post({
            gpuName: info.gpuName,
            vramMb: info.vramMb,
            workflows: info.workflows,
            version: opts.version ?? VERSION,
            busy,
          })
        );
        job = ((await res.json()) as { job: Job | null }).job;
        backoff = IDLE_MS;
      } catch (err) {
        if (err instanceof HttpError && err.status === 401) throw err;
        log(`can't reach LOAR (${(err as Error).message}); retrying in ${backoff / 1000}s`);
        await sleep(backoff, signal);
        backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
        continue;
      }
      if (!job) {
        await sleep(texts.loaded() ? TALKING_MS : IDLE_MS, signal);
        continue;
      }
      log(`${job.shared ? 'shared ' : ''}${describeJob(job)}`);
      const outcome = await runJob(cfg, comfyUrl, job, log, signal, HEARTBEAT_MS, texts);
      log(`clip ${job.id.slice(0, 8)}: ${outcome}`);
      // Don't spin through the whole queue if this machine is broken.
      if (outcome === 'failed') await sleep(IDLE_MS, signal);
    }
  } finally {
    await texts.unload();
  }
}
