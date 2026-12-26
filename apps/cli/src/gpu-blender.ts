/**
 * 3D storyboards on your own NVIDIA GPU. Blender comes as a Python module, in
 * its own environment under ~/.loar/blender, made by uv. It runs one job at a
 * time as a child process and never touches ComfyUI.
 *
 * A job is a scene spec: JSON saying who stands where and which cameras to use.
 * The scripts that read it ship with this package (gpu-blender-scripts.gen.ts), so
 * LOAR sends data, never code.
 *
 * `loar gpu blender install` makes the environment and renders a test panel on
 * the card. The agent offers storyboards only once that has worked.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BLENDER_SCRIPTS } from './gpu-blender-scripts.gen.js';

export const BLENDER_WORKFLOW = 'blender-storyboard';

/** bpy 5.3 is built for this Python only. */
const PYTHON = '3.13';
/** Cheap on a GPU; the CPU server uses 16. */
const SAMPLES = 64;
const JOB_TIMEOUT_MS = 20 * 60_000;
const MAX_SPEC_CHARS = 256 * 1024;
const MAX_SHOTS = 12;

export interface StoryboardParams {
  /** The scene spec, as JSON text. */
  specJson: string;
  shots: number;
}

const TEST_SPEC = {
  title: 'Test',
  location: 'room',
  characters: [{ id: 'a' }],
  shots: [{ framing: 'medium', subjects: ['a'] }],
};

export const blenderRoot = () =>
  process.env.LOAR_BLENDER_DIR || join(homedir(), '.loar', 'blender');
const venvPython = () =>
  process.platform === 'win32'
    ? join(blenderRoot(), 'venv', 'Scripts', 'python.exe')
    : join(blenderRoot(), 'venv', 'bin', 'python');
const readyFile = () => join(blenderRoot(), 'ready.json');

/** True once `loar gpu blender install` rendered its test panel. */
export const blenderReady = () => existsSync(readyFile()) && existsSync(venvPython());

/** The card the test panel was rendered on, or null. */
export async function blenderCard(): Promise<string | null> {
  try {
    const { device } = JSON.parse(await readFile(readyFile(), 'utf8')) as { device: unknown };
    return String([device].flat()[0] ?? '').slice(0, 120) || null;
  } catch {
    return null;
  }
}

function run(
  cmd: string,
  args: string[],
  opts: {
    signal?: AbortSignal;
    onLine?: (s: string) => void;
    env?: Record<string, string>;
    /** What to call it in an error. */
    name?: string;
  } = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...opts.env },
      signal: opts.signal,
      windowsHide: true,
    });
    let partial = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => {
      const lines = (partial + d).split('\n');
      partial = lines.pop()!;
      for (const l of lines) opts.onLine?.(l);
    });
    child.stderr.on('data', (d: Buffer) => (err = (err + d).slice(-8000)));
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        e.code === 'ENOENT' && opts.name === 'uv'
          ? new Error('uv is not installed. Get it from https://docs.astral.sh/uv/ and try again.')
          : e
      )
    );
    child.on('close', (code) => {
      if (code === 0) return resolve();
      const last = err.trim().split('\n').slice(-3).join(' | ');
      reject(new Error(`${opts.name ?? 'Blender'} failed: ${last || `exit ${code}`}`));
    });
  });
}

/** Written before every job, so updating the CLI also updates the engine. */
async function writeScripts(): Promise<string> {
  const dir = join(blenderRoot(), 'scripts');
  await mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(BLENDER_SCRIPTS)) {
    const file = join(dir, name);
    if ((await readFile(file, 'utf8').catch(() => null)) !== text) await writeFile(file, text);
  }
  return join(dir, 'storyboard.py');
}

export interface BlenderInstall {
  /** The uv program; the desktop app brings its own. */
  uv?: string;
  /** Extra settings for uv. */
  uvEnv?: Record<string, string>;
  signal?: AbortSignal;
  /** Called when the download is over and the test panel starts. */
  onTest?: () => void;
}

export async function installBlender(
  log: (s: string) => void,
  opts: BlenderInstall = {}
): Promise<void> {
  const { signal } = opts;
  const uv = (...args: string[]) =>
    run(opts.uv ?? (process.env.LOAR_UV || 'uv'), args, { signal, env: opts.uvEnv, name: 'uv' });
  if (process.platform === 'darwin') {
    throw new Error(
      'Storyboards need an NVIDIA graphics card for now, so this Mac cannot run them.'
    );
  }
  const root = blenderRoot();
  log(`Installing Blender into ${root} (about 1.2 GB)`);
  await rm(readyFile(), { force: true });
  await mkdir(root, { recursive: true });
  await writeScripts();
  await uv('venv', '--allow-existing', '--python', PYTHON, join(root, 'venv'));
  log('Downloading Blender');
  await uv(
    'pip',
    'install',
    '--python',
    venvPython(),
    '-r',
    join(root, 'scripts', 'requirements.txt')
  );
  opts.onTest?.();
  log('Rendering a test panel on your graphics card (the first one can take a few minutes)');
  const out = join(root, 'test');
  await rm(out, { recursive: true, force: true });
  await renderStoryboard({ specJson: JSON.stringify(TEST_SPEC), shots: 1 }, out, { signal });
  const { device } = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')) as {
    device: unknown;
  };
  await writeFile(readyFile(), JSON.stringify({ device, at: new Date().toISOString() }));
  log(
    `Storyboards are ready on ${[device].flat().join(', ')}. Test panel: ${join(out, 'shot_01.png')}`
  );
}

/** Render every panel plus the contact sheet into `out`. Returns their paths, panels in order. */
export async function renderStoryboard(
  params: StoryboardParams,
  out: string,
  opts: { signal?: AbortSignal; onPanel?: (done: number) => void } = {}
): Promise<{ panels: string[]; sheet: string }> {
  const { specJson, shots } = params;
  if (typeof specJson !== 'string' || specJson.length > MAX_SPEC_CHARS) {
    throw new Error('Refusing job: the scene is invalid');
  }
  if (!Number.isInteger(shots) || shots < 1 || shots > MAX_SHOTS) {
    throw new Error('Refusing job: shots is out of range');
  }
  const script = await writeScripts();
  await mkdir(out, { recursive: true });
  const spec = join(out, 'spec.json');
  await writeFile(spec, specJson);
  const timeout = AbortSignal.timeout(JOB_TIMEOUT_MS);
  await run(
    venvPython(),
    [script, spec, '--out', out, '--device', 'gpu', '--only', 'panels', '--samples', `${SAMPLES}`],
    {
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      onLine: (line) => {
        const done = /^\{"progress": (\d+)/.exec(line)?.[1];
        if (done) opts.onPanel?.(Number(done));
      },
    }
  ).catch((err) => {
    throw timeout.aborted ? new Error('Blender took longer than 20 minutes') : err;
  });
  const panels = Array.from({ length: shots }, (_, i) =>
    join(out, `shot_${String(i + 1).padStart(2, '0')}.png`)
  );
  const sheet = join(out, 'storyboard.png');
  const missing = [...panels, sheet].find((f) => !existsSync(f));
  if (missing) throw new Error('Blender finished without making every panel');
  return { panels, sheet };
}
