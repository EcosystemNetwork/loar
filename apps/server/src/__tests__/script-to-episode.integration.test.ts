/**
 * Script-to-episode end to end through the router: a REAL Firestore emulator
 * and REAL ffmpeg, with only the video provider, uploads and ledger faked.
 *
 * Needs `firebase emulators:start --only firestore --project loar-db` and
 * ffmpeg; skips itself when either is missing.
 */
import './_real-firebase';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import net from 'net';
import { tmpdir } from 'os';
import { join } from 'path';

const h = vi.hoisted(() => ({
  keys: {} as Record<string, string>,
  clipPath: '',
  providerUrl: 'https://ark.volces.com/signed.mp4',
  calls: [] as any[],
  frames: 0,
}));

vi.mock('../services/bytedance', () => ({
  bytedanceService: {
    generateVideo: async (options: any) => {
      h.calls.push(options);
      return { id: `task-${h.calls.length}`, status: 'completed', videoUrl: h.providerUrl };
    },
  },
}));
// The clip is a local file here, which the real download guard refuses.
vi.mock('../lib/ffmpeg-input', async (original) => ({
  ...((await original()) as object),
  downloadMediaForFfmpeg: async (path: string) => ({ path, cleanup: async () => {} }),
}));
vi.mock('../lib/byok', () => ({
  resolveProviderKey: async (uid: string | undefined, provider: string) =>
    uid === 'script-creator' ? h.keys[provider] : undefined,
}));
vi.mock('../services/provider-keys/usability', async (original) => ({
  ...(await original<object>()),
  getByokProviderSet: async () => new Set(Object.keys(h.keys)),
}));
vi.mock('../services/storage', () => ({
  getStorageManager: () => ({
    // Stored clips resolve to a local file so ffmpeg can read them back.
    upload: async (_: Buffer, name: string) => ({
      contentHash: 'hash',
      uploads: [
        { url: name.endsWith('.mp4') ? h.clipPath : `https://cdn.test/frame-${h.frames++}.jpg` },
      ],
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

const creator = () => createAuthCaller({ uid: 'script-creator', address: '0xaaaa' });
const universeId = 'script-test-universe';
const script = 'Mira opens the vault.\n\nShe steps into the light.\n\nThe door closes.';
const portrait = 'https://cdn.test/mira.png';
const wikiPortrait = 'https://cdn.test/mira-wiki.png';

async function finish(jobId: string) {
  return vi.waitFor(
    async () => {
      const job = await creator().episodes.scriptJobStatus({ jobId });
      expect(['completed', 'failed', 'aborted']).toContain(job.status);
      return job;
    },
    { timeout: 25_000, interval: 100 }
  );
}

describe.skipIf(!emulatorUp || !haveFfmpeg)('script to episode', { timeout: 30_000 }, () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'script-episode-'));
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
    h.keys = { bytedance: 'creator-key' };
    h.calls.length = 0;
    h.frames = 0;
    await db!.collection('cinematicUniverses').doc(universeId).set({
      name: 'Orion',
      description: 'A drowned kingdom beneath two moons.',
      creator: 'script-creator',
    });
    await db!
      .collection('castMembers')
      .doc('script-test-mira')
      .set({ universeId, name: 'Mira', referenceImageUrls: [portrait] });
    await db!.collection('entities').doc('script-test-entity').set({
      universeAddress: universeId,
      kind: 'person',
      name: 'Mira',
      description: 'Heir to a drowned kingdom.',
      imageUrl: wikiPortrait,
    });
  });

  it("turns a script into an episode with the creator's key, canon, cast and a frame chain", async () => {
    const { jobId } = await creator().episodes.generateFromScript({
      universeId,
      title: 'Pilot',
      script,
      castMemberIds: ['script-test-mira'],
    });
    const job = await finish(jobId);

    expect(job.error).toBeUndefined();
    expect(job.status).toBe('completed');
    expect(job.clipResults.map((c) => c.status)).toEqual(['completed', 'completed', 'completed']);

    expect(h.calls).toHaveLength(3);
    for (const call of h.calls) {
      expect(call.apiKey).toBe('creator-key');
      expect(call.prompt).toContain('Heir to a drowned kingdom');
    }
    // Scene 1 is conditioned on the cast; later scenes on the previous frame.
    expect(h.calls[0]).toMatchObject({
      mode: 'reference_to_video',
      referenceImages: [{ url: portrait }, { url: wikiPortrait }],
    });
    for (const i of [1, 2]) {
      expect(h.calls[i]).toMatchObject({
        mode: 'image_to_video',
        imageUrl: `https://cdn.test/frame-${i - 1}.jpg`,
      });
      expect(h.calls[i].referenceImages).toBeUndefined();
    }

    const episode: any = await creator().episodes.get({ episodeId: job.episodeId! });
    expect(episode.clips.map((c: any) => c.label)).toEqual(script.split('\n\n'));
    // Our stored copy, not the provider's expiring URL.
    for (const clip of episode.clips) expect(clip.videoUrl).toBe(h.clipPath);
  });

  it('keeps independent scenes unchained, with the cast in each', async () => {
    const { jobId } = await creator().episodes.generateFromScript({
      universeId,
      title: 'Pilot',
      script,
      mode: 'independent',
      castMemberIds: ['script-test-mira'],
    });
    expect((await finish(jobId)).status).toBe('completed');
    for (const call of h.calls) expect(call.referenceImages[0].url).toBe(portrait);
  });

  it('refuses before starting when the creator has no provider key', async () => {
    h.keys = {};
    await expect(
      creator().episodes.generateFromScript({ universeId, title: 'Pilot', script })
    ).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { name: 'NoKeyAvailableError' } });
    expect(h.calls).toHaveLength(0);
  });

  it('keeps every scene of a long script', async () => {
    const long = ['a', 'b', 'c'].map((c) => c.repeat(6000)).join('\n\n');
    const { jobId } = await creator().episodes.generateFromScript({
      universeId,
      title: 'Pilot',
      script: long,
    });
    expect((await finish(jobId)).status).toBe('completed');
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2].prompt).toContain('c'.repeat(6000));
  });

  it('asks for sound only when told to', async () => {
    const start = (audio?: boolean) =>
      creator().episodes.generateFromScript({ universeId, title: 'Pilot', script: 'One.', audio });
    await finish((await start(true)).jobId);
    await finish((await start()).jobId);
    expect(h.calls.map((c) => c.audio)).toEqual([true, undefined]);
  });

  describe('universe generation rules', () => {
    const setRules = (rules: Record<string, unknown>) =>
      db!.collection('universeGenConfigs').doc(universeId).set(rules);
    const start = (over: object = {}) =>
      creator().episodes.generateFromScript({ universeId, title: 'P', script: 'One.', ...over });

    it('adds the prompt rules to each scene', async () => {
      await setRules({
        defaultPromptPrefix: 'Ink wash.',
        defaultPromptSuffix: 'No neon.',
        negativePrompts: ['cars'],
      });
      await finish((await start()).jobId);
      expect(h.calls[0].prompt).toContain('Ink wash. One. No neon.');
      expect(h.calls[0].negativePrompt).toBe('cars');
    });

    it('refuses blocked models and people who are not whitelisted', async () => {
      await setRules({ blockedModelIds: ['seedance2-t2v'] });
      await expect(
        start({ routingMode: 'manual', selectedModelId: 'seedance2-t2v' })
      ).rejects.toThrow('blocked in this universe');

      await setRules({ accessType: 'WHITELISTED', whitelistedAddresses: ['0xcccc'] });
      const stranger = createAuthCaller({ uid: 'script-stranger', address: '0xbbbb' });
      await expect(
        stranger.episodes.generateFromScript({ universeId, title: 'P', script: 'One.' })
      ).rejects.toMatchObject({ code: 'FORBIDDEN', message: /whitelisted/ });
      expect(h.calls).toHaveLength(0);
    });
  });

  describe('after a server restart', () => {
    /** A job whose process died: scene 1 finished, scene 2 in `status`. */
    async function interrupted(status: string, over: Record<string, unknown> = {}) {
      const id = `script-test-interrupted-${status}`;
      const now = new Date().toISOString();
      await db!
        .collection('scriptToEpisodeJobs')
        .doc(id)
        .set({
          id,
          userId: 'script-creator',
          universeId,
          title: 'Pilot',
          status,
          scenes: script.split('\n\n').map((prompt, index) => ({ index, prompt })),
          clipCount: 3,
          clipDurationSec: 5,
          mode: 'continuity',
          routingMode: 'auto',
          resolution: '720p',
          aspectRatio: '16:9',
          creditsPerClip: 1,
          clipResults: {
            0: {
              index: 0,
              status: 'completed',
              generationId: 'g0',
              videoUrl: 'https://cdn.test/saved.mp4',
              lastFrameUrl: 'https://cdn.test/saved.jpg',
            },
            1: { index: 1, status },
            2: { index: 2, status: 'pending' },
          },
          runId: 'dead-process',
          heartbeatAt: Date.now() - 10 * 60_000,
          awaitingInterventionAt: now,
          createdAt: now,
          updatedAt: now,
          ...over,
        });
      return id;
    }

    it('keeps finished scenes and continues from the saved frame', async () => {
      const id = await interrupted('generating');
      // Two replicas race; one wins.
      const outcomes = await Promise.all([recoverScriptJob(id), recoverScriptJob(id)]);
      expect(outcomes.filter(Boolean)).toEqual(['resumed']);

      const job = await finish(id);
      expect(job.status).toBe('completed');
      expect(h.calls).toHaveLength(2);
      expect(h.calls[0].imageUrl).toBe('https://cdn.test/saved.jpg');
      const episode: any = await creator().episodes.get({ episodeId: job.episodeId! });
      expect(episode.clips).toHaveLength(3);
      expect(episode.clips[0].videoUrl).toBe('https://cdn.test/saved.mp4');
    });

    it('stays paused until the user decides', async () => {
      const id = await interrupted('awaiting_intervention');
      expect(await recoverScriptJob(id)).toBe('resumed');
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(h.calls).toHaveLength(0);
      await creator().episodes.controlJob({ jobId: id, action: 'retry' });
      expect((await finish(id)).status).toBe('completed');
      expect(h.calls).toHaveLength(2);
    });

    it('leaves live jobs alone and never spends on old or crash-looping ones', async () => {
      expect(
        await recoverScriptJob(await interrupted('generating', { heartbeatAt: Date.now() }))
      ).toBeNull();
      const old = '2026-01-01T00:00:00.000Z';
      for (const over of [
        { heartbeatAt: Date.now() - 48 * 3600_000 },
        { resumeCount: 3 },
        { heartbeatAt: null, updatedAt: old }, // from before heartbeats
      ]) {
        const id = await interrupted('generating', over);
        expect(await recoverScriptJob(id)).toBe('failed');
        expect((await finish(id)).error).toContain('server restart');
      }
      expect(h.calls).toHaveLength(0);
    });
  });
});
