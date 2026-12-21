/**
 * HTTP API for `loar gpu start`. Every route but /connect needs the agent
 * token minted when its owner allows the machine, which is valid nowhere else in LOAR.
 *
 *   POST /api/gpu/connect              start: a link for the owner to open
 *   POST /api/gpu/connect/poll         wait for the owner → agent token
 *   POST /api/gpu/claim                presence + lease the next job
 *   GET  /api/gpu/host                 sharing status and earnings, for the agent to show
 *   GET  /api/gpu/jobs/:id/image       start frame, proxied by LOAR
 *   POST /api/gpu/jobs/:id/heartbeat   extend lease, report progress; says when to stop
 *   POST /api/gpu/jobs/:id/release     hand a job back (agent stopping)
 *   PUT  /api/gpu/jobs/:id/result      finished clip
 *   POST /api/gpu/jobs/:id/fail
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { assertUploadSafe, detectMediaKind, UploadBlockedError } from '../lib/upload-gate';
import { safeFetch } from '../lib/url-validator';
import {
  failGpuGeneration,
  communityEnabled,
  gpuStore,
  MAX_FAILURES_IN_A_ROW,
  notifyHost,
  GPU_WORKFLOWS,
  GpuAgentError,
  UPLOAD_LEASE_MS,
} from '../services/gpu-agent';
import type { GenerationJobData } from '../lib/queue';
import type { GpuJobParams } from '../services/gpu-agent';

const MAX_RESULT_BYTES = 200 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

type Agent = NonNullable<Awaited<ReturnType<ReturnType<typeof gpuStore>['authenticate']>>>;
export const gpuAgentRoutes = new Hono<{ Variables: { agent: Agent } }>();

gpuAgentRoutes.onError((err, c) => {
  if (err instanceof GpuAgentError) return c.json({ error: err.message }, err.status);
  if (err instanceof z.ZodError) return c.json({ error: 'Invalid request' }, 400);
  console.error('[gpu-agent]', err);
  return c.json({ error: 'Internal error' }, 500);
});

const jsonLimit = bodyLimit({ maxSize: 16 * 1024 });
const json = async (c: Context) => c.req.json().catch(() => ({}));

const webUrl = () =>
  (
    process.env.PUBLIC_WEB_URL ||
    (process.env.CORS_ORIGIN || '').split(',')[0].trim() ||
    'https://loar.fun'
  ).replace(/\/$/, '');

gpuAgentRoutes.post('/connect', jsonLimit, async (c) => {
  const { name } = z.object({ name: z.string().max(60).default('My GPU') }).parse(await json(c));
  const { deviceCode, userCode, expiresAt } = await gpuStore().requestConnect(name);
  return c.json({
    deviceCode,
    userCode,
    expiresAt,
    url: `${webUrl()}/connect-gpu?code=${userCode}`,
  });
});

gpuAgentRoutes.post('/connect/poll', jsonLimit, async (c) => {
  const { deviceCode } = z
    .object({ deviceCode: z.string().regex(/^[0-9a-f]{64}$/) })
    .parse(await json(c));
  return c.json(await gpuStore().pollConnect(deviceCode));
});

gpuAgentRoutes.use('*', async (c, next) => {
  const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '');
  const agent = await gpuStore().authenticate(token);
  if (!agent) return c.json({ error: 'This GPU is not connected. Run `loar gpu connect`.' }, 401);
  c.set('agent', agent);
  return next();
});

gpuAgentRoutes.post('/claim', jsonLimit, async (c) => {
  const info = z
    .object({
      gpuName: z.string().max(120).nullable().default(null),
      vramMb: z.number().int().positive().nullable().default(null),
      workflows: z.array(z.enum(GPU_WORKFLOWS)).max(GPU_WORKFLOWS.length),
      version: z.string().max(40).nullable().default(null),
      busy: z.boolean().default(false),
    })
    .parse(await json(c));
  return c.json({ job: await gpuStore().claimJob(c.get('agent'), info) });
});

gpuAgentRoutes.get('/host', async (c) => {
  const { ownerUid, shared, idle, limits } = c.get('agent');
  const { money } = gpuStore();
  const [status, earnings] = await Promise.all([
    money.hostStatus(ownerUid),
    money.hostEarnings(ownerUid),
  ]);
  return c.json({ enabled: communityEnabled(), status, shared, idle, limits, earnings });
});

const leaseOf = (c: Context) => z.string().uuid().parse(c.req.header('x-loar-lease'));

gpuAgentRoutes.get('/jobs/:id/image', async (c) => {
  const job = await gpuStore().getLeased(c.get('agent').id, c.req.param('id'), leaseOf(c));
  if (!job.imageUrl) return c.json({ error: 'This job has no start frame' }, 404);
  // The agent never fetches a caller-supplied URL itself: that would let a
  // prompt point the host's machine at its own LAN.
  const res = await safeFetch(job.imageUrl);
  if (!res.ok) return c.json({ error: `Start frame fetch failed (${res.status})` }, 502);
  const bytes = Buffer.from(new Uint8Array(await res.arrayBuffer()));
  if (bytes.length > MAX_IMAGE_BYTES || detectMediaKind(bytes) !== 'image') {
    return c.json({ error: 'Start frame is not a usable image' }, 422);
  }
  return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'application/octet-stream' });
});

gpuAgentRoutes.post('/jobs/:id/heartbeat', jsonLimit, async (c) => {
  const { progress } = z
    .object({ progress: z.number().int().min(0).max(99).optional() })
    .parse(await json(c));
  const ok = await gpuStore().heartbeat(c.get('agent').id, c.req.param('id'), leaseOf(c), {
    progress,
  });
  return c.json({ continue: ok });
});

gpuAgentRoutes.post('/jobs/:id/release', jsonLimit, async (c) => {
  await gpuStore().releaseJob(c.get('agent').id, c.req.param('id'), leaseOf(c));
  return c.json({ ok: true });
});

gpuAgentRoutes.post('/jobs/:id/fail', jsonLimit, async (c) => {
  const { error } = z.object({ error: z.string().max(2000) }).parse(await json(c));
  const id = c.req.param('id');
  const reason = `Your GPU reported: ${error.slice(0, 500)}`;
  const agent = c.get('agent');
  const { failed, paused } = await gpuStore().failLeased(agent.id, id, leaseOf(c), reason);
  if (failed) await failGeneration(id, failed, failed.community ? SHARED_FAILED : reason);
  if (paused) {
    await notifyHost(
      agent.ownerUid,
      `We stopped sending shared clips to one of your GPUs because ${MAX_FAILURES_IN_A_ROW} in a row failed. See My GPU for the error.`
    );
  }
  return c.json({ ok: true });
});

/** A host's own error text is never shown to a stranger. */
const SHARED_FAILED = 'Shared GPUs could not render this. You were not charged.';

const failGeneration = (id: string, job: FirebaseFirestore.DocumentData, reason: string) =>
  failGpuGeneration({ id, ownerUid: job.ownerUid, createdAt: job.createdAt.toMillis() }, reason);

/** A paid clip must at least be the size and length that was paid for. */
async function matchesRequest(bytes: Buffer, params: GpuJobParams): Promise<boolean> {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { probeVideo } = await import('../services/ffmpeg/probe');
  const dir = await mkdtemp(join(tmpdir(), 'loar-gpu-'));
  try {
    const file = join(dir, 'clip.mp4');
    await writeFile(file, bytes);
    const clip = await probeVideo(file).catch(() => null);
    return (
      clip?.width === params.width &&
      clip.height === params.height &&
      Math.abs(clip.durationSec - params.length / 24) < 0.5
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

gpuAgentRoutes.put('/jobs/:id/result', bodyLimit({ maxSize: MAX_RESULT_BYTES }), async (c) => {
  const agent = c.get('agent');
  const id = c.req.param('id');
  const leaseId = leaseOf(c);
  const renderMs = z.coerce
    .number()
    .int()
    .min(0)
    .parse(c.req.header('x-loar-render-ms') ?? 0);
  const job = await gpuStore().getLeased(agent.id, id, leaseId);
  // Hold the job through scan + sign + store, so it can't be re-leased mid-upload.
  if (!(await gpuStore().heartbeat(agent.id, id, leaseId, { extendMs: UPLOAD_LEASE_MS }))) {
    return c.json({ error: 'This job was cancelled.' }, 409);
  }

  const raw = Buffer.from(new Uint8Array(await c.req.arrayBuffer()));
  if (
    raw.length < 12 ||
    raw.toString('ascii', 4, 8) !== 'ftyp' ||
    detectMediaKind(raw) !== 'video'
  ) {
    return c.json({ error: 'Result is not an MP4' }, 400);
  }
  if (job.community && !(await matchesRequest(raw, job.params as GpuJobParams))) {
    return c.json({ error: 'Clip is not the size or length that was asked for' }, 422);
  }
  try {
    await assertUploadSafe({
      bytes: raw,
      declaredMime: 'video/mp4',
      uploaderUid: agent.ownerUid,
      source: `gpu-agent:${id}`,
    });
  } catch (err) {
    if (!(err instanceof UploadBlockedError)) throw err;
    if (job.community && err.code === 'CSAM_BLOCKED') {
      // End it here: the agent's /fail would send the prompt to another host.
      const reason = 'This clip was blocked by the content safety scan.';
      await gpuStore().settleLeased(agent.id, id, leaseId, 'failed', { error: reason });
      await failGeneration(id, job, reason);
    }
    return c.json({ error: err.message }, err.code === 'CSAM_BLOCKED' ? 422 : 503);
  }

  const data = job.completionData ? (JSON.parse(job.completionData) as GenerationJobData) : null;
  const filename = `generation-${id}.mp4`;
  const { signWithProvenance } = await import('../services/provenance');
  const { getStorageManager } = await import('../services/storage');
  const signed = await signWithProvenance(raw, filename, {
    model: data?.finalModelId ?? job.workflow,
    prompt: data?.originalPrompt ?? job.params.prompt,
    generatedAt: new Date().toISOString(),
    mimeType: 'video/mp4',
  });
  const manifest = await getStorageManager().upload(signed, filename, 'video/mp4', job.ownerUid);
  const url = manifest.uploads.find((u) => u.url)?.url;
  if (!url) return c.json({ error: 'Storage is unavailable' }, 503);

  // Hand off before settling. A retry after a crash re-adds the same jobId,
  // which BullMQ ignores, so the clip is neither lost nor published twice.
  if (data) {
    const { getGenerationQueue } = await import('../lib/queue');
    await getGenerationQueue().add(
      id,
      { ...data, gpuResult: { url, contentHash: manifest.contentHash, renderMs } },
      { jobId: id }
    );
  }
  await gpuStore().settleLeased(agent.id, id, leaseId, 'completed', { resultUrl: url, renderMs });
  await gpuStore().recordRender(agent.id, job, renderMs);
  return c.json({ ok: true });
});
