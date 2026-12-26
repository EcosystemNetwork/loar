/** storyboard3d.*: real router and service; the worker, LLM and storage are faked. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: new Map<string, any>(),
  replies: [] as string[],
  asked: [] as any[],
  keys: new Set<string>(['google']),
  uploads: [] as string[],
  uploadFails: false,
}));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(h.store)
);
vi.mock('../lib/generation-guards', () => ({ assertGenerationAllowed: vi.fn() }));
vi.mock('../services/provider-keys/dispatcher', async (orig) => ({
  ...(await orig<object>()),
  hasUsableByokKey: async (_: string, p: string) => h.keys.has(p),
}));
vi.mock('../services/llm-models/dispatch', () => ({
  dispatchLlm: async (input: any) => {
    h.asked.push(structuredClone(input));
    return { text: h.replies.shift() ?? '{}' };
  },
}));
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
  });
  problems = [];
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
    expect(await (await as(null)).status()).toEqual({ enabled: false });
    await expect((await as()).create({ prompt: PROMPT })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });
});
