/**
 * Shared GPUs: who may run a paid clip, and that money only moves once, against
 * a real Firestore emulator. Skips when nothing listens on 127.0.0.1:8080.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Stripe from 'stripe';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { PROJECT, HOST, queueAdd, scan } = vi.hoisted(() => {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  process.env.GPU_COMMUNITY_ENABLED = 'true'; // read when the model registry loads
  return {
    PROJECT: `loar-shared-gpu-${process.pid}`, // so two runs can't wipe each other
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
  getGenerationQueue: () => ({ add: queueAdd, getJob: async () => null }),
}));
vi.mock('../lib/upload-gate', async (original) => ({
  ...(await original<typeof import('../lib/upload-gate')>()),
  assertUploadSafe: scan,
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

vi.unmock('../routers/credits/stripe.routes'); // the shared setup stubs it out

import { db } from '../lib/firebase';
import { UploadBlockedError } from '../lib/upload-gate';
import { gpuAgentRoutes } from '../routes/gpu-agent';
import { stripeWebhookRoutes } from '../routes/stripe-webhook';
import {
  assertPromptShareable,
  assertShareable,
  communityTerms,
  DEFAULT_LIMITS,
  enqueueGpuGeneration,
  gpuStore,
  MAX_ATTEMPTS,
} from '../services/gpu-agent';

const up = await fetch(HOST).then(
  (r) => r.ok,
  () => false
);
const money = () => gpuStore().money;
const past = () => new Date(Date.now() - 1000);
const PRICE = 12_500;
const HOST_CUT = 10_000;

const dir = mkdtempSync(join(tmpdir(), 'loar-shared-gpu-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
/** A real clip, because paid results are probed. Defaults to what jobs here ask for. */
function clip(size = '832x480', frames = 49): Buffer {
  const file = join(dir, `${size}-${frames}.mp4`);
  execFileSync('ffmpeg', [
    ...['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=${size}:r=24`],
    ...['-frames:v', String(frames), '-pix_fmt', 'yuv420p', file],
  ]);
  return readFileSync(file);
}

const call = (method: string, path: string, token: string, body: unknown = {}, headers = {}) =>
  gpuAgentRoutes.request(path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...headers },
    body:
      method === 'GET'
        ? undefined
        : Buffer.isBuffer(body)
          ? new Uint8Array(body)
          : JSON.stringify(body),
  });
const claim = async (token: string) => {
  const res = await call('POST', '/claim', token, {
    workflows: ['wan22-5b-t2v', 'wan22-5b-fast-t2v'],
  });
  return ((await res.json()) as any).job;
};
const lease = (job: any) => ({ 'x-loar-lease': job.leaseId });
const upload = (token: string, job: any, bytes = clip()) =>
  call('PUT', `/jobs/${job.id}/result`, token, bytes, lease(job));
const fail = (token: string, job: any) =>
  call('POST', `/jobs/${job.id}/fail`, token, { error: 'secret host detail' }, lease(job));

async function pair(ownerUid: string) {
  const { deviceCode, userCode } = await gpuStore().requestConnect('box');
  await gpuStore().decideConnect(ownerUid, userCode, true);
  const res = await gpuStore().pollConnect(deviceCode);
  if (res.status !== 'approved') throw new Error(res.status);
  return res;
}
/** An approved host with one online, shared GPU. */
async function host(uid: string) {
  await money().requestHosting(uid, `${uid}@example.test`);
  await money().updateHost(uid, { status: 'approved' }, 'admin');
  const gpu = await pair(uid);
  await gpuStore().setShared(uid, gpu.agentId, true);
  return gpu;
}
const fund = (uid: string, cents = 500) =>
  money().grant(`fund-${uid}`, uid, cents, 'admin', 'test');

async function order(id: string, userId = 'alice', input: Record<string, unknown> = {}) {
  await db.collection('videoGenerations').doc(id).set({ userId, status: 'queued' });
  await enqueueGpuGeneration({
    generationId: id,
    userId,
    input: { prompt: 'a fox', durationSec: 2, resolution: '480p', ...input },
    finalModelId: 'shared-wan-t2v',
    provider: 'gpu-community',
    creditsCharged: 0,
    fiatPriceUsd: 0.0125,
    loarPriceUsd: 0.0125,
    providerCostUsd: 0.01,
    reasonCode: 'manual_user_selection',
    originalPrompt: 'a fox',
  });
}
const doc = async (col: string, id: string) =>
  (await db.collection(col).doc(id).get()).data() as any;

/** Balance as expected, and equal to the sum of the user's ledger. */
async function expectBalance(uid: string, availableMicros: number, heldMicros = 0) {
  expect(await money().wallet(uid)).toEqual({ availableMicros, heldMicros });
  const lines = await db.collection('gpuLedger').where('uid', '==', uid).get();
  expect(lines.docs.reduce((sum, d) => sum + d.data().micros, 0)).toBe(availableMicros);
}
const START = 5_000_000;

describe.skipIf(!up)('shared GPUs', () => {
  beforeEach(async () => {
    queueAdd.mockClear();
    scan.mockReset();
    vi.stubEnv('GPU_COMMUNITY_ENABLED', 'true');
    await fetch(`${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
      method: 'DELETE',
    });
  });

  it('holds the price, then pays the host once the clip is stored', async () => {
    await fund('alice');
    const bob = await host('bob');
    await order('g1');
    await expectBalance('alice', START - PRICE, PRICE);

    const job = await claim(bob.token);
    expect(job).toMatchObject({ id: 'g1', shared: true, workflow: 'wan22-5b-fast-t2v' });
    expect(JSON.stringify(job)).not.toContain('alice');
    expect((await upload(bob.token, job)).status).toBe(200);
    expect((await upload(bob.token, job)).status).toBe(409);

    await expectBalance('alice', START - PRICE, 0);
    expect(await money().hostEarnings('bob')).toEqual({
      clips: 1,
      waiting: HOST_CUT,
      ready: 0,
      disputed: 0,
      paid: 0,
      hourly: 0, // no render time was reported
    });
    expect(queueAdd).toHaveBeenCalledOnce();
  });

  it('refuses a clip the creator cannot afford, even when ordering twice at once', async () => {
    await expect(order('g0')).rejects.toThrow('balance');
    expect(await doc('gpuJobs', 'g0')).toBeUndefined();
    await fund('alice', 2); // enough for one clip
    const results = await Promise.allSettled([order('g1'), order('g2')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await expectBalance('alice', 20_000 - PRICE, PRICE);
  });

  it('only goes to approved hosts who opted in, and never to the creator', async () => {
    await fund('alice');
    const own = await host('alice'); // approved and shared, but her own clip
    const unshared = await pair('carol');
    await order('g1');
    expect(await claim(own.token)).toBeNull();
    expect(await claim(unshared.token)).toBeNull();
    await expect(gpuStore().setShared('carol', unshared.agentId, true)).rejects.toThrow('approved');
    await expect(gpuStore().setShared('mallory', own.agentId, true)).rejects.toThrow('not found');

    const bob = await host('bob');
    expect(await gpuStore().hasOnlineHost('alice')).toBe(false); // never polled
    await money().updateHost('bob', { status: 'suspended' }, 'admin');
    expect(await claim(bob.token)).toBeNull();
    expect(await gpuStore().hasOnlineHost('alice')).toBe(false);
    await money().updateHost('bob', { status: 'approved' }, 'admin');
    vi.stubEnv('GPU_COMMUNITY_ENABLED', 'false');
    expect(await claim(bob.token)).toBeNull();
    vi.stubEnv('GPU_COMMUNITY_ENABLED', 'true');
    expect(await gpuStore().hasOnlineHost('alice')).toBe(true);
    expect((await claim(bob.token)).id).toBe('g1');
  });

  it("runs a host's own clips first", async () => {
    await fund('alice');
    const bob = await host('bob');
    await order('paid');
    await gpuStore().createJob({
      generationId: 'own',
      ownerUid: 'bob',
      workflow: 'wan22-5b-t2v',
      params: { prompt: 'x', negativePrompt: '', width: 832, height: 480, length: 49, seed: 1 },
    });
    expect(await claim(bob.token)).toMatchObject({ id: 'own', shared: false });
    expect((await claim(bob.token)).id).toBe('paid');
  });

  it('tries a different host after a failure, then refunds', async () => {
    await fund('alice');
    const hosts = [await host('h1'), await host('h2'), await host('h3')];
    expect(hosts).toHaveLength(MAX_ATTEMPTS);
    await order('g1');
    for (const [i, h] of hosts.entries()) {
      const job = await claim(h.token);
      expect(job.id).toBe('g1');
      expect((await fail(h.token, job)).status).toBe(200);
      expect(await claim(h.token)).toBeNull();
      if (i < hosts.length - 1) await expectBalance('alice', START - PRICE, PRICE);
    }
    await expectBalance('alice', START);
    const gen = await doc('videoGenerations', 'g1');
    expect(gen.status).toBe('failed');
    expect(gen.failureReason).toContain('not charged');
    expect(gen.failureReason).not.toContain('secret');
  });

  it('refunds when the creator cancels, before or during a render', async () => {
    await fund('alice');
    const bob = await host('bob');
    const cancel = (id: string) =>
      db.collection('videoGenerations').doc(id).update({ status: 'cancelled' });

    await order('queued');
    await cancel('queued');
    await gpuStore().cancelJob('queued');
    await gpuStore().cancelJob('queued');
    await expectBalance('alice', START);

    await order('running');
    const job = await claim(bob.token);
    await cancel('running'); // the cancel hook itself was lost
    expect((await upload(bob.token, job)).status).toBe(409);
    await expectBalance('alice', START);
    expect((await money().hostEarnings('bob')).clips).toBe(0);
  });

  it('refunds a clip nobody rendered in time', async () => {
    await fund('alice');
    await order('g1');
    await db.collection('gpuJobs').doc('g1').update({ deadlineAt: past() });
    const [dead] = await gpuStore().sweep();
    expect(dead.error).toContain('not charged');
    expect(await gpuStore().sweep()).toEqual([]);
    await expectBalance('alice', START);
  });

  it('does not pay for the wrong size, the wrong length, or an unsafe clip', async () => {
    await fund('alice');
    const bob = await host('bob');
    await order('g1');
    const job = await claim(bob.token);
    expect((await upload(bob.token, job, clip('416x240'))).status).toBe(422);
    expect((await upload(bob.token, job, clip('832x480', 12))).status).toBe(422);
    await expectBalance('alice', START - PRICE, PRICE);

    scan.mockRejectedValueOnce(new UploadBlockedError('blocked', 'CSAM_BLOCKED'));
    expect((await upload(bob.token, job)).status).toBe(422);
    await expectBalance('alice', START);
    const carol = await host('carol');
    expect(await claim(carol.token)).toBeNull(); // not passed on to another host
    expect((await money().hostEarnings('bob')).clips).toBe(0);
  });

  it('keeps private and unsafe work off shared GPUs', async () => {
    await db.collection('cinematicUniverses').doc('0xpub').set({ name: 'p' });
    await db.collection('cinematicUniverses').doc('0xpriv').set({ isPrivate: true });
    const base = { prompt: 'a fox', mode: 'text_to_video' };
    const ok = (extra: Record<string, unknown>) => assertShareable(db, { ...base, ...extra });
    await ok({ universeId: '0xPUB', castMemberIds: [] });
    for (const extra of [
      { universeId: '0xPRIV' },
      { universeId: '0xmissing' },
      { mode: 'image_to_video' },
      { imageUrl: 'https://x.test/a.png' },
      { castMemberIds: ['c'] },
      { entityId: 'e' },
      { prompt: 'a naked person' },
      { negativePrompt: 'nsfw' },
    ]) {
      await expect(ok(extra), JSON.stringify(extra)).rejects.toThrow();
    }
    expect(() => assertPromptShareable('grapes in Essex, a sword fight')).not.toThrow();
  });

  it('freezes a reported clip until an admin decides', async () => {
    await fund('alice');
    const bob = await host('bob');
    for (const id of ['g1', 'g2']) {
      await order(id);
      expect((await upload(bob.token, await claim(bob.token))).status).toBe(200);
    }
    await expect(money().reportClip('g1', 'mallory', 'bad')).rejects.toThrow('not found');
    await money().reportClip('g1', 'alice', 'just noise');
    await money().reportClip('g2', 'alice', 'meh');
    expect(await money().hostEarnings('bob')).toMatchObject({ waiting: 0, disputed: 2 * HOST_CUT });

    await money().resolveReport('g1', 'refund', 'admin');
    await expect(money().resolveReport('g1', 'refund', 'admin')).rejects.toThrow('closed');
    await money().resolveReport('g2', 'release', 'admin');
    await expect(money().reportClip('g2', 'alice', 'again')).rejects.toThrow('already');
    await expectBalance('alice', START - PRICE);
    expect(await money().hostEarnings('bob')).toMatchObject({ waiting: HOST_CUT, disputed: 0 });
  });

  it('pays only cleared hosts, only past the hold, and only once', async () => {
    await fund('alice');
    const bob = await host('bob');
    for (const id of ['g1', 'g2']) {
      await order(id);
      await upload(bob.token, await claim(bob.token));
    }
    const pay = (expectedMicros: number, reference: string) =>
      money().recordPayout({ hostUid: 'bob', expectedMicros, reference, adminUid: 'admin' });
    await expect(pay(HOST_CUT, 'r1')).rejects.toThrow('tax form');
    await money().updateHost('bob', { taxForm: true, sanctionsCheck: true }, 'admin');
    await expect(pay(HOST_CUT, 'r1')).rejects.toThrow('changed'); // still in the hold

    await db.collection('gpuEarnings').doc('g1').update({ availableAt: past() });
    expect((await money().adminOverview()).hosts[0].payableMicros).toBe(HOST_CUT);
    await expect(money().reportClip('g1', 'alice', 'late')).rejects.toThrow('7 days');
    const twice = await Promise.allSettled([pay(HOST_CUT, 'r1'), pay(HOST_CUT, 'r2')]);
    expect(twice.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await money().hostEarnings('bob')).toMatchObject({ paid: HOST_CUT, waiting: HOST_CUT });
    const [payout] = (await money().hostHistory('bob')).payouts;
    expect(payout).toMatchObject({ micros: HOST_CUT, reference: expect.stringMatching(/^r[12]$/) });
  });

  it("keeps to a host's size, daily and busy limits", async () => {
    await fund('alice');
    const bob = await host('bob');
    const limit = (over: object) =>
      gpuStore().setLimits('bob', bob.agentId, { ...DEFAULT_LIMITS, ...over });
    await expect(gpuStore().setLimits('mallory', bob.agentId, DEFAULT_LIMITS)).rejects.toThrow(
      'not found'
    );
    await limit({ maxSize: '480p', dailyClips: 1 });
    await order('big', 'alice', { resolution: '720p' });
    expect(await claim(bob.token)).toBeNull();
    const big = { width: 1280, height: 704 };
    expect(await gpuStore().hasOnlineHost('alice', big)).toBe(false);
    expect(await gpuStore().hasOnlineHost('alice', { width: 832, height: 480 })).toBe(true);
    expect(await gpuStore().waitingClips()).toBe(1);

    await order('g1');
    await order('g2');
    const busy = await call('POST', '/claim', bob.token, {
      workflows: ['wan22-5b-fast-t2v'],
      busy: true,
    });
    expect(((await busy.json()) as any).job).toBeNull();
    expect(await gpuStore().hasOnlineHost('alice')).toBe(false);

    const job = await claim(bob.token);
    expect(job.id).toBe('g1');
    const put = await call('PUT', '/jobs/g1/result', bob.token, clip(), {
      ...lease(job),
      'x-loar-render-ms': '100000',
    });
    expect(put.status).toBe(200);
    expect(await claim(bob.token)).toBeNull(); // one a day
    expect((await gpuStore().listAgents('bob'))[0]).toMatchObject({
      idle: 'daily-limit',
      sharedDone: 1,
    });
    await limit({});
    expect((await claim(bob.token)).id).toBe('big');

    const info = (await (await call('GET', '/host', bob.token, undefined)).json()) as any;
    // $0.01 for 100 seconds of work is $0.36 an hour.
    expect(info).toMatchObject({ status: 'approved', shared: true, earnings: { hourly: 360_000 } });
    const history = await money().hostHistory('bob');
    expect(history.clips).toMatchObject([
      { jobId: 'g1', micros: HOST_CUT, state: 'held', renderMs: 100_000, width: 832 },
    ]);
    expect(JSON.stringify(history)).not.toContain('alice');
  });

  it('stops offering clips to a GPU that keeps failing, and tells its owner once', async () => {
    await fund('alice');
    const bob = await host('bob');
    for (const id of ['g1', 'g2', 'g3', 'g4']) await order(id);
    for (let i = 0; i < 3; i++) await fail(bob.token, await claim(bob.token));
    expect(await claim(bob.token)).toBeNull();
    expect((await gpuStore().listAgents('bob'))[0]).toMatchObject({
      idle: 'failing',
      sharedFailed: 3,
      lastFailure: 'Your GPU reported: secret host detail',
    });
    const notes = await db.collection('notifications').where('recipientUid', '==', 'bob').get();
    expect(notes.size).toBe(1);

    await gpuStore().setShared('bob', bob.agentId, true); // "Try again"
    const job = await claim(bob.token);
    expect(job.id).toBe('g4');
    expect((await upload(bob.token, job)).status).toBe(200);
    expect((await gpuStore().listAgents('bob'))[0]).toMatchObject({ idle: null, sharedDone: 1 });
  });

  it('falls back to safe prices when configuration is nonsense', () => {
    vi.stubEnv('GPU_COMMUNITY_HOST_SHARE_PERCENT', '800');
    vi.stubEnv('GPU_COMMUNITY_PRICE_720P_USD', 'free');
    expect(communityTerms('720p')).toEqual({ priceMicros: 25_000, hostMicros: 20_000 });
    vi.stubEnv('GPU_COMMUNITY_HOST_SHARE_PERCENT', '70');
    expect(communityTerms('480p')).toEqual({ priceMicros: 12_500, hostMicros: 8_750 });
    vi.unstubAllEnvs();
  });

  describe('card top-ups', () => {
    const secret = 'whsec_test';
    const send = (type: string, object: Record<string, unknown>) => {
      const payload = JSON.stringify({ id: 'evt', object: 'event', type, data: { object } });
      const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
      return stripeWebhookRoutes.request('/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body: payload,
      });
    };
    const metadata = { kind: 'gpu_topup', userId: 'alice' };
    const paid = () =>
      send('payment_intent.succeeded', {
        id: 'pi_1',
        currency: 'usd',
        amount: 1000,
        amount_received: 1000,
        metadata,
      });
    const refunded = (cents: number) =>
      send('charge.refunded', {
        id: 'ch_1',
        payment_intent: 'pi_1',
        amount_refunded: cents,
        metadata,
      });
    beforeEach(() => {
      vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_x');
      vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    });

    it('credits once however often Stripe retries', async () => {
      const all = await Promise.all([paid(), paid(), paid()]);
      expect(all.some((r) => r.status === 200)).toBe(true);
      expect((await paid()).status).toBe(200);
      await expectBalance('alice', 10_000_000);
    });

    it('takes back partial refunds, then the rest on a dispute', async () => {
      expect((await refunded(400)).status).toBe(500); // before the credit: retry later
      await paid();
      await refunded(400);
      await refunded(400);
      await expectBalance('alice', 6_000_000);
      await refunded(700);
      await expectBalance('alice', 3_000_000);
      await send('charge.dispute.created', { id: 'dp_1', payment_intent: 'pi_1' });
      await expectBalance('alice', 0);
    });
  });

  it('works through generation.generate, and refunds on cancel', async () => {
    const uid = '0x00000000000000000000000000000000000a11ce';
    const { createAuthCaller } = await import('./helpers');
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
    const caller = createAuthCaller({ uid, address: uid });
    const generate = async () => {
      await new Promise((r) => setTimeout(r, 2_050)); // per-user throttle
      return caller.generation.generate({
        prompt: 'a fox',
        mode: 'text_to_video',
        routingMode: 'manual',
        selectedModelId: 'shared-wan-t2v',
        durationSec: 2,
        resolution: '720p',
      } as any) as Promise<any>;
    };
    await expect(generate()).rejects.toThrow('No shared GPU is online');
    const bob = await host('bob');
    expect(await claim(bob.token)).toBeNull();
    await expect(generate()).rejects.toThrow('balance');
    await fund(uid);
    const res = await generate();
    expect(res).toMatchObject({ status: 'queued', fiatPriceUsd: 0.025 });
    await expectBalance(uid, START - 25_000, 25_000);
    await caller.generation.cancel({ jobId: res.generationId });
    await expectBalance(uid, START);

    vi.stubEnv('GPU_COMMUNITY_ENABLED', 'false');
    await expect(generate()).rejects.toThrow('not available');
    await expect(caller.gpu.requestHosting({ contact: 'abc', acceptTerms: true })).rejects.toThrow(
      'not available'
    );
    await expect(caller.gpu.admin.overview()).rejects.toThrow();
  }, 60_000);
});
