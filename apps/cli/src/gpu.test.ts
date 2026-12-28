/** The real agent loop against fake LOAR and ComfyUI HTTP servers. */
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';

// Keep this machine's real voice installs (~/.loar/voice) out of the results.
process.env.LOAR_VOICE_DIR = mkdtempSync(joinPath(tmpdir(), 'loar-voice-none-'));
process.env.LOAR_TEXT_DIR = mkdtempSync(joinPath(tmpdir(), 'loar-text-none-'));
import {
  assertSecureServer,
  connectGpu,
  describeHost,
  describeJob,
  inspectComfy,
  runJob,
  startGpu,
} from './gpu.js';
import { buildGraph, FAST_LORA, MODEL_FILES, REQUIRED_NODES } from './gpu-workflows.js';
import { LOADERS, MODELS } from './gpu-models.js';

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

it('makes storyboards without ComfyUI once Blender is installed', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'loar-blender-test-'));
  const before = process.env.LOAR_BLENDER_DIR;
  process.env.LOAR_BLENDER_DIR = dir;
  const stop = new AbortController();
  const loar = await serve(() => {
    stop.abort();
    return { json: { job: null } };
  });
  const start = () =>
    startGpu(cfgFor(loar.url), { comfyUrl: 'http://127.0.0.1:9', log: quiet, signal: stop.signal });
  try {
    await expect(start()).rejects.toThrow('ComfyUI is not reachable');
    const win = process.platform === 'win32';
    const bin = join(dir, 'venv', win ? 'Scripts' : 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, win ? 'python.exe' : 'python'), '');
    await writeFile(join(dir, 'ready.json'), '{"device":["RTX 4070"]}');
    await start();
    expect(JSON.parse(loar.hits[0].body.toString())).toMatchObject({
      gpuName: 'RTX 4070',
      workflows: ['blender-storyboard'],
    });
  } finally {
    if (before === undefined) delete process.env.LOAR_BLENDER_DIR;
    else process.env.LOAR_BLENDER_DIR = before;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('catalog models', () => {
  /** A ComfyUI that has every catalog file except `missing`. */
  const stocked = (missing: string[] = [], outputs?: unknown, bytes?: Buffer) => {
    const byLoader = new Map<string, { input: string; files: string[] }>();
    for (const m of MODELS) {
      for (const f of m.files) {
        const { node, input } = LOADERS[f.folder];
        const entry = byLoader.get(node) ?? { input, files: [] };
        if (!missing.includes(f.name)) entry.files.push(f.name);
        byLoader.set(node, entry);
      }
    }
    const over: Record<string, () => any> = {};
    for (const [node, { input, files }] of byLoader) {
      const wan = (MODEL_FILES as any)[node];
      const all = wan && !missing.includes(wan.file) ? [...files, wan.file] : files;
      over[`GET /object_info/${node}`] = () => ({
        json: { [node]: { input: { required: { [input]: ['COMBO', { options: all }] } } } },
      });
    }
    if (outputs) {
      over['GET /history/p1'] = () => ({
        json: { p1: { status: { status_str: 'success', completed: true }, outputs } },
      });
    }
    if (bytes) over['GET /view'] = () => ({ bytes });
    return comfy(over);
  };

  it('reports every catalog model whose files and nodes are all here', async () => {
    const info = await inspectComfy((await stocked()).url);
    for (const m of MODELS) if (!('engine' in m)) expect(info.workflows).toContain(m.id);
    expect(info.workflows).toContain('wan22-5b-t2v');
  });

  it('reports a voice engine only once `loar gpu voice install` finished', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = await mkdtemp(join(tmpdir(), 'loar-voice-test-'));
    const before = process.env.LOAR_VOICE_DIR;
    process.env.LOAR_VOICE_DIR = dir;
    try {
      const url = (await stocked()).url;
      expect((await inspectComfy(url)).workflows).not.toContain('kokoro-82m');
      const bin = join(dir, 'kokoro', 'venv', process.platform === 'win32' ? 'Scripts' : 'bin');
      await mkdir(bin, { recursive: true });
      await writeFile(join(bin, process.platform === 'win32' ? 'python.exe' : 'python'), '');
      await writeFile(join(dir, 'kokoro', 'ready.json'), '{}');
      const info = await inspectComfy(url);
      expect(info.workflows).toContain('kokoro-82m');
      expect(info.workflows).not.toContain('chatterbox');
    } finally {
      if (before === undefined) delete process.env.LOAR_VOICE_DIR;
      else process.env.LOAR_VOICE_DIR = before;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('leaves out a model that is missing a file, and only that one', async () => {
    const vae = MODELS.find((m) => m.id === 'z-image-turbo')!.files.find(
      (f) => f.folder === 'vae'
    )!;
    const info = await inspectComfy((await stocked([vae.name])).url);
    expect(info.workflows).not.toContain('z-image-turbo');
    expect(info.workflows).toContain('flux2-klein-4b');
  });

  it('renders an image and uploads it as a PNG', async () => {
    const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n'), Buffer.alloc(40)]);
    const c = await stocked(
      [],
      { save: { images: [{ filename: 'flux_00001_.png', subfolder: 'loar', type: 'output' }] } },
      PNG
    );
    const loar = await serve(() => ({ json: { ok: true } }));
    const img = job({
      workflow: 'flux2-klein-4b',
      params: { prompt: 'a fox', width: 1024, height: 1024, seed: 3, upscale: true },
    });
    expect(await runJob(cfgFor(loar.url), c.url, img, quiet, never)).toBe('done');
    const sent = JSON.parse(c.hits.find((h) => h.key === 'POST /prompt')!.body.toString());
    expect(sent.prompt.save.class_type).toBe('SaveImage');
    expect(sent.prompt.upscaled.class_type).toBe('ImageUpscaleWithModel');
    const put = loar.hits.find((h) => h.key === 'PUT /api/gpu/jobs/gen-1/result')!;
    expect(put.headers['content-type']).toBe('image/png');
    expect(put.body.equals(PNG)).toBe(true);
  });

  it('uploads a song as an MP3', async () => {
    const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(40)]);
    const c = await stocked(
      [],
      { save: { audio: [{ filename: 'ace_00001_.mp3', subfolder: 'loar', type: 'output' }] } },
      MP3
    );
    const loar = await serve(() => ({ json: { ok: true } }));
    const song = job({
      workflow: 'ace-step-1.5',
      params: { tags: 'lofi', lyrics: '[instrumental]', seconds: 30, bpm: 90, seed: 3 },
    });
    expect(await runJob(cfgFor(loar.url), c.url, song, quiet, never)).toBe('done');
    const put = loar.hits.find((h) => h.key === 'PUT /api/gpu/jobs/gen-1/result')!;
    expect(put.headers['content-type']).toBe('audio/mpeg');
  });

  it('fails a job whose output is the wrong kind of file', async () => {
    const c = await stocked([], {
      save: { images: [{ filename: 'oops.mp4', subfolder: 'loar', type: 'output' }] },
    });
    const loar = await serve(() => ({ json: { ok: true } }));
    const img = job({
      workflow: 'z-image-turbo',
      params: { prompt: 'a fox', width: 1024, height: 1024, seed: 3, upscale: false },
    });
    expect(await runJob(cfgFor(loar.url), c.url, img, quiet, never)).toBe('failed');
    const fail = loar.hits.find((h) => h.key === 'POST /api/gpu/jobs/gen-1/fail')!;
    expect(JSON.parse(fail.body.toString()).error).toContain('.png');
  });

  it('describes each kind of job in one line', () => {
    expect(describeJob(job())).toBe('clip gen-1: 832x480, 5.0s');
    expect(
      describeJob(job({ workflow: 'wan21-1.3b-t2v', params: { ...params, length: 81 } }))
    ).toBe('clip gen-1: 832x480, 5.1s');
    expect(
      describeJob(
        job({
          workflow: 'flux2-klein-4b',
          params: { prompt: 'x', width: 1024, height: 768, seed: 1, upscale: true },
        })
      )
    ).toBe('image gen-1: flux2-klein-4b, 1024x768 then 4x');
    expect(
      describeJob(
        job({
          workflow: 'ace-step-1.5',
          params: { tags: 'x', lyrics: '', seconds: 60, bpm: 90, seed: 1 },
        })
      )
    ).toBe('song gen-1: ace-step-1.5, 60s');
  });
});
