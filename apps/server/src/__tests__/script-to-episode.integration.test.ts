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
import { mkdtempSync, rmSync } from 'fs';
import net from 'net';
import { tmpdir } from 'os';
import { join } from 'path';

const h = vi.hoisted(() => ({
  keys: {} as Record<string, string>,
  clipPath: '',
  calls: [] as any[],
  frames: 0,
}));

vi.mock('../services/bytedance', () => ({
  bytedanceService: {
    generateVideo: async (options: any) => {
      h.calls.push(options);
      return { id: `task-${h.calls.length}`, status: 'completed', videoUrl: h.clipPath };
    },
  },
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
    upload: async () => ({ uploads: [{ url: `https://cdn.test/frame-${h.frames++}.jpg` }] }),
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
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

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
});
