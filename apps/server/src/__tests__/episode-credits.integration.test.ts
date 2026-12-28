/**
 * Paying for script-to-episode with credits, against a REAL Firestore emulator
 * and REAL ffmpeg. Only the video provider, uploads and key store are faked.
 *
 * Needs `firebase emulators:start --only firestore --project loar-db` and
 * ffmpeg; skips itself when either is missing.
 */
import './_real-firebase';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import net from 'net';
import { tmpdir } from 'os';
import { join } from 'path';

const h = vi.hoisted(() => ({
  ownKeys: new Set<string>(),
  clipPath: '',
  providerUrl: 'https://ark.volces.com/signed.mp4',
  calls: [] as any[],
  /** Runs before each provider call; throw to fail the clip. */
  onCall: null as null | ((n: number) => unknown),
}));

vi.mock('../services/bytedance', () => ({
  bytedanceService: {
    generateVideo: async (options: any) => {
      if (!options.apiKey) {
        // As the real service does.
        const { NoKeyAvailableError } = await import('../services/provider-keys');
        throw new NoKeyAvailableError('bytedance');
      }
      h.calls.push(options);
      await h.onCall?.(h.calls.length);
      return { id: `task-${h.calls.length}`, status: 'completed', videoUrl: h.providerUrl };
    },
  },
}));
vi.mock('../services/provider-keys/store', async (original) => ({
  ...(await original<object>()),
  exists: async (_uid: string, provider: string) => h.ownKeys.has(provider),
  loadPlaintext: async (_uid: string, provider: string) => `own-${provider}`,
  listForUser: async () => [...h.ownKeys].map((provider) => ({ provider, enabled: true })),
}));
vi.mock('../services/storage', () => ({
  getStorageManager: () => ({
    upload: async (_: Buffer, name: string) => ({
      contentHash: 'hash',
      uploads: [{ url: name.endsWith('.mp4') ? h.clipPath : 'https://cdn.test/frame.jpg' }],
    }),
  }),
}));
vi.mock('../lib/gallery-publish', () => ({ publishToGallery: async () => {} }));
vi.mock('../services/cost-tracker', async (original) => ({
  ...(await original<object>()),
  assertCostCeiling: () => {},
  withSpendHold: (_hold: unknown, run: () => unknown) => run(),
  recordProviderCost: async () => {},
}));

import { createAuthCaller } from './helpers';
import { db } from '../lib/firebase';
import { recoverScriptJob } from '../routers/episodes/episodes.routes';

const emulatorUp = await new Promise<boolean>((resolve) => {
  const s = net.connect(8080, '127.0.0.1');
  s.once('connect', () => (s.destroy(), resolve(true)));
  s.once('error', () => resolve(false));
});
const haveFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

const universeId = 'episode-credits-universe';
const script = 'Mira opens the vault.\n\nShe steps into the light.\n\nThe door closes.';
let uid: string;
const caller = () => createAuthCaller({ uid, address: '0xaaaa' });
const setBalance = (balance: number) =>
  db!.collection('userCredits').doc(uid).set({ balance, totalSpent: 0 });
const balance = async () =>
  (await db!.collection('userCredits').doc(uid).get()).data()?.balance as number;
const quote = (over: object = {}) =>
  caller().episodes.quoteScript({ universeId, sceneCount: 3, ...over });
const start = (over: object = {}) =>
  caller().episodes.generateFromScript({ universeId, title: 'Pilot', script, ...over });

async function until(jobId: string, statuses: string[]) {
  return vi.waitFor(
    async () => {
      const job = await caller().episodes.scriptJobStatus({ jobId });
      expect(statuses).toContain(job.status);
      return job;
    },
    { timeout: 25_000, interval: 100 }
  );
}
const finish = (jobId: string) => until(jobId, ['completed', 'failed', 'aborted']);

describe.skipIf(!emulatorUp || !haveFfmpeg)('episodes paid in credits', { timeout: 30_000 }, () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'episode-credits-'));
    h.clipPath = join(dir, 'clip.mp4');
    const source = 'color=c=red:s=64x64:d=1';
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', source, '-pix_fmt', 'yuv420p', h.clipPath], {
      stdio: 'ignore',
    });
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url === h.providerUrl
        ? new Response(new Uint8Array(readFileSync(h.clipPath)))
        : realFetch(url, init)
    );
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    uid = `u-${randomUUID()}`;
    h.ownKeys.clear();
    h.calls.length = 0;
    h.onCall = null;
    vi.stubEnv('CREDITS_ENABLED', 'true');
    vi.stubEnv('FAL_KEY', '');
    vi.stubEnv('BYTEDANCE_API_KEY', 'loar-server-key');
    await db!.collection('cinematicUniverses').doc(universeId).set({ name: 'Orion', creator: uid });
    await setBalance(10_000);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('charges exactly the quoted price and runs on the server key', async () => {
    const price = await quote();
    expect(price).toMatchObject({ payment: 'credits', balance: 10_000 });
    expect(price.totalCredits).toBeGreaterThan(0);

    const { jobId } = await start();
    const job = await finish(jobId);
    expect(job).toMatchObject({ status: 'completed', creditsUsed: price.totalCredits });
    expect(await balance()).toBe(10_000 - price.totalCredits);
    expect(h.calls.map((c) => c.apiKey)).toEqual(Array(3).fill('loar-server-key'));
    // Nothing left open for a restart to refund by mistake.
    const doc = (await db!.collection('scriptToEpisodeJobs').doc(jobId).get()).data();
    expect(doc?.openReservationId).toBeUndefined();
  });

  it("never charges a creator's own key", async () => {
    h.ownKeys.add('bytedance');
    expect(await quote()).toMatchObject({ payment: 'own_key', totalCredits: 0 });
    expect(await finish((await start()).jobId)).toMatchObject({
      status: 'completed',
      creditsUsed: 0,
    });
    expect(await balance()).toBe(10_000);
    expect(h.calls[0].apiKey).toBe('own-bytedance');
  });

  it('does not switch to credits when the key is removed part-way', async () => {
    h.ownKeys.add('bytedance');
    h.onCall = (n) => n === 1 && h.ownKeys.clear();
    const { jobId } = await start();
    await until(jobId, ['awaiting_intervention']);
    expect(await balance()).toBe(10_000);
    await caller().episodes.controlJob({ jobId, action: 'abort' });
    await finish(jobId);
  });

  it('refuses before any work when the balance is short', async () => {
    const { totalCredits } = await quote();
    await setBalance(totalCredits - 1);
    await expect(start()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      cause: { name: 'InsufficientCreditsError' },
    });
    expect(h.calls).toHaveLength(0);
    expect(await balance()).toBe(totalCredits - 1);
  });

  it('is unavailable without a key while credits are off', async () => {
    vi.stubEnv('CREDITS_ENABLED', '');
    expect(await quote()).toMatchObject({ payment: 'unavailable', totalCredits: 0 });
    await expect(start()).rejects.toMatchObject({ cause: { name: 'NoKeyAvailableError' } });
    expect(h.calls).toHaveLength(0);
  });

  it('never sells a clip on a model without a per-second price', async () => {
    vi.stubEnv('FAL_KEY', 'loar-fal-key');
    const flat = { routingMode: 'manual' as const, selectedModelId: 'wan25-t2v' };
    expect(await quote({ ...flat, mode: 'independent' })).toMatchObject({ payment: 'unavailable' });
  });

  it('charges nothing for failed clips', async () => {
    const one = await quote({ sceneCount: 1 });
    // Scene 2 fails both of its tries.
    h.onCall = (n) => {
      if (n === 2 || n === 3) throw new Error('provider down');
    };
    const { jobId } = await start({ mode: 'independent' });
    // Skip the 10s wait before the second try.
    await vi.waitFor(
      async () => {
        const job = await caller().episodes.scriptJobStatus({ jobId });
        expect(job.clipResults[1].retryStatus).toBe('backing_off');
      },
      { timeout: 15_000 }
    );
    await caller().episodes.controlJob({ jobId, action: 'retry' });
    const job = await finish(jobId);
    expect(job.clipResults.map((c) => c.status)).toEqual(['completed', 'failed', 'completed']);
    expect(job.creditsUsed).toBe(one.totalCredits * 2);
    expect(await balance()).toBe(10_000 - one.totalCredits * 2);
  });

  it('pauses instead of retrying when credits run out part-way', async () => {
    h.onCall = (n) => n === 1 && setBalance(0);
    const { jobId } = await start();
    const job = await until(jobId, ['awaiting_intervention']);
    expect(job.clipResults[1].error).toContain('Insufficient credits');
    expect(h.calls).toHaveLength(1);

    await setBalance(10_000);
    await caller().episodes.controlJob({ jobId, action: 'retry' });
    expect((await finish(jobId)).status).toBe('completed');
  });

  describe('after a server restart', () => {
    /** Finish a job, then rewind it to look as if the process died in scene 3. */
    async function diedInLastScene(scene: Record<string, unknown>, over: object = {}) {
      const { jobId } = await start();
      await finish(jobId);
      h.calls.length = 0;
      await db!
        .collection('scriptToEpisodeJobs')
        .doc(jobId)
        .update({
          status: 'generating',
          'clipResults.2': { index: 2, status: 'generating', retried: false, ...scene },
          heartbeatAt: Date.now() - 10 * 60_000,
          ...over,
        });
      return jobId;
    }

    it('refunds the clip that was in progress, then charges for its replacement', async () => {
      const { reserve } = await import('../services/credits');
      const jobId = await diedInLastScene({});
      const before = await balance();
      const { reservationId } = await reserve({
        userId: uid,
        modelId: 'seedance2-i2v',
        provider: 'bytedance',
        estimatedCredits: 50,
        creditsPayable: true,
      });
      expect(await balance()).toBe(before - 50);
      await db!
        .collection('scriptToEpisodeJobs')
        .doc(jobId)
        .update({ openReservationId: reservationId });

      const used = (await caller().episodes.scriptJobStatus({ jobId })).creditsUsed;
      expect(await recoverScriptJob(jobId)).toBe('resumed');
      const job = await finish(jobId);
      expect(h.calls).toHaveLength(1);
      expect(await balance()).toBe(before - (job.creditsUsed - used));
    });

    it('reuses a clip that was already paid for', async () => {
      const take = {
        videoUrl: 'https://cdn.test/paid.mp4',
        generationId: 'paid',
        modelId: 'seedance2-i2v',
        lastFrameUrl: null,
      };
      const jobId = await diedInLastScene({ take });
      const before = await balance();
      expect(await recoverScriptJob(jobId)).toBe('resumed');
      const job = await finish(jobId);
      expect(job.status).toBe('completed');
      expect(job.clipResults[2].videoUrl).toBe(take.videoUrl);
      expect(h.calls).toHaveLength(0);
      expect(await balance()).toBe(before);
    });
  });
});
