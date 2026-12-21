/**
 * Own-GPU connecting, leasing and completion over HTTP, against a real Firestore
 * emulator (transactions and expiry queries are the point, so no fake DB).
 * Uses its own project id. Skips when nothing listens on 127.0.0.1:8080.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { PROJECT, HOST, queueAdd, scan } = vi.hoisted(() => {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  return {
    PROJECT: `loar-gpu-agent-${process.pid}`, // so two runs can't wipe each other
    HOST: 'http://127.0.0.1:8080',
    queueAdd: vi.fn(async (..._args: any[]) => ({})),
    scan: vi.fn(async (..._args: any[]) => {}),
  };
});
vi.mock('../lib/firebase', async () => {
  const { initializeApp } = await import('firebase-admin/app');
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  const db = getFirestore(initializeApp({ projectId: PROJECT }, PROJECT));
  db.settings({ ignoreUndefinedProperties: true });
  return { db, firebaseAvailable: true, FieldValue };
});
vi.mock('../lib/queue', async (original) => ({
  ...(await original<typeof import('../lib/queue')>()),
  getGenerationQueue: () => ({ add: queueAdd }),
}));
const bull = vi.hoisted(() => ({ process: null as null | ((job: any) => Promise<any>) }));
vi.mock('bullmq', async (original) => ({
  ...(await original<typeof import('bullmq')>()),
  Worker: class {
    constructor(_name: string, process: (job: any) => Promise<any>) {
      bull.process = process;
    }
    on() {}
  },
}));
vi.mock('../lib/upload-gate', async (original) => ({
  ...(await original<typeof import('../lib/upload-gate')>()),
  assertUploadSafe: scan,
}));
vi.mock('../lib/trpc', async (original) => ({
  ...(await original<typeof import('../lib/trpc')>()),
  isAdminAddress: (uid: string) => uid === 'admin',
}));
vi.mock('../services/provenance', () => ({ signWithProvenance: async (b: Buffer) => b }));
vi.mock('../services/storage', () => ({
  getStorageManager: () => ({
    upload: async (_b: Buffer, name: string) => ({
      contentHash: 'hash',
      uploads: [{ url: `https://cdn.test/${name}` }],
    }),
  }),
}));

import { db } from '../lib/firebase';
import { UploadBlockedError } from '../lib/upload-gate';
import { gpuAgentRoutes } from '../routes/gpu-agent';
import {
  enqueueGpuGeneration,
  failGpuGeneration,
  gpuStore,
  LEASE_MS,
  MAX_ACTIVE_JOBS,
  MAX_AGENTS,
  MAX_ATTEMPTS,
} from '../services/gpu-agent';

const up = await fetch(HOST).then(
  (r) => r.ok,
  () => false
);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
const WORKFLOWS = ['wan22-5b-t2v', 'wan22-5b-i2v'];
const past = () => new Date(Date.now() - 1000);

const call = (method: string, path: string, token?: string, body?: unknown, headers = {}) =>
  gpuAgentRoutes.request(path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(Buffer.isBuffer(body) ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body:
      body === undefined
        ? undefined
        : Buffer.isBuffer(body)
          ? new Uint8Array(body)
          : JSON.stringify(body),
  });

async function pair(ownerUid: string) {
  const { deviceCode, userCode } = await gpuStore().requestConnect('box');
  await gpuStore().decideConnect(ownerUid, userCode, true);
  const res = await gpuStore().pollConnect(deviceCode);
  if (res.status !== 'approved') throw new Error(res.status);
  return res;
}
const claim = async (token: string, workflows = WORKFLOWS) =>
  ((await (await call('POST', '/claim', token, { workflows })).json()) as any).job;

async function enqueue(id: string, userId: string, input: Record<string, unknown> = {}) {
  await db.collection('videoGenerations').doc(id).set({ userId, status: 'queued' });
  await enqueueGpuGeneration({
    generationId: id,
    userId,
    input: { prompt: 'a fox', durationSec: 5, ...input },
    finalModelId: 'comfy-wan-t2v',
    provider: 'comfyui',
    creditsCharged: 0,
    fiatPriceUsd: 0,
    loarPriceUsd: 0,
    providerCostUsd: 0,
    reasonCode: 'manual_user_selection',
    originalPrompt: 'a fox',
  });
}
const doc = async (col: string, id: string) =>
  (await db.collection(col).doc(id).get()).data() as any;

describe.skipIf(!up)('own-GPU agents', () => {
  beforeEach(async () => {
    queueAdd.mockClear();
    scan.mockReset();
    await fetch(`${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
      method: 'DELETE',
    });
  });

  const connect = async (name = 'box') =>
    (await (await call('POST', '/connect', undefined, { name })).json()) as any;
  const poll = async (deviceCode: string) =>
    (await (await call('POST', '/connect/poll', undefined, { deviceCode })).json()) as any;

  it('gives the token only to the machine that asked, once, after its owner allows it', async () => {
    const req = await connect('gaming\u202e\u0000 pc');
    expect(req.url).toMatch(new RegExp(`/connect-gpu\\?code=${req.userCode}$`));
    expect(await poll(req.deviceCode)).toEqual({ status: 'pending' });
    expect(await gpuStore().getConnect(req.userCode.toLowerCase())).toEqual({ name: 'gaming pc' });

    await gpuStore().decideConnect('alice', req.userCode, true);
    // Nobody can take over a request that is already decided.
    await expect(gpuStore().decideConnect('mallory', req.userCode, true)).rejects.toThrow(
      'expired'
    );
    expect(
      (await call('POST', '/connect/poll', undefined, { deviceCode: req.userCode })).status
    ).toBe(400);
    expect(await poll('0'.repeat(64))).toEqual({ status: 'expired' });

    const got = await Promise.all([poll(req.deviceCode), poll(req.deviceCode)]);
    expect(got.map((r) => r.status).sort()).toEqual(['approved', 'expired']);
    expect(got.find((r) => r.token).token).toMatch(/^loargpu_[0-9a-f]{64}$/);
    expect(await gpuStore().listAgents('alice')).toMatchObject([{ name: 'gaming pc' }]);
    expect(await gpuStore().listAgents('mallory')).toEqual([]);
  });

  it('connects nothing when refused or expired, and sweeps old requests', async () => {
    const refused = await connect();
    await gpuStore().decideConnect('alice', refused.userCode, false);
    expect(await poll(refused.deviceCode)).toEqual({ status: 'denied' });

    // Allowed in time, but collected too late.
    const late = await connect();
    await gpuStore().decideConnect('alice', late.userCode, true);
    const stale = await connect();
    for (const d of (await db.collection('gpuConnects').get()).docs) {
      await d.ref.update({ expiresAt: past() });
    }
    expect(await poll(late.deviceCode)).toEqual({ status: 'expired' });
    await expect(gpuStore().decideConnect('alice', stale.userCode, true)).rejects.toThrow(
      'expired'
    );
    expect(await gpuStore().listAgents('alice')).toEqual([]);
    await gpuStore().sweep();
    expect((await db.collection('gpuConnects').get()).size).toBe(0);
  });

  it('stops at the machine limit', async () => {
    for (let i = 0; i < MAX_AGENTS; i++) await pair('alice');
    const { userCode } = await connect();
    await expect(gpuStore().decideConnect('alice', userCode, true)).rejects.toThrow('up to');
  });

  it('needs a live token, and removing the GPU kills it', async () => {
    expect((await call('POST', '/claim', undefined, { workflows: [] })).status).toBe(401);
    const { agentId, token } = await pair('alice');
    expect((await call('POST', '/claim', token, { workflows: [] })).status).toBe(200);
    await expect(gpuStore().removeAgent('mallory', agentId)).rejects.toThrow('not found');
    await gpuStore().removeAgent('alice', agentId);
    expect((await call('POST', '/claim', token, { workflows: [] })).status).toBe(401);
  });

  it("never hands out someone else's job", async () => {
    await enqueue('g1', 'alice');
    const mallory = await pair('mallory');
    expect(await claim(mallory.token)).toBeNull();
    const alice = await pair('alice');
    const job = await claim(alice.token);
    expect(job).toMatchObject({ id: 'g1', workflow: 'wan22-5b-t2v', hasImage: false });
    expect((job.params.length - 1) % 4).toBe(0);
    // Holding the ids is not enough without being the agent that leased it.
    const steal = await call('PUT', '/jobs/g1/result', mallory.token, MP4, {
      'x-loar-lease': job.leaseId,
    });
    expect(steal.status).toBe(409);
  });

  it('still serves an agent that reports models this server does not know', async () => {
    await enqueue('g1', 'alice');
    const alice = await pair('alice');
    const job = await claim(alice.token, [...WORKFLOWS, 'some-future-model', 'another-one']);
    expect(job).toMatchObject({ id: 'g1', workflow: 'wan22-5b-t2v' });
    const agent = (await db.collection('gpuAgents').where('ownerUid', '==', 'alice').get()).docs[0];
    expect(agent.data().workflows).toEqual(WORKFLOWS);
  });

  it('leases a job to only one of two racing GPUs', async () => {
    const [a, b] = [await pair('alice'), await pair('alice')];
    await enqueue('g1', 'alice');
    const got = await Promise.all([claim(a.token), claim(b.token)]);
    expect(got.filter(Boolean)).toHaveLength(1);
  });

  it('hands the stored clip to the worker and settles once', async () => {
    const { token } = await pair('alice');
    await enqueue('g1', 'alice');
    const job = await claim(token);
    expect((await doc('videoGenerations', 'g1')).status).toBe('running');
    const put = () =>
      call('PUT', '/jobs/g1/result', token, MP4, {
        'x-loar-lease': job.leaseId,
        'x-loar-render-ms': '61000',
      });
    expect((await put()).status).toBe(200);
    expect(scan).toHaveBeenCalledOnce();
    const [, data, opts] = queueAdd.mock.calls[0];
    expect(opts).toEqual({ jobId: 'g1' });
    expect(data).toMatchObject({
      userId: 'alice',
      gpuResult: {
        url: 'https://cdn.test/generation-g1.mp4',
        contentHash: 'hash',
        renderMs: 61000,
      },
    });
    expect(await doc('gpuJobs', 'g1')).toMatchObject({ status: 'completed', activeOwner: null });
    expect((await put()).status).toBe(409);
    expect(queueAdd).toHaveBeenCalledOnce();
    expect((await gpuStore().listAgents('alice'))[0]).toMatchObject({
      online: true,
      completedJobs: 1,
      lastRender: { renderMs: 61000 },
    });
  });

  it("marks only an admin's own, unshared render as the operator's", async () => {
    const send = async (uid: string, id: string, community = false) => {
      const { token } = await pair(uid);
      await enqueue(id, uid);
      const job = await claim(token);
      if (community) await db.collection('gpuJobs').doc(id).update({ community: true });
      scan.mockClear();
      scan.mockRejectedValueOnce(new UploadBlockedError('stop here', 'SCAN_UNAVAILABLE'));
      await call('PUT', `/jobs/${id}/result`, token, MP4, { 'x-loar-lease': job.leaseId });
      return scan.mock.calls[0]?.[0]?.operatorOwned;
    };
    expect(await send('admin', 'g1')).toBe(true);
    expect(await send('alice', 'g2')).toBe(false);
    // A shared job never counts, even on an admin's machine.
    expect(await send('admin', 'g3', true)).not.toBe(true);
  });

  it('keeps the lease while an upload outlasts it', async () => {
    const { token } = await pair('alice');
    await enqueue('g1', 'alice');
    const job = await claim(token);
    let during = 0;
    scan.mockImplementationOnce(async () => {
      // A normal heartbeat mid-upload must not cut the longer lease short.
      await call('POST', '/jobs/g1/heartbeat', token, {}, { 'x-loar-lease': job.leaseId });
      during = (await doc('gpuJobs', 'g1')).leaseExpiresAt.toMillis() - Date.now();
    });
    await call('PUT', '/jobs/g1/result', token, MP4, { 'x-loar-lease': job.leaseId });
    expect(during).toBeGreaterThan(LEASE_MS * 2);
  });

  it('rejects non-video and unsafe uploads without queueing them', async () => {
    const { token } = await pair('alice');
    await enqueue('g1', 'alice');
    const job = await claim(token);
    const put = (b: Buffer) =>
      call('PUT', '/jobs/g1/result', token, b, { 'x-loar-lease': job.leaseId });
    expect((await put(Buffer.from('<html>not a video</html>'))).status).toBe(400);
    scan.mockRejectedValueOnce(new UploadBlockedError('blocked', 'CSAM_BLOCKED'));
    expect((await put(MP4)).status).toBe(422);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('re-leases a dropped job, then gives up and fails the generation', async () => {
    const { token } = await pair('alice');
    await enqueue('g1', 'alice');
    let lastLease = '';
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const job = await claim(token);
      expect(job.id).toBe('g1');
      expect(job.leaseId).not.toBe(lastLease);
      lastLease = job.leaseId;
      expect(await claim(token)).toBeNull(); // live lease is exclusive
      expect(await gpuStore().sweep()).toEqual([]);
      await db.collection('gpuJobs').doc('g1').update({ leaseExpiresAt: past() });
    }
    expect(await claim(token)).toBeNull();
    const dead = await gpuStore().sweep();
    expect(dead.map((j) => j.id)).toEqual(['g1']);
    await failGpuGeneration(dead[0], dead[0].error);
    expect(await doc('videoGenerations', 'g1')).toMatchObject({ status: 'failed' });
    expect(await gpuStore().sweep()).toEqual([]);
  });

  it('fails jobs no GPU ever picked up', async () => {
    await enqueue('g1', 'alice');
    await db.collection('gpuJobs').doc('g1').update({ deadlineAt: past() });
    expect((await gpuStore().sweep()).map((j) => j.id)).toEqual(['g1']);
  });

  it('passes a GPU failure through to the generation', async () => {
    const { token } = await pair('alice');
    await enqueue('g1', 'alice');
    const job = await claim(token);
    const res = await call(
      'POST',
      '/jobs/g1/fail',
      token,
      { error: 'out of memory' },
      {
        'x-loar-lease': job.leaseId,
      }
    );
    expect(res.status).toBe(200);
    expect(await doc('videoGenerations', 'g1')).toMatchObject({
      status: 'failed',
      failureReason: 'Your GPU reported: out of memory',
    });
  });

  it('honours cancellation before and during a render', async () => {
    const { token } = await pair('alice');
    const cancel = (id: string) =>
      db.collection('videoGenerations').doc(id).update({ status: 'cancelled' });
    await enqueue('g1', 'alice');
    await cancel('g1');
    expect(await claim(token)).toBeNull();
    expect((await doc('gpuJobs', 'g1')).status).toBe('cancelled');

    await enqueue('g2', 'alice');
    const job = await claim(token);
    const lease = { 'x-loar-lease': job.leaseId };
    const beat = async () =>
      (await (await call('POST', '/jobs/g2/heartbeat', token, {}, lease)).json()) as any;
    expect(await beat()).toEqual({ continue: true });
    await cancel('g2');
    expect(await beat()).toEqual({ continue: false });
    expect((await call('PUT', '/jobs/g2/result', token, MP4, lease)).status).toBe(409);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('takes a job back from a stopping GPU without spending an attempt', async () => {
    const { token } = await pair('alice');
    await enqueue('g1', 'alice');
    for (let i = 0; i <= MAX_ATTEMPTS; i++) {
      const job = await claim(token);
      expect(job?.id).toBe('g1');
      const lease = { 'x-loar-lease': job.leaseId };
      expect((await call('POST', '/jobs/g1/release', token, {}, lease)).status).toBe(200);
      expect((await doc('videoGenerations', 'g1')).status).toBe('queued');
      expect((await call('POST', '/jobs/g1/release', token, {}, lease)).status).toBe(409);
    }
  });

  it('reports render progress on the generation', async () => {
    const { token } = await pair('alice');
    await enqueue('g1', 'alice');
    const job = await claim(token);
    await call(
      'POST',
      '/jobs/g1/heartbeat',
      token,
      { progress: 42 },
      {
        'x-loar-lease': job.leaseId,
      }
    );
    expect((await doc('videoGenerations', 'g1')).progress).toBe(42);
  });

  it('refuses a start frame on a private address', async () => {
    const { token } = await pair('alice');
    await enqueue('g1', 'alice', { imageUrl: 'http://127.0.0.1:8080/' });
    const job = await claim(token);
    expect(job).toMatchObject({ workflow: 'wan22-5b-i2v', hasImage: true });
    expect(JSON.stringify(job)).not.toContain('127.0.0.1');
    const res = await call('GET', '/jobs/g1/image', token, undefined, {
      'x-loar-lease': job.leaseId,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('caps waiting jobs per user', async () => {
    for (let i = 0; i < MAX_ACTIVE_JOBS; i++) await enqueue(`g${i}`, 'alice');
    await expect(enqueue('one-more', 'alice')).rejects.toThrow('waiting');
  });

  describe('through generation.generate and the worker', () => {
    const uid = '0x00000000000000000000000000000000000a11ce';
    const request = (clientPrompt: string) => ({
      prompt: clientPrompt,
      mode: 'text_to_video' as const,
      routingMode: 'manual' as const,
      selectedModelId: 'comfy-wan-t2v',
      durationSec: 5,
    });
    beforeEach(async () => {
      // Some routers refuse to load in production without RPC config.
      await import('./helpers');
      vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('COMFYUI_BASE_URL', '');
    }, 60_000);
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('refuses up front when no GPU is connected', async () => {
      const { createAuthCaller } = await import('./helpers');
      const caller = createAuthCaller({ uid: `${uid}0`, address: uid });
      await expect(caller.generation.generate(request('a fox') as any)).rejects.toThrow(
        'not connected'
      );
      expect((await db.collection('videoGenerations').get()).size).toBe(0);
    }, 60_000);

    it('goes request → GPU → worker → finished clip', async () => {
      const { createAuthCaller } = await import('./helpers');
      const { token } = await pair(uid);
      expect(await claim(token)).toBeNull(); // brings the GPU online
      const caller = createAuthCaller({ uid, address: uid });
      const res: any = await caller.generation.generate(request('a fox') as any);
      expect(res.status).toBe('queued');
      expect(res.maxWaitMs).toBeGreaterThan(20 * 60_000);
      expect(queueAdd).not.toHaveBeenCalled(); // no platform worker slot held

      const job = await claim(token);
      expect(job.id).toBe(res.generationId);
      const put = await call('PUT', `/jobs/${job.id}/result`, token, MP4, {
        'x-loar-lease': job.leaseId,
        'x-loar-render-ms': '61000',
      });
      expect(put.status).toBe(200);

      const { startGenerationWorker } = await import('../workers/generation.worker');
      startGenerationWorker(1);
      const data = queueAdd.mock.calls[0][1];
      const out = await bull.process!({ id: job.id, data, updateProgress: async () => {} });
      expect(out).toMatchObject({ status: 'completed', latencyMs: 61000 });
      expect(await caller.generation.jobStatus({ jobId: job.id })).toMatchObject({
        status: 'completed',
        resultUrl: `https://cdn.test/generation-${job.id}.mp4`,
      });
      const published = await db.collection('content').where('generationId', '==', job.id).get();
      expect(published.size).toBe(1);
    }, 60_000);
  });
});
