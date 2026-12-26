/** The storyboard engine with a stand-in for Blender's Python. */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BLENDER_SCRIPTS } from './gpu-blender-scripts.gen.js';
import { blenderReady, installBlender, renderStoryboard } from './gpu-blender.js';
import { describeJob, inspectComfy, runJob } from './gpu.js';

let root: string;
/** Runs instead of python: `$1` is storyboard.py, `$2` the spec, `$4` the output folder. */
function fakePython(body: string) {
  const dir = join(root, 'venv', 'bin');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'python'), `#!/bin/sh\necho "$@" > "${root}/args"\n${body}\n`);
  chmodSync(join(dir, 'python'), 0o755);
}
const RENDERS = `
printf PNG1 > "$4/shot_01.png"; echo '{"progress": 1, "of": 2, "file": "shot_01.png"}'
printf PNG2 > "$4/shot_02.png"; echo '{"progress": 2, "of": 2, "file": "shot_02.png"}'
printf SHEET > "$4/storyboard.png"`;
const params = { specJson: '{"title":"T"}', shots: 2 };

const servers: Server[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'loar-blender-test-'));
  process.env.LOAR_BLENDER_DIR = root;
  process.env.LOAR_VOICE_DIR = join(root, 'no-voice');
});
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  rmSync(root, { recursive: true, force: true });
});

async function serve(answer: (key: string, body: Buffer) => { status?: number; json?: unknown }) {
  const hits: Array<{ key: string; body: string }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const key = `${req.method} ${req.url}`;
    hits.push({ key, body: Buffer.concat(chunks).toString() });
    const out = answer(key, Buffer.concat(chunks));
    res.statusCode = out.status ?? 200;
    res.end(JSON.stringify(out.json ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, hits };
}
const job = {
  id: 'storyboard_1',
  leaseId: 'lease',
  workflow: 'blender-storyboard',
  params,
  hasImage: false,
};
const run = async (
  loar: { url: string },
  comfy: { url: string },
  stop?: AbortSignal,
  beat?: number
) =>
  runJob(
    { agentId: 'a', token: 'loargpu_t', serverUrl: loar.url },
    comfy.url,
    job,
    () => {},
    stop ?? new AbortController().signal,
    beat
  );

describe('embedded scripts', () => {
  it('match the skill (run `pnpm --filter @loar/cli embed:blender` if this fails)', () => {
    for (const [name, text] of Object.entries(BLENDER_SCRIPTS)) {
      const url = new URL(
        `../../../skills/loar-blender-storyboard/scripts/${name}`,
        import.meta.url
      );
      expect(readFileSync(url, 'utf8') === text, name).toBe(true);
    }
  });
});

describe.skipIf(process.platform === 'win32')('storyboards on this GPU', () => {
  it('is offered only after the install has rendered a test panel', async () => {
    const comfy = await serve(() => ({ json: {} }));
    fakePython(RENDERS);
    expect(blenderReady()).toBe(false);
    expect((await inspectComfy(comfy.url)).workflows).not.toContain('blender-storyboard');
    writeFileSync(join(root, 'ready.json'), '{}');
    expect((await inspectComfy(comfy.url)).workflows).toContain('blender-storyboard');
  });

  it('installs with the uv it is given, and is ready only once the test panel works', async () => {
    const uv = join(root, 'my-uv');
    writeFileSync(uv, `#!/bin/sh\necho "$UV_CACHE_DIR $1" >> "${root}/uv-args"\n`);
    chmodSync(uv, 0o755);
    const install = (o = {}) =>
      installBlender(() => {}, { uv, uvEnv: { UV_CACHE_DIR: 'cache' }, ...o });

    fakePython('echo "no NVIDIA graphics card" >&2; exit 3');
    await expect(install()).rejects.toThrow(/no NVIDIA/);
    expect(blenderReady()).toBe(false);

    fakePython(`${RENDERS}\necho '{"device": ["RTX"]}' > "$4/manifest.json"`);
    let tested = 0;
    await install({ onTest: () => tested++ });
    expect([tested, blenderReady()]).toEqual([1, true]);
    expect(readFileSync(join(root, 'uv-args'), 'utf8')).toMatch(/^cache venv\ncache pip\n/);

    // Installing again and stopping halfway must not leave it marked ready.
    fakePython('exec sleep 30');
    const stop = new AbortController();
    await expect(
      install({ signal: stop.signal, onTest: () => setTimeout(() => stop.abort(), 50) })
    ).rejects.toThrow();
    expect(blenderReady()).toBe(false);
  });

  it('renders on the GPU only, never makes a .blend, and reports each panel', async () => {
    fakePython(RENDERS);
    const seen: number[] = [];
    const out = join(root, 'out');
    const res = await renderStoryboard(params, out, { onPanel: (n) => seen.push(n) });
    expect(seen).toEqual([1, 2]);
    expect(res.panels.map((p) => readFileSync(p, 'utf8'))).toEqual(['PNG1', 'PNG2']);
    expect(readFileSync(join(out, 'spec.json'), 'utf8')).toBe(params.specJson);
    expect(readFileSync(join(root, 'args'), 'utf8')).toMatch(/--device gpu --only panels/);
  });

  it('frees ComfyUI memory, then uploads every panel before the contact sheet', async () => {
    fakePython(RENDERS);
    const loar = await serve(() => ({ json: { continue: true } }));
    const comfy = await serve(() => ({ json: {} }));
    expect(await run(loar, comfy)).toBe('done');
    expect(loar.hits.map((h) => [h.key, h.body])).toEqual([
      ['PUT /api/gpu/jobs/storyboard_1/panels/1', 'PNG1'],
      ['PUT /api/gpu/jobs/storyboard_1/panels/2', 'PNG2'],
      ['PUT /api/gpu/jobs/storyboard_1/result', 'SHEET'],
    ]);
    const asked = comfy.hits.map((h) => h.key).filter((k) => !k.startsWith('GET /ws'));
    expect(asked).toEqual(['GET /queue', 'POST /free']);
  });

  it("leaves the owner's own ComfyUI work alone", async () => {
    fakePython(RENDERS);
    const loar = await serve(() => ({}));
    const comfy = await serve(() => ({ json: { queue_running: [1] } }));
    expect(await run(loar, comfy)).toBe('done');
    expect(comfy.hits.map((h) => h.key)).not.toContain('POST /free');
  });

  it("reports Blender's own error", async () => {
    fakePython('echo "Blender found no NVIDIA graphics card." >&2; exit 3');
    const loar = await serve(() => ({}));
    expect(await run(loar, await serve(() => ({})))).toBe('failed');
    expect(loar.hits.at(-1)!.key).toBe('POST /api/gpu/jobs/storyboard_1/fail');
    expect(loar.hits.at(-1)!.body).toContain('no NVIDIA graphics card');
  });

  it('stops Blender when the board is cancelled, and hands the job back on shutdown', async () => {
    fakePython('exec sleep 30');
    const gone = await serve(() => ({ json: { continue: false } }));
    const comfy = await serve(() => ({}));
    expect(await run(gone, comfy, undefined, 50)).toBe('dropped');
    const loar = await serve(() => ({ json: { continue: true } }));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    expect(await run(loar, comfy, stop.signal)).toBe('returned');
    expect(loar.hits.at(-1)!.key).toBe('POST /api/gpu/jobs/storyboard_1/release');
  }, 10_000);

  it('refuses bad jobs and incomplete renders', async () => {
    fakePython('printf PNG1 > "$4/shot_01.png"');
    const out = join(root, 'out');
    await expect(renderStoryboard({ ...params, shots: 99 }, out)).rejects.toThrow(/out of range/);
    await expect(renderStoryboard({ shots: 1 } as never, out)).rejects.toThrow(/invalid/);
    await expect(renderStoryboard(params, out)).rejects.toThrow(/every panel/);
  });

  it('describes a job by its shots', () => {
    expect(describeJob(job)).toBe('storyboard 1: 2 shots');
  });
});
