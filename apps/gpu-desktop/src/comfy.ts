/** Runs the private ComfyUI, on localhost only, and measures it. */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { buildGraph, FAST_WORKFLOW } from '../../cli/src/gpu-workflows';
import { cudaEnv, gpuLoad } from './machine';
import { ClipProgress } from './progress';
import type { Paths } from './setup';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });

export interface Comfy {
  url: string;
  /** Resolves when the process ends, however it ends. */
  exited: Promise<void>;
  stop(): Promise<void>;
}

export function comfyArgs(p: Paths, port: number, platform = process.platform): string[] {
  return [
    join(p.comfy, 'main.py'),
    ...['--listen', '127.0.0.1', '--port', String(port)],
    ...['--extra-model-paths-config', p.modelConfig],
    ...['--output-directory', p.output, '--database-url', 'sqlite:///:memory:'],
    '--disable-all-custom-nodes',
    '--disable-api-nodes',
    ...(platform === 'darwin' ? [] : ['--fast-disk', '--disable-pinned-memory']),
  ];
}

export async function startComfy(
  p: Paths,
  gpuIndex: number | null,
  signal: AbortSignal,
  /** 0 to 1 for the clip being rendered. */
  onClip: (fraction: number) => void = () => {}
): Promise<Comfy> {
  await mkdir(p.output, { recursive: true });
  const port = await freePort();
  const child: ChildProcess = spawn(p.python, ['-s', ...comfyArgs(p, port)], {
    cwd: p.comfy,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Lets a Mac use the CPU for the few operations Metal lacks.
    env: {
      ...process.env,
      ...cudaEnv(gpuIndex),
      PYTORCH_ENABLE_MPS_FALLBACK: '1',
      PYTHONUNBUFFERED: '1',
    },
  });
  let tail = '';
  const clip = new ClipProgress();
  let shown = 0;
  for (const s of [child.stdout!, child.stderr!]) {
    s.on('data', (d) => {
      const text = String(d);
      tail = (tail + text).slice(-3000);
      clip.read(text);
    });
  }
  const ticker = setInterval(() => {
    const f = clip.at();
    if (f !== shown) onClip((shown = f));
  }, 1_000);
  let ended = false;
  const exited = new Promise<void>((r) => {
    const end = () => {
      clearInterval(ticker);
      ended = true;
      r();
    };
    child.once('exit', end);
    child.once('error', (e) => {
      tail += e.message;
      end();
    });
  });
  const stop = async () => {
    if (ended) return;
    child.kill();
    const force = setTimeout(() => child.kill('SIGKILL'), 8_000);
    await exited;
    clearTimeout(force);
  };

  const url = `http://127.0.0.1:${port}`;
  const giveUpAt = Date.now() + 5 * 60_000; // first start compiles Python files
  try {
    for (;;) {
      if (ended) throw new Error(`The video engine stopped: ${tail.trim().slice(-500)}`);
      if (Date.now() > giveUpAt) throw new Error('The video engine did not start.');
      const ok = await fetch(`${url}/system_stats`, { signal: AbortSignal.timeout(3_000) }).then(
        (r) => r.ok,
        () => false
      );
      if (ok) return { url, exited, stop };
      await wait(500, signal);
    }
  } catch (err) {
    await stop();
    throw err;
  }
}

/** Finished clips are uploaded from memory, so copies here are only clutter. */
export async function clearOutput(p: Paths, olderThanMs: number): Promise<void> {
  const dir = join(p.output, 'loar');
  for (const f of await readdir(dir).catch(() => [])) {
    const s = await stat(join(dir, f)).catch(() => null);
    if (s && Date.now() - s.mtimeMs >= olderThanMs) await rm(join(dir, f), { force: true });
  }
}

export interface SpeedTest {
  /** Seconds for one 5-second 480p clip, the way shared clips are made. */
  seconds: number;
  watts: number | null;
  at: string;
}

export async function speedTest(
  url: string,
  gpuIndex: number | null,
  signal: AbortSignal
): Promise<SpeedTest> {
  const started = Date.now();
  const res = await fetch(`${url}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      prompt: buildGraph(FAST_WORKFLOW, {
        prompt: 'A red fox trots through fresh snow in a pine forest at sunrise, tracking shot',
        negativePrompt: '',
        width: 832,
        height: 480,
        length: 121,
        seed: Date.now(), // a repeated seed would be answered from cache
      }),
    }),
    signal,
  });
  if (!res.ok) throw new Error(`The test clip was refused: ${(await res.text()).slice(0, 400)}`);
  const { prompt_id: id } = (await res.json()) as { prompt_id: string };
  const watts: number[] = [];
  while (Date.now() - started < 60 * 60_000) {
    await wait(1_000, signal);
    const elapsed = Math.round((Date.now() - started) / 1000);
    if (elapsed % 5 === 0) {
      const load = await gpuLoad(gpuIndex);
      if (load?.watts != null) watts.push(load.watts);
    }
    const entry = ((await (await fetch(`${url}/history/${id}`, { signal })).json()) as any)[id];
    if (entry?.status?.status_str === 'error') {
      const e = entry.status.messages?.find((m: any) => m[0] === 'execution_error')?.[1];
      throw new Error(`The test clip failed: ${e?.exception_message ?? 'unknown error'}`);
    }
    if (entry?.status?.completed) {
      return {
        seconds: Math.round((Date.now() - started) / 1000),
        watts: watts.length ? Math.round(watts.reduce((a, b) => a + b) / watts.length) : null,
        at: new Date().toISOString(),
      };
    }
  }
  throw new Error('The test clip took over an hour, so this computer is too slow.');
}
