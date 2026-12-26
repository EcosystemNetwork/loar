/** storyboard3d.*: real router and service; the worker, LLM and storage are faked. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: new Map<string, any>(),
  replies: [] as string[],
  asked: [] as any[],
  keys: new Set<string>(['google']),
  uploads: [] as string[],
  uploadFails: false,
  scanned: [] as string[],
}));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(h.store)
);
vi.mock('../lib/generation-guards', () => ({ assertGenerationAllowed: vi.fn() }));
vi.mock('../services/provider-keys/dispatcher', async (orig) => ({
  ...(await orig<object>()),
  hasUsableByokKey: async (_: string, p: string) => h.keys.has(p),
  resolveProviderKey: async (_: string, p: string) => ({ apiKey: `key-${p}`, source: 'byok' }),
}));
vi.mock('../services/llm-models/dispatch', () => ({
  dispatchLlm: async (input: any) => {
    h.asked.push(structuredClone(input));
    return { text: h.replies.shift() ?? '{}' };
  },
}));
vi.mock('../lib/upload-gate', async (orig) => ({
  ...(await orig<object>()),
  assertUploadSafe: async (a: any) => void h.scanned.push(a.source),
}));
vi.mock('../services/provenance', () => ({ signWithProvenance: async (b: Buffer) => b }));
vi.mock('../services/storage', () => ({
  getStorageManager: () => ({
    upload: async (_: Buffer, name: string) => {
      if (h.uploadFails) throw new Error('storage down');
      h.uploads.push(name);
      return { uploads: [{ url: `https://media.example/${name}` }] };
    },
  }),
}));

const SPEC = {
  title: 'Rent Day',
  characters: [{ id: 'ana', position: [0, 0] }],
  shots: [
    { description: 'The room.', framing: 'wide' },
    { description: 'Ana.', dialogue: 'Four.', framing: 'close_up', subjects: ['ana'], seconds: 2 },
  ],
};
const PROMPT = 'Ana argues about the rent in a small kitchen.';

const jobs = new Map<string, any>();
let submitted: string[][] = [];
let problems: string[][] = [];
let workerDown = false;

function fakeWorker(url: string, init: RequestInit): Response {
  if (workerDown) throw new TypeError('fetch failed');
  expect((init.headers as any).authorization).toBe('Bearer worker-secret-123');
  const path = new URL(url).pathname;
  const body = init.body ? JSON.parse(init.body as string) : null;
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
  if (path === '/guide') return json({ guide: 'THE GUIDE' });
  if (path === '/validate') {
    const p = problems.shift();
    return p ? json({ detail: p }, 422) : json({ ok: true });
  }
  if (path === '/jobs') {
    submitted.push([body.id, body.only ?? 'all']);
    jobs.set(body.id, { status: 'queued', done: 0, ahead: 0, error: null, manifest: null });
    return json(jobs.get(body.id), 202);
  }
  const [, , id, , file] = path.split('/');
  if (!jobs.has(id)) return json({}, 404);
  return file ? new Response('bytes') : json(jobs.get(id));
}

const finish = (id: string) =>
  jobs.set(id, {
    status: 'completed',
    done: 2,
    ahead: 0,
    error: null,
    manifest: {
      panels: [
        { index: 0, file: 'shot_01.png' },
        { index: 1, file: 'shot_02.png' },
      ],
    },
  });

async function as(uid: string | null = `u-${Math.random()}`, extra: object = {}) {
  const { router } = await import('../lib/trpc');
  const { storyboard3dRouter } = await import('../routers/storyboard3d/storyboard3d.routes');
  return router({ s: storyboard3dRouter }).createCaller({
    user: uid ? { uid, address: `0x${'1'.repeat(40)}`, email: 't@example.com', ...extra } : null,
    clientIp: '127.0.0.1',
  } as never).s;
}

beforeEach(() => {
  h.store.clear();
  jobs.clear();
  Object.assign(h, {
    replies: [],
    asked: [],
    keys: new Set(['google']),
    uploads: [],
    uploadFails: false,
    scanned: [],
  });
  problems = [];
  submitted = [];
  workerDown = false;
  vi.stubEnv('STORYBOARD_WORKER_URL', 'http://worker.test/');
  vi.stubEnv('STORYBOARD_WORKER_SECRET', 'worker-secret-123');
  vi.stubEnv('SAMBANOVA_API_KEY', '');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => fakeWorker(url, init));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('storyboard3d', () => {
  it('plans, renders and stores a board', async () => {
    const api = await as('alice');
    h.replies = ['```json\n' + JSON.stringify(SPEC) + '\n```'];
    const made = await api.create({ prompt: PROMPT, style: 'noir', shotCount: 2 });
    expect(made).toMatchObject({ status: 'queued', title: 'Rent Day', shotCount: 2 });
    // Nested arrays (positions) must not reach Firestore as arrays.
    expect(typeof h.store.get(`storyboards3d/${made.id}`).specJson).toBe('string');
    expect(JSON.parse(h.store.get(`storyboards3d/${made.id}`).specJson).style).toBe('noir');
    expect(h.asked[0].modelId).toBe('gemini-2-5-flash');
    expect(h.asked[0].messages.some((m: any) => m.content === 'THE GUIDE')).toBe(true);

    jobs.set(made.id, { ...jobs.get(made.id), status: 'running', done: 1 });
    expect(await api.get({ id: made.id })).toMatchObject({ status: 'running', done: 1 });

    finish(made.id);
    const [a, b] = await Promise.all([api.get({ id: made.id }), api.get({ id: made.id })]);
    expect([a.status, b.status]).toContain('completed');
    expect(h.uploads).toHaveLength(4); // sheet, blend, two panels: saved once
    const done = await api.get({ id: made.id });
    expect(done.panels[1]).toMatchObject({ dialogue: 'Four.', seconds: 2, framing: 'close_up' });
    expect(done.blendUrl).toContain('scene.blend');
    expect(await api.list()).toHaveLength(1);
  });

  it('sends every validation problem back to the model, then gives up cleanly', async () => {
    const api = await as();
    h.replies = [JSON.stringify(SPEC), JSON.stringify(SPEC)];
    problems = [['shots[0].framing: bad', 'props[1].type: bad']];
    await api.create({ prompt: PROMPT });
    expect(h.asked).toHaveLength(2);
    expect(h.asked[1].messages.at(-1).content).toContain('props[1].type: bad');

    h.replies = ['nope', '{"a":', ''];
    await expect((await as()).create({ prompt: PROMPT })).rejects.toMatchObject({
      code: 'UNPROCESSABLE_CONTENT',
    });
    expect([...h.store.keys()].filter((k) => k.startsWith('storyboards3d/'))).toHaveLength(1);
  });

  it('revises from the previous scene and links back to it', async () => {
    const api = await as('alice');
    h.replies = [JSON.stringify(SPEC), JSON.stringify({ ...SPEC, title: 'Rent Night' })];
    const first = await api.create({ prompt: PROMPT });
    finish(first.id);
    await api.get({ id: first.id });
    const second = await api.revise({ id: first.id, change: 'Make it night.' });
    expect(second).toMatchObject({ parentId: first.id, title: 'Rent Night' });
    expect(h.asked[1].messages.some((m: any) => m.content.includes('"Rent Day"'))).toBe(true);
  });

  it('keeps boards private to their creator', async () => {
    const api = await as('alice');
    h.replies = [JSON.stringify(SPEC)];
    const { id } = await api.create({ prompt: PROMPT });
    const bob = await as('bob');
    for (const call of [
      () => bob.get({ id }),
      () => bob.revise({ id, change: 'mine now' }),
      () => bob.remove({ id }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(await bob.list()).toEqual([]);
    await expect((await as(null)).create({ prompt: PROMPT })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    const readOnlyKey = await as('alice', { apiKeyId: 'k', apiKeyPermissions: ['entities.read'] });
    await expect(readOnlyKey.create({ prompt: PROMPT })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('allows one render at a time, and frees the slot when the worker lost the job', async () => {
    const api = await as('alice');
    h.replies = [JSON.stringify(SPEC), JSON.stringify(SPEC)];
    const { id } = await api.create({ prompt: PROMPT });
    await expect(api.create({ prompt: PROMPT })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    jobs.clear();
    await api.create({ prompt: PROMPT });
    expect(await api.get({ id })).toMatchObject({ status: 'failed' });
  });

  it('limits boards per hour', async () => {
    const { BOARDS_PER_HOUR } = await import('../routers/storyboard3d/storyboard3d.routes');
    const api = await as('busy');
    for (let i = 0; i < BOARDS_PER_HOUR; i++) {
      h.replies = [JSON.stringify(SPEC)];
      await api.create({ prompt: PROMPT });
      jobs.clear();
    }
    await expect(api.create({ prompt: PROMPT })).rejects.toThrow(/an hour/);
  });

  it('retries the save when storage fails, and waits out a worker restart', async () => {
    const api = await as('alice');
    h.replies = [JSON.stringify(SPEC)];
    const { id } = await api.create({ prompt: PROMPT });
    workerDown = true;
    expect(await api.get({ id })).toMatchObject({ status: 'queued' });
    workerDown = false;
    finish(id);
    h.uploadFails = true;
    expect(await api.get({ id })).toMatchObject({ status: 'running' });
    h.uploadFails = false;
    expect(await api.get({ id })).toMatchObject({ status: 'completed' });
  });

  it('says so when it is not set up, or there is no key to plan with', async () => {
    h.keys.clear();
    await expect((await as()).create({ prompt: PROMPT })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('/settings/api-keys'),
    });
    vi.stubEnv('STORYBOARD_WORKER_URL', '');
    expect(await (await as(null)).status()).toEqual({ enabled: false, sharedGpus: false });
    await expect((await as()).create({ prompt: PROMPT })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });
});

describe("storyboards on the creator's own GPU", () => {
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(32),
  ]);
  const WORKFLOWS = ['blender-storyboard'];
  let me: string; // a new creator each time: boards per hour are limited
  beforeEach(() => void (me = `gpu-owner-${Math.random()}`));

  async function gpu(uid: string, workflows = WORKFLOWS) {
    const { gpuStore } = await import('../services/gpu-agent');
    const { gpuAgentRoutes } = await import('../routes/gpu-agent');
    const { deviceCode, userCode } = await gpuStore().requestConnect('box');
    await gpuStore().decideConnect(uid, userCode, true);
    const g = await gpuStore().pollConnect(deviceCode);
    if (g.status !== 'approved') throw new Error(g.status);
    const call = async (method: string, path: string, body: unknown, lease?: string) => {
      const res = await gpuAgentRoutes.request(path, {
        method,
        headers: {
          authorization: `Bearer ${g.token}`,
          ...(lease && { 'x-loar-lease': lease }),
        },
        body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as any };
    };
    const claim = async () => (await call('POST', '/claim', { workflows })).json.job;
    await claim(); // reports what it can run
    return { id: g.agentId, call, claim };
  }
  const offline = (agentId: string) => {
    const key = `gpuAgents/${agentId}`;
    h.store.set(key, { ...h.store.get(key), lastSeenAt: new Date(0) });
  };
  const age = (id: string, ms: number) => {
    const key = `gpuJobs/storyboard_${id}`;
    h.store.set(key, { ...h.store.get(key), createdAt: new Date(Date.now() - ms) });
  };
  async function made() {
    const api = await as(me);
    h.replies = [JSON.stringify(SPEC)];
    return { api, board: await api.create({ prompt: PROMPT }) };
  }

  it('renders there, scans every image, and takes the .blend from the worker', async () => {
    const mine = await gpu(me);
    const { api, board } = await made();
    expect(board.renderer).toBe('gpu');
    expect(submitted).toEqual([[`${board.id}-blend`, 'blend']]);

    const job = await mine.claim();
    expect(job).toMatchObject({ workflow: 'blender-storyboard', shared: false });
    expect(JSON.parse(job.params.specJson).title).toBe('Rent Day');
    const put = (path: string, body: Buffer) =>
      mine.call('PUT', `/jobs/${job.id}/${path}`, body, job.leaseId);

    await mine.call('POST', `/jobs/${job.id}/heartbeat`, { progress: 48 }, job.leaseId);
    expect(await api.get({ id: board.id })).toMatchObject({ status: 'running', done: 1 });

    expect((await put('result', PNG)).status).toBe(422); // panels first
    expect((await put('panels/3', PNG)).status).toBe(400); // only two shots
    expect((await put('panels/1', Buffer.from('BLENDER-v503 not an image'))).status).toBe(400);
    expect((await put('panels/1', PNG)).status).toBe(200);
    expect((await put('panels/2', PNG)).status).toBe(200);
    expect((await put('result', PNG)).status).toBe(200);
    expect(h.scanned).toHaveLength(3);

    // The .blend is not ready yet, so the board waits for it.
    expect(await api.get({ id: board.id })).toMatchObject({ status: 'running', done: 2 });
    jobs.set(`${board.id}-blend`, { status: 'completed' });
    const done = await api.get({ id: board.id });
    expect(done).toMatchObject({ status: 'completed', done: 2 });
    expect(done.panels.map((p) => p.imageUrl)).toEqual([
      expect.stringContaining('shot-1'),
      expect.stringContaining('shot-2'),
    ]);
    expect(done.panels[1].dialogue).toBe('Four.');
    expect(done.sheetUrl).toBeTruthy();
    expect(done.blendUrl).toContain('scene.blend');
    expect(submitted).toHaveLength(1); // the worker rendered nothing
  });

  it("never goes to someone else's GPU, even a shared one", async () => {
    const bob = await gpu('bob');
    const key = `gpuAgents/${bob.id}`;
    h.store.set(key, { ...h.store.get(key), shared: true });
    const { board } = await made();
    expect(board.renderer).toBe('worker');
    expect(await bob.claim()).toBeNull();
  });

  it('uses the worker when production has no content scanner for GPU uploads', async () => {
    await gpu(me);
    vi.stubEnv('CSAM_SCAN_REQUIRED', 'true');
    expect((await made()).board.renderer).toBe('worker');
    jobs.clear();
    vi.stubEnv('HIVE_API_KEY', 'k');
    expect((await made()).board.renderer).toBe('gpu');
  });

  it('uses the worker when the GPU has no Blender', async () => {
    await gpu(me, ['wan22-5b-t2v']);
    expect((await made()).board.renderer).toBe('worker');
  });

  it.each([
    ['goes offline before starting', async (g: any) => offline(g.id)],
    ['is busy for too long', async (_: any, id: string) => age(id, 6 * 60_000)],
    [
      'fails',
      async (g: any) => {
        const j = await g.claim();
        await g.call('POST', `/jobs/${j.id}/fail`, { error: 'no NVIDIA card' }, j.leaseId);
      },
    ],
    [
      'disappears mid-render',
      async (g: any, id: string) => {
        await g.claim();
        const key = `gpuJobs/storyboard_${id}`;
        h.store.set(key, { ...h.store.get(key), leaseExpiresAt: new Date(0) });
        offline(g.id);
      },
    ],
  ])('hands over to the worker when the GPU %s', async (_, trouble) => {
    const mine = await gpu(me);
    const { api, board } = await made();
    await trouble(mine, board.id);
    expect(await api.get({ id: board.id })).toMatchObject({ renderer: 'worker', status: 'queued' });
    expect(submitted.at(-1)).toEqual([board.id, 'all']);
    expect(await mine.claim()).toBeNull(); // it cannot pick the board up again
    finish(board.id);
    expect(await api.get({ id: board.id })).toMatchObject({ status: 'completed' });
  });

  it('keeps waiting for a slow GPU that is still working', async () => {
    const mine = await gpu(me);
    const { api, board } = await made();
    await mine.claim();
    age(board.id, 10 * 60_000);
    expect(await api.get({ id: board.id })).toMatchObject({ renderer: 'gpu', status: 'running' });
  });

  it('stays put while the worker is down, then hands over', async () => {
    const mine = await gpu(me);
    const { api, board } = await made();
    offline(mine.id);
    workerDown = true;
    expect(await api.get({ id: board.id })).toMatchObject({ status: 'queued' });
    workerDown = false;
    expect(await api.get({ id: board.id })).toMatchObject({ renderer: 'worker' });
  });

  it('finishes without a .blend rather than hang if the worker never makes one', async () => {
    const mine = await gpu(me);
    const { api, board } = await made();
    const j = await mine.claim();
    for (const p of ['panels/1', 'panels/2', 'result'])
      await mine.call('PUT', `/jobs/${j.id}/${p}`, PNG, j.leaseId);
    const key = `gpuJobs/${j.id}`;
    h.store.set(key, { ...h.store.get(key), settledAt: new Date(Date.now() - 11 * 60_000) });
    workerDown = true;
    expect(await api.get({ id: board.id })).toMatchObject({ status: 'completed', blendUrl: null });
  });

  it('stops the GPU when the board is deleted', async () => {
    const mine = await gpu(me);
    const { api, board } = await made();
    const j = await mine.claim();
    await api.remove({ id: board.id });
    const beat = await mine.call('POST', `/jobs/${j.id}/heartbeat`, {}, j.leaseId);
    expect(beat.json.continue).toBe(false);
  });

  describe('shared by another member', () => {
    /** A PNG header with a size, which is all the server reads. */
    const png = (w: number, hgt: number) => {
      const b = Buffer.alloc(40);
      PNG.copy(b, 0, 0, 8);
      b.write('IHDR', 12, 'ascii');
      b.writeUInt32BE(w, 16);
      b.writeUInt32BE(hgt, 20);
      return b;
    };
    beforeEach(() => {
      vi.stubEnv('GPU_COMMUNITY_ENABLED', 'true');
      vi.stubEnv('GPU_COMMUNITY_STORYBOARD_SHOT_USD', '0.001');
    });
    async function host(uid = `host-${Math.random()}`) {
      h.store.set(`gpuHosts/${uid}`, { status: 'approved' });
      const g = await gpu(uid);
      const key = `gpuAgents/${g.id}`;
      h.store.set(key, { ...h.store.get(key), shared: true });
      return { ...g, uid };
    }
    async function offered(extra: object = {}) {
      const api = await as(me);
      h.replies = [JSON.stringify(SPEC)];
      return { api, board: await api.create({ prompt: PROMPT, renderWith: 'shared', ...extra }) };
    }

    it('renders there, checks every panel, and LOAR pays the host', async () => {
      const bob = await host();
      const { api, board } = await offered();
      expect(board.renderer).toBe('shared');
      const j = await bob.claim();
      expect(j.shared).toBe(true);
      const put = (path: string, body: Buffer) =>
        bob.call('PUT', `/jobs/${j.id}/${path}`, body, j.leaseId);
      expect((await put('panels/1', png(64, 64))).status).toBe(422);
      expect((await put('panels/1', png(960, 540))).status).toBe(200);
      expect((await put('panels/2', png(960, 540))).status).toBe(200);
      expect((await put('result', png(1300, 900))).status).toBe(200);
      expect(h.scanned).toHaveLength(3);
      jobs.set(`${board.id}-blend`, { status: 'completed' });
      expect(await api.get({ id: board.id })).toMatchObject({ status: 'completed', done: 2 });
      expect(h.store.get(`gpuEarnings/${j.id}`)).toMatchObject({
        hostUid: bob.uid,
        micros: 2000,
        priceMicros: 0,
      });
      // The creator's hold and settlement both move nothing.
      const lines = [...h.store].filter(([k]) => k.startsWith('gpuLedger/') && k.endsWith(j.id));
      expect(lines.map(([, l]) => Math.abs(l.micros))).toEqual([0, 0]);
    });

    it('is used only when the creator agrees, a rate is set and images can be scanned', async () => {
      await host();
      expect((await made()).board.renderer).toBe('worker');
      jobs.clear();
      vi.stubEnv('GPU_COMMUNITY_STORYBOARD_SHOT_USD', '');
      expect(await (await as(null)).status()).toEqual({ enabled: true, sharedGpus: false });
      expect((await offered()).board.renderer).toBe('worker');
      jobs.clear();
      vi.stubEnv('GPU_COMMUNITY_STORYBOARD_SHOT_USD', '0.001');
      vi.stubEnv('CSAM_SCAN_REQUIRED', 'true');
      expect((await offered()).board.renderer).toBe('worker');
    });

    it('never gets a private universe, even through a revision', async () => {
      await host();
      const { submitRender } = await import('../services/storyboard3d');
      const send = (n: number) =>
        submitRender(`board-${n}`, me, SPEC, { renderWith: 'shared', universeId: '0xabc' });
      h.store.set('cinematicUniverses/0xabc', { isPrivate: true });
      expect(await send(1)).toBe('worker');
      h.store.set('cinematicUniverses/0xabc', { isPrivate: false });
      expect(await send(2)).toBe('shared');
    });

    it('goes where the creator picked, not to their own GPU', async () => {
      await host();
      await gpu(me);
      expect((await offered()).board.renderer).toBe('shared');
      h.store.clear();
      await gpu(me);
      expect((await offered({ renderWith: 'cloud' })).board.renderer).toBe('worker');
    });

    it.each([
      [
        'fails',
        async (g: any) => {
          const j = await g.claim();
          await g.call('POST', `/jobs/${j.id}/fail`, { error: 'no card' }, j.leaseId);
        },
      ],
      ['never starts', async (_: any, id: string) => age(id, 90_000)],
      ['goes offline', async (g: any) => offline(g.id)],
    ])('hands over to LOAR, unpaid, when the host %s', async (_, trouble) => {
      const bob = await host();
      const { api, board } = await offered();
      await trouble(bob, board.id);
      expect(await api.get({ id: board.id })).toMatchObject({ renderer: 'worker' });
      expect(submitted.at(-1)).toEqual([board.id, 'all']);
      expect(h.store.has(`gpuEarnings/storyboard_${board.id}`)).toBe(false);
      expect(await bob.claim()).toBeNull();
    });

    it("drops a lost host's panels when another takes over", async () => {
      const bob = await host();
      const { board } = await offered();
      const j = await bob.claim();
      await bob.call('PUT', `/jobs/${j.id}/panels/1`, png(960, 540), j.leaseId);
      const key = `gpuJobs/storyboard_${board.id}`;
      h.store.set(key, { ...h.store.get(key), leaseExpiresAt: new Date(0) });
      await (await host()).claim();
      expect(h.store.get(key).panels).toEqual({});
    });
  });
});

describe('storyboards drawn by a frontier image API', () => {
  let calls: Array<{ url: string; key: string | null; body: any }>;
  let refuse: (n: number) => boolean;
  let image: string;
  let me: string;
  beforeEach(async () => {
    const sharp = (await import('sharp')).default;
    image = (
      await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#446' } })
        .png()
        .toBuffer()
    ).toString('base64');
    calls = [];
    refuse = () => false;
    me = `artist-${Math.random()}`;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (String(url).startsWith('http://worker.test')) return fakeWorker(url, init);
      const key =
        new URL(url).searchParams.get('key') ?? (init.headers as any).Authorization ?? null;
      const body = init.body instanceof FormData ? init.body : JSON.parse(init.body as string);
      calls.push({ url: String(url), key, body });
      if (refuse(calls.length)) return new Response('quota', { status: 429 });
      return new Response(
        JSON.stringify(
          String(url).includes('openai')
            ? { data: [{ b64_json: image }] }
            : { candidates: [{ content: { parts: [{ inlineData: { data: image } }] } }] }
        )
      );
    });
  });
  async function draw(renderWith: 'google' | 'openai') {
    const api = await as(me);
    h.replies = [JSON.stringify(SPEC)];
    const board = await api.create({ prompt: PROMPT, renderWith });
    return { api, board };
  }
  const settled = (api: any, id: string) =>
    vi.waitFor(
      async () => {
        const b = await api.get({ id });
        expect(['completed', 'failed']).toContain(b.status);
        return b;
      },
      { timeout: 4000 }
    );

  it("draws every shot on the creator's key, using the first as a reference", async () => {
    const { api, board } = await draw('google');
    expect(board).toMatchObject({ renderer: 'google', status: 'running' });
    jobs.set(`${board.id}-blend`, { status: 'completed' });
    const done = await settled(api, board.id);
    expect(done).toMatchObject({ status: 'completed', done: 2, error: null });
    expect(done.panels[1].dialogue).toBe('Four.');
    expect(done.blendUrl).toContain('scene.blend');
    expect(submitted).toEqual([[`${board.id}-blend`, 'blend']]); // nothing was rendered
    expect(calls.map((c) => c.key)).toEqual(['key-google', 'key-google']);
    const parts = calls.map((c) => c.body.contents[0].parts);
    expect(parts[0]).toHaveLength(1);
    expect(parts[1][0].inlineData).toBeTruthy();
    expect(parts[1][1].text).toContain('close up shot on ana');
  });

  it('edits from the first panel with OpenAI, and sends no field it rejects', async () => {
    h.keys.add('openai');
    const { api, board } = await draw('openai');
    expect(await settled(api, board.id)).toMatchObject({ status: 'completed' });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/v1/images/generations',
      '/v1/images/edits',
    ]);
    expect(calls[1].body.get('response_format')).toBeNull();
    expect(calls[1].body.get('image')).toBeTruthy();
  });

  it('asks for a key before planning anything', async () => {
    await expect(draw('openai')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('OpenAI key'),
    });
    expect(h.asked).toHaveLength(0);
  });

  it('retries a shot once, then says which one failed', async () => {
    refuse = (n) => n === 1;
    const ok = await draw('google');
    expect(await settled(ok.api, ok.board.id)).toMatchObject({ status: 'completed' });
    calls = [];
    refuse = (n) => n > 1;
    const bad = await draw('google');
    const b = await settled(bad.api, bad.board.id);
    expect(b.status).toBe('failed');
    expect(b.error).toContain('shot 2');
    expect(calls).toHaveLength(3);
  });

  it('carries on after a restart, and never draws twice at once', async () => {
    const { api, board } = await draw('google');
    const done = await settled(api, board.id);
    const key = `storyboards3d/${board.id}`;
    calls = [];
    const stranded = (until: number) =>
      h.store.set(key, {
        ...h.store.get(key),
        status: 'running',
        panels: [done.panels[0]],
        done: 1,
        drawingBy: 'a server that is gone',
        drawingUntil: new Date(until),
      });
    stranded(Date.now() + 60_000);
    expect(await api.get({ id: board.id })).toMatchObject({ status: 'running', done: 1 });
    expect(calls).toHaveLength(0);
    stranded(0);
    await Promise.all([api.get({ id: board.id }), api.get({ id: board.id })]);
    expect(await settled(api, board.id)).toMatchObject({ status: 'completed', done: 2 });
    expect(calls.filter((c) => c.url.includes('generateContent'))).toHaveLength(1);
  });
});
