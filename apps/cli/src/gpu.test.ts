/** The real agent loop against fake LOAR and ComfyUI HTTP servers. */
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import {
  assertSecureServer,
  connectGpu,
  describeHost,
  inspectComfy,
  runJob,
  startGpu,
} from './gpu.js';
import { buildGraph, FAST_LORA, MODEL_FILES, REQUIRED_NODES } from './gpu-workflows.js';

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
const params = {
  prompt: 'a "quoted" fox\n%seed%',
  negativePrompt: 'blurry',
  width: 832,
  height: 480,
  length: 121,
  seed: 7,
};
const job = (over = {}) => ({
  id: 'gen-1',
  leaseId: 'lease-1',
  workflow: 'wan22-5b-t2v',
  params,
  hasImage: false,
  ...over,
});

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
});

type Hit = { key: string; body: Buffer; headers: IncomingMessage['headers'] };
async function serve(handler: (hit: Hit) => { status?: number; json?: unknown; bytes?: Buffer }) {
  const hits: Hit[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const hit = {
      key: `${req.method} ${req.url!.split('?')[0]}`,
      body: Buffer.concat(chunks),
      headers: req.headers,
    };
    hits.push(hit);
    const out = handler(hit);
    res.statusCode = out.status ?? 200;
    res.end(out.bytes ?? JSON.stringify(out.json ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, hits };
}

const comfy = (over: Record<string, () => any> = {}) =>
  serve(({ key }) => {
    if (over[key]) return over[key]();
    if (key === 'GET /system_stats') {
      return { json: { devices: [{ name: 'RTX Test', vram_total: 16 * 1024 ** 3 }] } };
    }
    if (key.startsWith('GET /object_info/')) {
      const node = key.split('/').pop()!;
      const m = (MODEL_FILES as any)[node];
      return { json: { [node]: { input: { required: m ? { [m.input]: [[m.file]] } : {} } } } };
    }
    if (key === 'POST /prompt') return { json: { prompt_id: 'p1' } };
    if (key === 'POST /upload/image') return { json: { name: 'ref.png', subfolder: '' } };
    if (key === 'GET /history/p1') {
      return {
        json: {
          p1: {
            status: { status_str: 'success', completed: true },
            outputs: {
              '58': { images: [{ filename: 'clip.mp4', subfolder: 'loar', type: 'output' }] },
            },
          },
        },
      };
    }
    if (key === 'GET /view') return { bytes: MP4 };
    return { json: {} };
  });

const cfgFor = (serverUrl: string) => ({ agentId: 'a', token: 'loargpu_t', serverUrl });
const never = new AbortController().signal;
const quiet = () => {};

describe('workflow allowlist', () => {
  it.each(['t2v', 'i2v'])('matches the server %s template', (kind) => {
    const raw = readFileSync(
      new URL(`../../server/src/services/comfyui-workflows/wan-${kind}.json`, import.meta.url),
      'utf8'
    )
      .replace(/%(width|height|length|seed)%/g, (_, k) => String((params as any)[k]))
      .replace('%image%', 'ref.png');
    const graph = buildGraph(
      `wan22-5b-${kind}`,
      {
        ...params,
        prompt: '%prompt%',
        negativePrompt: '%negative_prompt%',
      },
      'ref.png'
    );
    expect(graph).toEqual(JSON.parse(raw));
  });

  it('runs the 3-step model for shared clips', () => {
    const g = buildGraph('wan22-5b-fast-t2v', params) as any;
    expect(g['40'].inputs.lora_name).toBe(FAST_LORA.file);
    expect(g['48'].inputs.model).toEqual(['40', 0]);
    expect(g['3']).toMatchObject({
      class_type: 'SamplerCustom',
      inputs: { cfg: 1, noise_seed: params.seed, sigmas: ['60', 0] },
    });
    expect(g['60'].inputs.sigmas.split(',')).toHaveLength(4);
  });

  it('refuses unknown workflows and out-of-range sizes', () => {
    expect(() => buildGraph('custom', params)).toThrow(/unknown workflow/);
    expect(() => buildGraph('wan22-5b-t2v', { ...params, width: 99999 })).toThrow(/width/);
    expect(() => buildGraph('wan22-5b-t2v', { ...params, length: 1e6 })).toThrow(/length/);
  });

  it('keeps prompt text as plain data', () => {
    expect((buildGraph('wan22-5b-t2v', params) as any)['6'].inputs.text).toBe(params.prompt);
  });
});

it('refuses plain http except on this machine', () => {
  expect(() => assertSecureServer('http://api.example.com')).toThrow(/https/);
  expect(() => assertSecureServer('http://localhost.evil.com')).toThrow(/https/);
  expect(() => assertSecureServer('http://localhost:3000')).not.toThrow();
});

describe('connectGpu', () => {
  const connectServer = (polls: Array<{ status?: number; json?: unknown }>) =>
    serve(({ key }) =>
      key === 'POST /api/gpu/connect'
        ? {
            json: {
              deviceCode: 'secret-device',
              userCode: 'ABCDE-FGHJK',
              url: 'https://loar.test/connect-gpu?code=ABCDE-FGHJK',
              expiresAt: new Date(Date.now() + 5_000),
            },
          }
        : (polls.shift() ?? { json: { status: 'expired' } })
    );
  const run = (serverUrl: string, seen: string[] = []) =>
    connectGpu(serverUrl, {
      name: 'box',
      pollMs: 5,
      signal: never,
      log: (s) => seen.push(s),
      open: (url) => seen.push(`opened ${url}`),
    });

  it('waits through a pending answer and a server error, then returns the token', async () => {
    const loar = await connectServer([
      { json: { status: 'pending' } },
      { status: 503 },
      { json: { status: 'approved', agentId: 'a1', token: 'loargpu_x' } },
    ]);
    const seen: string[] = [];
    expect(await run(loar.url, seen)).toEqual({
      agentId: 'a1',
      token: 'loargpu_x',
      serverUrl: loar.url,
    });
    expect(seen).toContain('opened https://loar.test/connect-gpu?code=ABCDE-FGHJK');
    expect(seen.join()).toContain('ABCDE-FGHJK');
    expect(seen.join()).not.toContain('secret-device');
  });

  it('says why when it was refused or expired', async () => {
    const refused = await connectServer([{ json: { status: 'denied' } }]);
    await expect(run(refused.url)).rejects.toThrow('refused');
    const expired = await connectServer([]);
    await expect(run(expired.url)).rejects.toThrow('expired');
  });
});

it('reports missing model files', async () => {
  const c = await comfy({
    'GET /object_info/VAELoader': () => ({
      json: { VAELoader: { input: { required: { vae_name: ['COMBO', { options: ['x'] }] } } } },
    }),
  });
  const info = await inspectComfy(c.url);
  expect(info.workflows).toEqual([]);
  expect(info.missing).toEqual([`model file ${MODEL_FILES.VAELoader.file}`]);
  expect(REQUIRED_NODES.length).toBeGreaterThan(0);
});

it('still takes own clips without the fast model', async () => {
  const c = await comfy({
    [`GET /object_info/${FAST_LORA.node}`]: () => ({
      json: { [FAST_LORA.node]: { input: { required: { lora_name: [['other.safetensors']] } } } },
    }),
  });
  const info = await inspectComfy(c.url);
  expect(info.missing).toEqual([]);
  expect(info.missingForSharing).toEqual([`model file ${FAST_LORA.file}`]);
  expect(info.workflows).toEqual(['wan22-5b-t2v', 'wan22-5b-i2v']);
});

describe('runJob', () => {
  it('renders, then uploads the clip with its lease', async () => {
    const c = await comfy();
    const loar = await serve(() => ({ json: { ok: true } }));
    expect(await runJob(cfgFor(loar.url), c.url, job(), quiet, never)).toBe('done');
    const put = loar.hits.find((h) => h.key === 'PUT /api/gpu/jobs/gen-1/result')!;
    expect(put.body.equals(MP4)).toBe(true);
    expect(put.headers['x-loar-lease']).toBe('lease-1');
    expect(put.headers.authorization).toBe('Bearer loargpu_t');
  });

  it('gets the start frame from LOAR', async () => {
    const c = await comfy();
    const loar = await serve(({ key }) =>
      key.endsWith('/image') ? { bytes: Buffer.from('png') } : { json: { ok: true } }
    );
    const i2v = job({ workflow: 'wan22-5b-i2v', hasImage: true });
    expect(await runJob(cfgFor(loar.url), c.url, i2v, quiet, never)).toBe('done');
    const sent = JSON.parse(c.hits.find((h) => h.key === 'POST /prompt')!.body.toString());
    expect(sent.prompt['56'].inputs.image).toBe('ref.png');
  });

  it('reports the ComfyUI error', async () => {
    const c = await comfy({
      'GET /history/p1': () => ({
        json: {
          p1: {
            status: {
              status_str: 'error',
              messages: [
                ['execution_error', { node_type: 'KSampler', exception_message: 'out of memory' }],
              ],
            },
          },
        },
      }),
    });
    const loar = await serve(() => ({ json: { ok: true } }));
    expect(await runJob(cfgFor(loar.url), c.url, job(), quiet, never)).toBe('failed');
    const fail = loar.hits.find((h) => h.key === 'POST /api/gpu/jobs/gen-1/fail')!;
    expect(JSON.parse(fail.body.toString()).error).toBe('KSampler: out of memory');
  });

  it('stops only its own prompt when the job is cancelled', async () => {
    const c = await comfy({ 'GET /history/p1': () => ({ json: {} }) });
    const loar = await serve(() => ({ json: { continue: false } }));
    expect(await runJob(cfgFor(loar.url), c.url, job(), quiet, never, 50)).toBe('dropped');
    const stop = c.hits.find((h) => h.key === 'POST /interrupt')!;
    expect(JSON.parse(stop.body.toString())).toEqual({ prompt_id: 'p1' });
    expect(loar.hits.some((h) => h.key.startsWith('PUT'))).toBe(false);
  });

  it('hands the clip back when the agent is stopped', async () => {
    const c = await comfy({ 'GET /history/p1': () => ({ json: {} }) });
    const loar = await serve(() => ({ json: { ok: true, continue: true } }));
    const stop = new AbortController();
    const run = runJob(cfgFor(loar.url), c.url, job(), quiet, stop.signal);
    setTimeout(() => stop.abort(), 200);
    expect(await run).toBe('returned');
    expect(c.hits.some((h) => h.key === 'POST /interrupt')).toBe(true);
    const keys = loar.hits.map((h) => h.key);
    expect(keys).toContain('POST /api/gpu/jobs/gen-1/release');
    expect(keys.some((k) => k.endsWith('/fail'))).toBe(false);
  });

  it('drops the clip without a failure report when the lease is gone', async () => {
    const c = await comfy();
    const loar = await serve(() => ({ status: 409, json: { error: 'gone' } }));
    expect(await runJob(cfgFor(loar.url), c.url, job(), quiet, never)).toBe('dropped');
    expect(loar.hits.some((h) => h.key.endsWith('/fail'))).toBe(false);
  });
});

it('stops with a clear error when the machine was removed', async () => {
  const c = await comfy();
  const loar = await serve(() => ({ status: 401, json: { error: 'This GPU is not connected.' } }));
  await expect(
    startGpu(cfgFor(loar.url), { comfyUrl: c.url, log: quiet, signal: never })
  ).rejects.toThrow('not connected');
});

it('says what sharing is doing and what it earned', () => {
  const info = {
    enabled: true,
    status: 'approved' as const,
    shared: true,
    idle: 'hours',
    earnings: {
      clips: 3,
      waiting: 20_000,
      ready: 0,
      disputed: 0,
      paid: 1_250_000,
      hourly: 350_000,
    },
  };
  const text = describeHost(info);
  expect(text).toContain('outside your sharing hours');
  expect(text).toContain('$0.02');
  expect(text).toContain('$1.25');
  expect(text).toContain('$0.35 an hour, before electricity');
  expect(describeHost({ ...info, status: null })).toContain('ask to join');
});

it("clears a shared clip's prompt even when the render fails", async () => {
  const c = await comfy({
    'GET /history/p1': () => ({ json: { p1: { status: { status_str: 'error' } } } }),
  });
  const loar = await serve(() => ({ json: { ok: true } }));
  const run = (shared: boolean) => runJob(cfgFor(loar.url), c.url, job({ shared }), quiet, never);
  const cleared = () => c.hits.filter((h) => h.key === 'POST /history').length;
  expect(await run(false)).toBe('failed');
  expect(cleared()).toBe(0); // the owner's own history is theirs to keep
  expect(await run(true)).toBe('failed');
  expect(cleared()).toBeGreaterThan(0);
}, 15_000);

it('asks only for its own clips while ComfyUI is busy', async () => {
  const c = await comfy({ 'GET /queue': () => ({ json: { queue_running: [['x']] } }) });
  const stop = new AbortController();
  const loar = await serve(() => {
    stop.abort();
    return { json: { job: null } };
  });
  await startGpu(cfgFor(loar.url), { comfyUrl: c.url, log: quiet, signal: stop.signal });
  expect(JSON.parse(loar.hits[0].body.toString())).toMatchObject({ busy: true });
});
