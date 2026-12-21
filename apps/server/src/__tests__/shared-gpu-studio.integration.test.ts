/**
 * Shared-GPU studio: images, songs and clips ordered by model, against a real
 * Firestore emulator. Skips when nothing listens on 127.0.0.1:8080.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { PROJECT, HOST } = vi.hoisted(() => {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  process.env.GPU_COMMUNITY_ENABLED = 'true';
  return { PROJECT: `loar-gpu-studio-${process.pid}`, HOST: 'http://127.0.0.1:8080' };
});
vi.mock('../lib/firebase', async () => {
  const { initializeApp } = await import('firebase-admin/app');
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  const db = getFirestore(initializeApp({ projectId: PROJECT }, PROJECT));
  db.settings({ ignoreUndefinedProperties: true });
  return { db, firebaseAvailable: true, FieldValue };
});
vi.mock('../lib/upload-gate', async (original) => ({
  ...(await original<typeof import('../lib/upload-gate')>()),
  assertUploadSafe: async () => {},
}));
vi.mock('../services/provenance', () => ({ signWithProvenance: async (b: Buffer) => b }));
vi.mock('../services/storage', () => ({
  getStorageManager: () => ({
    upload: async (_b: Buffer, name: string, mime: string) => ({
      contentHash: 'hash',
      uploads: [{ url: `https://cdn.test/${name}?type=${mime}` }],
    }),
  }),
}));

import { db } from '../lib/firebase';
import { gpuAgentRoutes, pngSize } from '../routes/gpu-agent';
import {
  cancelSharedJob,
  DEFAULT_LIMITS,
  gpuStore,
  listSharedJobs,
  orderSharedJob,
  sharedJobStatus,
} from '../services/gpu-agent';

const up = await fetch(HOST).then(
  (r) => r.ok,
  () => false
);
const money = () => gpuStore().money;

const dir = mkdtempSync(join(tmpdir(), 'loar-gpu-studio-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ffmpeg = (args: string[], name: string) => {
  const file = join(dir, name);
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args, file]);
  return readFileSync(file);
};
const png = (w: number, h: number) =>
  ffmpeg(['-f', 'lavfi', '-i', `color=c=red:s=${w}x${h}`, '-frames:v', '1'], `${w}x${h}.png`);
const mp3 = (seconds: number) =>
  ffmpeg(['-f', 'lavfi', '-i', `sine=f=440:d=${seconds}`, '-b:a', '64k'], `${seconds}.mp3`);

const call = (method: string, path: string, token: string, body: unknown = {}, headers = {}) =>
  gpuAgentRoutes.request(path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...headers },
    body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
  });
const ALL = [
  'wan22-5b-fast-t2v',
  'flux2-klein-4b',
  'z-image-turbo',
  'wan21-1.3b-t2v',
  'ace-step-1.5',
];
const claim = async (token: string, workflows = ALL) =>
  ((await (await call('POST', '/claim', token, { workflows })).json()) as any).job;
const upload = (token: string, job: any, bytes: Buffer) =>
  call('PUT', `/jobs/${job.id}/result`, token, bytes, { 'x-loar-lease': job.leaseId });

async function host(uid: string, workflows = ALL) {
  await money().requestHosting(uid, `${uid}@example.test`);
  await money().updateHost(uid, { status: 'approved' }, 'admin');
  const { deviceCode, userCode } = await gpuStore().requestConnect('box');
  await gpuStore().decideConnect(uid, userCode, true);
  const gpu = await gpuStore().pollConnect(deviceCode);
  if (gpu.status !== 'approved') throw new Error(gpu.status);
  await gpuStore().setShared(uid, gpu.agentId, true);
  await claim(gpu.token, workflows); // reports what it can run
  return gpu;
}
const fund = (uid: string) => money().grant(`fund-${uid}`, uid, 500, 'admin', 'test');
const image = { kind: 'image', modelId: 'flux2-klein-4b', prompt: 'a red fox in snow' } as const;
const song = {
  kind: 'music',
  modelId: 'ace-step-1.5',
  prompt: 'lofi piano, rainy night',
  seconds: 30,
} as const;

describe.skipIf(!up)('shared-GPU studio', () => {
  beforeEach(async () => {
    process.env.GPU_COMMUNITY_UNTESTED = 'true';
    await fetch(`${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
      method: 'DELETE',
    });
  });
  afterEach(() => {
    delete process.env.GPU_COMMUNITY_UNTESTED;
  });

  it('delivers an image to its creator and pays the host once', async () => {
    const bob = await host('bob');
    await fund('alice');
    const before = await money().wallet('alice');
    const { id, priceMicros } = await orderSharedJob('alice', {
      ...image,
      aspectRatio: '16:9',
      upscale: false,
    });
    expect(priceMicros).toBe(3_000);

    const job = await claim(bob.token);
    expect(job).toMatchObject({ id, workflow: 'flux2-klein-4b', shared: true });
    expect(job.params).toMatchObject({ width: 1344, height: 768, upscale: false });
    expect((await sharedJobStatus('alice', id)).status).toBe('leased');

    expect((await upload(bob.token, job, png(1024, 1024))).status).toBe(422);
    expect((await upload(bob.token, job, mp3(2))).status).toBe(400);
    expect((await upload(bob.token, job, png(1344, 768))).status).toBe(200);

    const done = await sharedJobStatus('alice', id);
    expect(done).toMatchObject({ status: 'completed', kind: 'image', label: 'FLUX.2 klein' });
    expect(done.resultUrl).toMatch(/\.png\?type=image\/png$/);
    const after = await money().wallet('alice');
    expect(before.availableMicros - after.availableMicros).toBe(3_000);
    expect(after.heldMicros).toBe(0);
    const earning = (await db.collection('gpuEarnings').doc(id).get()).data();
    expect(earning).toMatchObject({ hostUid: 'bob', width: 1344, height: 768 });
    expect(await listSharedJobs('alice')).toHaveLength(1);
  });

  it('charges more for 4x and checks the upscaled size', async () => {
    const bob = await host('bob');
    await fund('alice');
    const { priceMicros } = await orderSharedJob('alice', {
      ...image,
      aspectRatio: '1:1',
      upscale: true,
    });
    expect(priceMicros).toBe(5_000);
    const job = await claim(bob.token);
    expect((await upload(bob.token, job, png(1024, 1024))).status).toBe(422);
    expect((await upload(bob.token, job, png(4096, 4096))).status).toBe(200);
  });

  it('delivers a song as long as was paid for', async () => {
    const bob = await host('bob');
    await fund('alice');
    const { id, priceMicros } = await orderSharedJob('alice', { ...song, bpm: 90 });
    expect(priceMicros).toBe(4_000);
    const job = await claim(bob.token);
    expect(job.params).toMatchObject({
      tags: 'lofi piano, rainy night',
      lyrics: '[instrumental]',
      seconds: 30,
    });
    expect((await upload(bob.token, job, mp3(10))).status).toBe(422);
    expect((await upload(bob.token, job, png(64, 64))).status).toBe(400);
    expect((await upload(bob.token, job, mp3(30))).status).toBe(200);
    const done = await sharedJobStatus('alice', id);
    expect(done.resultUrl).toMatch(/\.mp3\?type=audio\/mpeg$/);
    expect(done.prompt).toBe('lofi piano, rainy night');
  });

  it('sends each job only to a GPU that has its model', async () => {
    const carol = await host('carol', ['wan22-5b-fast-t2v']);
    await fund('alice');
    await expect(orderSharedJob('alice', { ...song, bpm: 90 })).rejects.toThrow(/No shared GPU/);
    const bob = await host('bob');
    const { id } = await orderSharedJob('alice', { ...song, bpm: 90 });
    expect(await claim(carol.token, ['wan22-5b-fast-t2v'])).toBeNull();
    expect((await claim(bob.token)).id).toBe(id);
  });

  it("doesn't let a host's 480p limit keep images away", async () => {
    const bob = await host('bob');
    await gpuStore().setLimits('bob', bob.agentId, { ...DEFAULT_LIMITS, maxSize: '480p' });
    await fund('alice');
    const { id } = await orderSharedJob('alice', { ...image, aspectRatio: '1:1', upscale: true });
    expect((await claim(bob.token)).id).toBe(id);
  });

  it('hides untested models unless told to show them', async () => {
    await host('bob');
    await fund('alice');
    delete process.env.GPU_COMMUNITY_UNTESTED;
    // Wan 2.1 small timed out on a capped 8 GB card, so it stays untested.
    await expect(
      orderSharedJob('alice', {
        kind: 'video',
        modelId: 'wan21-1.3b-t2v',
        prompt: 'a fox runs',
        aspectRatio: '16:9',
        resolution: '480p',
      })
    ).rejects.toThrow(/not offered yet/);
  });

  it('refunds a cancelled order and keeps orders private', async () => {
    await host('bob');
    await fund('alice');
    const before = await money().wallet('alice');
    const { id } = await orderSharedJob('alice', { ...image, aspectRatio: '1:1', upscale: false });
    await expect(sharedJobStatus('mallory', id)).rejects.toThrow(/not found/);
    await expect(cancelSharedJob('mallory', id)).rejects.toThrow(/not found/);
    await cancelSharedJob('alice', id);
    expect((await sharedJobStatus('alice', id)).status).toBe('cancelled');
    expect(await money().wallet('alice')).toEqual(before);
  });

  it('refuses blocked prompts and 720p on Wan 2.1 small', async () => {
    await host('bob');
    await fund('alice');
    await expect(
      orderSharedJob('alice', { ...song, bpm: 90, lyrics: 'a song about nudity' })
    ).rejects.toThrow(/sexual/);
    await expect(
      orderSharedJob('alice', {
        kind: 'video',
        modelId: 'wan21-1.3b-t2v',
        prompt: 'a fox runs',
        aspectRatio: '16:9',
        resolution: '720p',
      })
    ).rejects.toThrow(/480p/);
  });

  it('reads a PNG size from its header', () => {
    expect(pngSize(png(320, 200))).toEqual({ width: 320, height: 200 });
    expect(pngSize(Buffer.from('not a png at all, really'))).toBeNull();
  });
});
