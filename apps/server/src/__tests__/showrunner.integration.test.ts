/**
 * AI showrunner through the router: a REAL Firestore emulator, the REAL admin
 * switch and REAL ffmpeg. Only Nebius's HTTP endpoint, the video provider and
 * uploads are faked.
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
  clipPath: '',
  providerUrl: 'https://ark.volces.com/signed.mp4',
  videoCalls: [] as any[],
  nebius: [] as any[],
  /** Replies by the step that asks for them; a function sees the request. */
  replies: {} as Record<string, unknown[]>,
  frames: 0,
}));

vi.unmock('../services/platformConfig');
vi.mock('../services/bytedance', () => ({
  bytedanceService: {
    generateVideo: async (options: any) => {
      h.videoCalls.push(options);
      return { id: `t${h.videoCalls.length}`, status: 'completed', videoUrl: h.providerUrl };
    },
  },
}));
// The clip is a local file here, which the real download guard refuses.
vi.mock('../lib/ffmpeg-input', async (original) => ({
  ...((await original()) as object),
  downloadMediaForFfmpeg: async (path: string) => ({ path, cleanup: async () => {} }),
}));
vi.mock('../lib/byok', () => ({ resolveProviderKey: async () => 'creator-key' }));
vi.mock('../services/provider-keys/usability', async (original) => ({
  ...(await original<object>()),
  getByokProviderSet: async () => new Set(['bytedance']),
}));
vi.mock('../services/storage', () => ({
  getStorageManager: () => ({
    upload: async (_: Buffer, name: string) => ({
      contentHash: 'hash',
      uploads: [
        { url: name.endsWith('.mp4') ? h.clipPath : `https://cdn.test/frame-${h.frames++}.jpg` },
      ],
    }),
  }),
}));
vi.mock('../services/video-thumbnail', () => ({
  extractVideoThumbnail: async () => 'https://cdn.test/middle.jpg',
}));
vi.mock('../lib/gallery-publish', () => ({ publishToGallery: async () => {} }));
vi.mock('../services/cost-tracker', async (original) => ({
  ...(await original<object>()),
  assertCostCeiling: () => {},
  withSpendHold: (_hold: unknown, run: () => unknown) => run(),
  reserveProviderBudget: async () => null,
  recordProviderCost: async () => {},
}));

import { createAdminCaller, createAuthCaller } from './helpers';
import { db } from '../lib/firebase';
import { invalidatePlatformConfigCache } from '../services/platformConfig';

const emulatorUp = await new Promise<boolean>((resolve) => {
  const s = net.connect(8080, '127.0.0.1');
  s.once('connect', () => (s.destroy(), resolve(true)));
  s.once('error', () => resolve(false));
});
const haveFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

const universeId = 'showrunner-test-universe';
const privateUniverseId = 'showrunner-private-universe';
const solanaUniverseId = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const creator = () => createAuthCaller({ uid: 'show-creator', address: '0xaaaa' });
const STEPS: Record<string, string> = {
  'continuity editor. Find': 'holes',
  'showrunner of a series': 'write',
  'continuity editor. Check': 'review',
  'script supervisor': 'shot',
  'continuity notes': 'memory',
};
const callsFor = (step: string) => h.nebius.filter((c) => c.step === step);
const userText = (call: any) =>
  call.body.messages[1].content.map((p: any) => p.text ?? '').join('\n');

async function setSwitch(on: boolean) {
  await createAdminCaller().admin.updateConfig({ showrunnerEnabled: on });
}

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

describe.skipIf(!emulatorUp || !haveFfmpeg)('AI showrunner', { timeout: 30_000 }, () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'showrunner-'));
    h.clipPath = join(dir, 'clip.mp4');
    const source = 'color=c=red:s=64x64:d=1';
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', source, '-pix_fmt', 'yuv420p', h.clipPath], {
      stdio: 'ignore',
    });
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === h.providerUrl) return new Response(new Uint8Array(readFileSync(h.clipPath)));
      if (!String(url).includes('nebius')) return realFetch(url, init);
      const body = JSON.parse(init!.body as string);
      const step = Object.entries(STEPS).find(([k]) => body.messages[0].content.includes(k))![1];
      h.nebius.push({ url, step, body, auth: (init!.headers as any).Authorization });
      const reply = h.replies[step]?.shift();
      if (reply === undefined) return new Response('overloaded', { status: 503 });
      const content = typeof reply === 'string' ? reply : JSON.stringify(reply);
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    vi.stubEnv('NEBIUS_API_KEY', 'nebius-key');
    h.videoCalls.length = 0;
    h.nebius.length = 0;
    h.replies = {};
    h.frames = 0;
    invalidatePlatformConfigCache();
    await db!.collection('cinematicUniverses').doc(universeId).set({
      name: 'Orion',
      description: 'A drowned kingdom beneath two moons.',
      creator: 'show-creator',
    });
    // Private from the start: visibility is cached for 45 seconds.
    await db!.collection('cinematicUniverses').doc(privateUniverseId).set({
      name: 'Secret',
      description: 'Nobody may read this.',
      creator: 'show-creator',
      isPrivate: true,
    });
    const entity = (id: string, name: string, description: string) =>
      db!
        .collection('entities')
        .doc(id)
        .set({ universeAddress: universeId, kind: 'person', name, description });
    await entity('show-a', 'Mira', 'Mira lost her left hand in the flood of 1204.');
    await entity('show-b', 'Tomas', 'Tomas taught Mira to play the lute in 1210, with both hands.');
    await setSwitch(true);
  });

  const hole = {
    problem: 'Mira plays with both hands after losing one.',
    quotes: [
      { source: 'W1', quote: 'lost her left hand' },
      { source: '[W2]', quote: 'play the lute in 1210, with  both hands' },
    ],
    episodeIdea: 'A clockwork hand.',
  };

  it('is off by default and sends nothing to Nebius while off', async () => {
    await db!.collection('platformConfig').doc('fees').delete();
    invalidatePlatformConfigCache();
    expect((await creator().credits.getFeatureFlags()).showrunnerEnabled).toBe(false);
    for (const call of [
      () => creator().showrunner.findPlotHoles({ universeId }),
      () => creator().showrunner.writeEpisode({ universeId }),
      () => creator().showrunner.reviewScript({ universeId, scenes: ['One.'] }),
      () => creator().showrunner.storySoFar({ universeId }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    // A job that asked for checks still runs, just without them.
    const { jobId } = await creator().episodes.generateFromScript({
      universeId,
      title: 'P',
      script: 'One.',
      showrunner: { shotCheck: true, maxReshoots: 2 },
    });
    expect((await finish(jobId)).status).toBe('completed');
    expect(h.videoCalls).toHaveLength(1);
    expect(h.nebius).toHaveLength(0);
  });

  it('only admins can flip the switch, and it needs a key', async () => {
    await expect(creator().admin.updateConfig({ showrunnerEnabled: true })).rejects.toThrow();
    expect((await creator().credits.getFeatureFlags()).showrunnerEnabled).toBe(true);
    vi.stubEnv('NEBIUS_API_KEY', '');
    expect((await creator().credits.getFeatureFlags()).showrunnerEnabled).toBe(false);
    expect(await createAdminCaller().admin.getShowrunnerStatus()).toEqual({ configured: false });
  });

  it('keeps plot holes with two real quotes and drops invented ones', async () => {
    const invented = {
      ...hole,
      quotes: [hole.quotes[0], { source: 'W2', quote: 'Tomas is a ghost' }],
    };
    h.replies.holes = [
      `<think>{maybe}</think>\n\`\`\`json\n${JSON.stringify({ issues: [invented, hole] })}\n\`\`\``,
    ];
    const result = await creator().showrunner.findPlotHoles({ universeId });
    expect(result).toMatchObject({ read: 3, omitted: 0 });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].quotes.map((q) => q.title)).toEqual(['Mira', 'Tomas']);

    const [call] = h.nebius;
    expect(call.url).toBe('https://api.tokenfactory.nebius.com/v1/chat/completions');
    expect(call.auth).toBe('Bearer nebius-key');
    expect(call.body.model).toBe('nvidia/Nemotron-3.5-Super-VL');
  });

  it('reads all of a long canon, past the 10,000-character prompt cap', async () => {
    const batch = db!.batch();
    for (let i = 0; i < 20; i++) {
      batch.set(db!.collection('entities').doc(`show-long-${i}`), {
        universeAddress: universeId,
        kind: 'lore',
        name: `Lore ${i}`,
        description: `${'x'.repeat(1500)} END${i}.`,
      });
    }
    await batch.commit();
    h.replies.holes = [{ issues: [] }];
    await creator().showrunner.findPlotHoles({ universeId });
    for (let i = 0; i < 20; i++) expect(userText(h.nebius[0])).toContain(`END${i}.`);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        db!.collection('entities').doc(`show-long-${i}`).delete()
      )
    );
  });

  it('writes a script and fixes only scenes with a real canon quote', async () => {
    h.replies.write = [
      'not json',
      { title: 'Low Tide', logline: 'L', scenes: ['Mira claps\n\nboth hands.', 'Rain.', 'Extra.'] },
    ];
    const draft = await creator().showrunner.writeEpisode({ universeId, sceneCount: 2 });
    // A blank line would split one scene into two.
    expect(draft.scenes).toEqual(['Mira claps both hands.', 'Rain.']);

    h.replies.review = [
      {
        problems: [
          { scene: 1, problem: 'One hand', ...hole.quotes[0], fixedScene: 'Mira raises her hand.' },
          { scene: 2, problem: 'Dry', source: 'U1', quote: 'it never rains', fixedScene: 'Sun.' },
          { scene: 9, problem: 'x', ...hole.quotes[0], fixedScene: 'Nope.' },
        ],
      },
    ];
    const review = await creator().showrunner.reviewScript({ universeId, scenes: draft.scenes });
    expect(review.scenes).toEqual(['Mira raises her hand.', 'Rain.']);
    expect(review.fixes).toHaveLength(1);
  });

  it("hides a private universe's canon from strangers", async () => {
    const input = { universeId: privateUniverseId };
    const stranger = createAuthCaller({ uid: 'stranger', address: '0xbbbb' });
    for (const call of [
      () => stranger.showrunner.findPlotHoles(input),
      () => stranger.showrunner.writeEpisode(input),
      () => stranger.showrunner.reviewScript({ ...input, scenes: ['One.'] }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(h.nebius).toHaveLength(0);
  });

  it('finds the canon of a universe with a case-sensitive Solana id', async () => {
    await db!.collection('cinematicUniverses').doc(solanaUniverseId).set({
      name: 'Sol',
      description: 'A world of glass.',
      creator: 'show-creator',
    });
    await db!.collection('entities').doc('show-sol').set({
      universeAddress: solanaUniverseId.toLowerCase(),
      kind: 'place',
      name: 'Prism',
      description: 'The glass city.',
    });
    h.replies.holes = [{ issues: [] }];
    const result = await creator().showrunner.findPlotHoles({ universeId: solanaUniverseId });
    expect(result.read).toBe(2);
  });

  it('reshoots a wrong shot, chains from the kept take and remembers the story', async () => {
    h.replies.shot = [
      { score: 20, problems: ['Mira has two hands'], revisedPrompt: 'Mira, left hand missing.' },
      { score: 90, problems: [], revisedPrompt: '' },
      // Scene 2 gets no reply: the check fails and the shot is kept.
    ];
    h.replies.memory = [
      {
        openThreads: ['Who opened the vault?'],
        characters: [{ name: 'Mira', status: 'in the vault' }],
      },
    ];
    const { jobId } = await creator().episodes.generateFromScript({
      universeId,
      title: 'Low Tide',
      script: 'Mira opens the vault.\n\nShe steps inside.',
      showrunner: { shotCheck: true, maxReshoots: 1 },
    });
    const job = await finish(jobId);
    expect(job.status).toBe('completed');
    expect(job.clipResults.map((c) => c.shotCheck)).toEqual([
      { status: 'passed', problems: [], reshoots: 1 },
      { status: 'unavailable', problems: [], reshoots: 0 },
    ]);
    expect(h.videoCalls).toHaveLength(3);
    expect(h.videoCalls[1].prompt).toContain('left hand missing');
    // Frame 0 is the rejected take, frame 1 the one that was kept.
    expect(h.videoCalls[2].imageUrl).toBe('https://cdn.test/frame-1.jpg');
    const images = callsFor('shot')[0].body.messages[1].content.filter(
      (p: any) => p.type === 'image_url'
    );
    expect(images).toHaveLength(2);

    await vi.waitFor(async () => {
      const story = await creator().showrunner.storySoFar({ universeId });
      expect(story).toMatchObject({
        openThreads: ['Who opened the vault?'],
        episodeTitles: ['Low Tide'],
      });
    });
    // Private to its creator.
    const other = createAuthCaller({ uid: 'show-other', address: '0xcccc' });
    expect(await other.showrunner.storySoFar({ universeId })).toBeNull();
    // The next episode is written with it.
    h.replies.write = [{ title: 'T', logline: 'L', scenes: ['a', 'b'] }];
    await creator().showrunner.writeEpisode({ universeId, sceneCount: 2 });
    expect(userText(callsFor('write')[0])).toContain('Who opened the vault?');
  });
});
