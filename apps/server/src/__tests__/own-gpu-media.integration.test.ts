/**
 * Own-GPU images and voice (runOwnGpuJob) through the real agent routes,
 * against a Firestore emulator. Skips when nothing listens on 127.0.0.1:8080.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { PROJECT, HOST } = vi.hoisted(() => {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  process.env.GPU_COMMUNITY_ENABLED = 'true';
  return { PROJECT: `loar-own-media-${process.pid}`, HOST: 'http://127.0.0.1:8080' };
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

import { gpuAgentRoutes, isAudio } from '../routes/gpu-agent';
import { gpuStore, kindOfWorkflow, runOwnGpuJob, runOwnGpuText } from '../services/gpu-agent';

const up = await fetch(HOST).then(
  (r) => r.ok,
  () => false
);

const dir = mkdtempSync(join(tmpdir(), 'loar-own-media-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ffmpeg = (args: string[], name: string) => {
  const file = join(dir, name);
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args, file]);
  return readFileSync(file);
};
const png = (w: number, h: number) =>
  ffmpeg(['-f', 'lavfi', '-i', `color=c=red:s=${w}x${h}`, '-frames:v', '1'], `${w}x${h}.png`);
const audio = (ext: string) => ffmpeg(['-f', 'lavfi', '-i', 'sine=f=440:d=1'], `tone.${ext}`);

const call = (method: string, path: string, token: string, body: unknown = {}, headers = {}) =>
  gpuAgentRoutes.request(path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...headers },
    body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
  });
const claim = async (token: string, workflows: string[]) =>
  ((await (await call('POST', '/claim', token, { workflows })).json()) as any).job;
const upload = (token: string, job: any, bytes: Buffer) =>
  call('PUT', `/jobs/${job.id}/result`, token, bytes, { 'x-loar-lease': job.leaseId });

async function machine(uid: string, workflows: string[]) {
  const { deviceCode, userCode } = await gpuStore().requestConnect('box');
  await gpuStore().decideConnect(uid, userCode, true);
  const gpu = await gpuStore().pollConnect(deviceCode);
  if (gpu.status !== 'approved') throw new Error(gpu.status);
  await claim(gpu.token, workflows); // reports what it can run
  return gpu;
}
/** Claim until the job runOwnGpuJob queued shows up. */
async function next(token: string, workflows: string[]) {
  for (let i = 0; i < 20; i++) {
    const job = await claim(token, workflows);
    if (job) return job;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('no job');
}

describe('own-GPU kinds', () => {
  it('knows voice ids, and recognises audio files by their first bytes', () => {
    expect(kindOfWorkflow('kokoro-82m')).toBe('voice');
    expect(kindOfWorkflow('chatterbox')).toBe('voice');
    expect(kindOfWorkflow('flux2-klein-4b')).toBe('image');
    for (const ext of ['mp3', 'wav', 'flac', 'ogg', 'm4a'])
      expect(isAudio(audio(ext)), ext).toBe(true);
    expect(isAudio(png(16, 16))).toBe(false);
    expect(isAudio(Buffer.from('<html>not audio at all</html>'))).toBe(false);
  });
});

describe.skipIf(!up)('own-GPU images and voice', () => {
  beforeEach(async () => {
    await fetch(`${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
      method: 'DELETE',
    });
  });

  it('says how to install a voice engine when no machine has it', async () => {
    await machine('alice', ['flux2-klein-4b']);
    await expect(
      runOwnGpuJob('alice', 'kokoro-82m', {
        text: 'hi',
        voice: 'af_heart',
        speed: 1,
        exaggeration: 0.5,
        seed: 1,
      })
    ).rejects.toThrow(/loar gpu voice install kokoro/);
  });

  it('speaks on the owner’s GPU only, and takes only an MP3 back', async () => {
    const alice = await machine('alice', ['kokoro-82m']);
    // Bob shares his GPU and has Kokoro too; Alice's voice must never reach him.
    const bob = await machine('bob', ['kokoro-82m']);
    await gpuStore().money.requestHosting('bob', 'bob@example.test');
    await gpuStore().money.updateHost('bob', { status: 'approved' }, 'admin');
    await gpuStore().setShared('bob', bob.agentId, true);
    const params = {
      text: 'Hello there.',
      voice: 'bm_george',
      speed: 1,
      exaggeration: 0.5,
      seed: 9,
    };
    const result = runOwnGpuJob('alice', 'kokoro-82m', params);

    const job = await next(alice.token, ['kokoro-82m']);
    expect(job.workflow).toBe('kokoro-82m');
    expect(job.params).toMatchObject(params);
    expect(await claim(bob.token, ['kokoro-82m'])).toBeNull();
    expect((await upload(alice.token, job, png(64, 64))).status).toBe(400);
    expect((await upload(alice.token, job, audio('mp3'))).status).toBe(200);
    expect((await result).url).toMatch(/\.mp3\?type=audio\/mpeg$/);
  });

  it('makes an image on the owner’s GPU', async () => {
    const alice = await machine('alice', ['flux2-klein-4b']);
    const result = runOwnGpuJob('alice', 'flux2-klein-4b', {
      prompt: 'a red fox',
      width: 64,
      height: 64,
      seed: 1,
      upscale: false,
    });
    const job = await next(alice.token, ['flux2-klein-4b']);
    expect((await upload(alice.token, job, png(64, 64))).status).toBe(200);
    expect((await result).url).toMatch(/\.png\?type=image\/png$/);
  });

  it('has the text model answer on the owner’s GPU, one answer per request', async () => {
    const request = {
      messages: [{ role: 'user' as const, content: 'Hello?' }],
      maxTokens: 50,
      temperature: 0.4,
      json: true,
    };
    const alice = await machine('alice', ['flux2-klein-4b']);
    await expect(runOwnGpuText('alice', [request])).rejects.toThrow(/Add game characters/);
    await claim(alice.token, ['qwen3.5-4b-q4']);
    const result = runOwnGpuText('alice', [request]);
    const job = await next(alice.token, ['qwen3.5-4b-q4']);
    expect(job.params).toEqual({ requests: [request] });
    const answer = { text: '{"reply":"Hi."}', ms: 800, promptTokens: 12, tokens: 5 };
    const send = (body: unknown) => upload(alice.token, job, Buffer.from(JSON.stringify(body)));
    expect((await send({ answers: [answer, answer] })).status).toBe(400);
    expect((await send('nonsense')).status).toBe(400);
    expect((await send({ answers: [answer] })).status).toBe(200);
    expect(await result).toEqual([answer]);
  });

  it('passes a GPU failure back to the caller', async () => {
    const alice = await machine('alice', ['chatterbox']);
    const result = runOwnGpuJob('alice', 'chatterbox', {
      text: 'hi',
      voice: '',
      speed: 1,
      exaggeration: 0.5,
      seed: 1,
    });
    const job = await next(alice.token, ['chatterbox']);
    await call(
      'POST',
      `/jobs/${job.id}/fail`,
      alice.token,
      { error: 'CUDA out of memory' },
      {
        'x-loar-lease': job.leaseId,
      }
    );
    // A failed own job may be retried by the store; cancel so the wait ends.
    await gpuStore().cancelJob(job.id);
    await expect(result).rejects.toThrow();
  });
});
