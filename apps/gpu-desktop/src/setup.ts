/**
 * Installs a private ComfyUI under the app's data folder. Every step can be
 * interrupted and run again; finished steps are skipped.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { download, verified } from './download';
import { removeFolder } from './files';
import { freeBytes, type Verdict } from './machine';
import {
  COMFY_COMMIT,
  COMFY_URL,
  downloadsFor,
  PYTHON,
  RUNTIME_BYTES,
  TORCH,
  UV_BUILDS,
  type Kind,
  type Model,
} from './manifest';
import { Plan, type Progress } from './progress';

/** uv's cache once everything is unpacked: measured on Linux, a guess for Mac. */
const CACHE_BYTES = process.platform === 'darwin' ? 1.6e9 : 7.6e9;

export const paths = (root: string) => ({
  root,
  comfy: join(root, 'comfyui'),
  models: join(root, 'models'),
  venv: join(root, 'venv'),
  python:
    process.platform === 'win32'
      ? join(root, 'venv', 'Scripts', 'python.exe')
      : join(root, 'venv', 'bin', 'python'),
  uv: join(root, 'tools', process.platform === 'win32' ? 'uv.exe' : 'uv'),
  modelConfig: join(root, 'model-paths.yaml'),
  stamp: join(root, 'installed.json'),
  output: join(root, 'output'),
});
export type Paths = ReturnType<typeof paths>;

/** Changes whenever the pinned runtime does, so an app update reinstalls it. */
const runtimeId = (v: Verdict) => JSON.stringify([COMFY_COMMIT, PYTHON, TORCH, v.torchIndex]);

export async function isInstalled(
  p: Paths,
  v: Verdict,
  skip: readonly Kind[] = []
): Promise<boolean> {
  try {
    const s = JSON.parse(await readFile(p.stamp, 'utf8'));
    // An app update that adds a model makes the card set up again; files it has are kept.
    const have = new Set<string>(s.sha256 ?? []);
    return (
      s.runtime === runtimeId(v) &&
      s.models.every((f: string) => existsSync(f)) &&
      downloadsFor(v, skip).every((m) => have.has(m.sha256))
    );
  } catch {
    return false;
  }
}

function exec(cmd: string, args: string[], env: Record<string, string>, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...env },
      signal,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let tail = '';
    child.stderr.on('data', (d) => (tail = (tail + d).slice(-2000)));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${args[0]} failed: ${tail.trim().slice(-600)}`))
    );
  });
}

/** Windows 10+, macOS and Linux all ship a tar; Windows' also reads zip. */
const untar = (file: string, into: string, strip: number, signal: AbortSignal) =>
  exec(
    process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar',
    ['-xf', file, '-C', into, `--strip-components=${strip}`],
    {},
    signal
  );

/** ComfyUI's extra_model_paths format. JSON strings are valid YAML strings. */
export function modelPathsYaml(folders: Map<string, Set<string>>): string {
  const lines = ['loar:'];
  for (const [kind, dirs] of folders) {
    lines.push(`  ${kind}: ${JSON.stringify([...dirs].join('\n'))}`);
  }
  return lines.join('\n') + '\n';
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, e.name);
    if (e.isDirectory()) total += await folderBytes(path);
    else if (e.isFile())
      total += await stat(path).then(
        (s) => s.size,
        () => 0
      );
  }
  return total;
}

/** uv reports nothing we can read, so watch its cache fill up instead. */
export function watchFolder(dir: string, expected: number, on: (fraction: number) => void) {
  let stopped = false;
  void (async () => {
    while (!stopped) {
      const bytes = await folderBytes(dir);
      if (!stopped) on(Math.min(0.98, bytes / expected));
      await new Promise((r) => setTimeout(r, 2_000));
    }
  })();
  return () => (stopped = true);
}

/** Keeps uv's Python and downloads inside the app's folder. */
export const uvEnv = (p: Paths) => ({
  UV_PYTHON_INSTALL_DIR: join(p.root, 'python'),
  UV_CACHE_DIR: join(p.root, 'uv-cache'),
  UV_NO_CONFIG: '1',
});

/** Puts the pinned uv at `p.uv`. */
export async function fetchUv(p: Paths, signal: AbortSignal): Promise<void> {
  const uv = UV_BUILDS[`${process.platform}-${process.arch}`];
  if (!uv) throw new Error('This kind of computer is not supported.');
  const tools = join(p.root, 'tools');
  await mkdir(tools, { recursive: true });
  const archive = join(tools, uv.name);
  if (!(await verified(archive, uv, signal))) await download(uv, archive, () => {}, signal);
  await untar(archive, tools, uv.name.endsWith('.zip') ? 0 : 1, signal);
}

export async function setup(opts: {
  root: string;
  verdict: Verdict;
  /** Models folders the user already has, e.g. from their own ComfyUI. Read only. */
  modelDirs: string[];
  onProgress: (p: Progress) => void;
  signal: AbortSignal;
  /** Leave room at the end of the bar for a test clip. */
  withTest?: boolean;
  /** Kinds the user chose not to download. */
  skip?: readonly Kind[];
}): Promise<Plan> {
  const { verdict, onProgress, signal } = opts;
  if (!verdict.ok) throw new Error(verdict.message ?? 'This computer cannot render.');
  const p = paths(opts.root);
  await mkdir(p.root, { recursive: true });

  // ── What is already here ──
  const runtime = runtimeId(verdict);
  const runtimeReady = await readFile(join(p.venv, 'loar-runtime'), 'utf8').then(
    (s) => s === runtime,
    () => false
  );
  const MODELS = downloadsFor(verdict, opts.skip);
  const dirs = [p.models, ...opts.modelDirs];
  // Size alone says what will probably be reused; the checksum decides below.
  const likely: Model[] = [];
  for (const m of MODELS) {
    for (const dir of dirs) {
      const size = await stat(join(dir, m.folder, m.name)).then(
        (s) => s.size,
        () => -1
      );
      if (size === m.bytes) {
        likely.push(m);
        break;
      }
    }
  }
  const sum = (list: Model[]) => list.reduce((n, m) => n + m.bytes, 0);
  const toCheck = sum(likely);
  const toFetch = sum(MODELS) - toCheck;
  const plan = new Plan(
    [
      { id: 'check', label: 'Checking files you already have', seconds: 1 + toCheck / 500e6 },
      ...(runtimeReady
        ? []
        : [{ id: 'engine', label: 'Installing the video engine', seconds: 300 }]),
      ...(toFetch ? [{ id: 'models', label: 'Downloading models', seconds: toFetch / 20e6 }] : []),
      ...(opts.withTest && verdict.fullVideo && !opts.skip?.includes('video')
        ? [{ id: 'test', label: 'Rendering a test clip', seconds: 150 }]
        : []),
    ],
    onProgress
  );
  plan.report('check', 0);
  const found = new Map<Model, string>();
  let checked = 0;
  for (const m of MODELS) {
    for (const dir of dirs) {
      const file = join(dir, m.folder, m.name);
      const onBytes = (done: number) => plan.report('check', (checked + done) / (toCheck || 1));
      if (await verified(file, m, signal, onBytes)) {
        checked += m.bytes;
        found.set(m, file);
        break;
      }
    }
  }
  const missing = MODELS.filter((m) => !found.has(m));
  const need = sum(missing) + (runtimeReady ? 0 : RUNTIME_BYTES);
  const free = await freeBytes(p.root);
  if (free < need + 2e9) {
    const gb = (n: number) => Math.ceil(n / 1e9);
    throw new Error(`Not enough disk space: ${gb(need + 2e9)} GB needed, ${gb(free)} GB free.`);
  }

  // ── Python and ComfyUI ──
  if (!runtimeReady) {
    plan.report('engine', 0);
    const tools = join(p.root, 'tools');
    await fetchUv(p, signal);

    const res = await fetch(COMFY_URL, { signal });
    if (!res.ok) throw new Error(`Could not download ComfyUI (${res.status})`);
    const tgz = join(tools, 'comfyui.tar.gz');
    await writeFile(tgz, Buffer.from(await res.arrayBuffer()));
    // Unpacked in place: Windows refuses to rename a folder while antivirus is
    // scanning it. The venv holds the "finished" mark, so it goes first, and an
    // interrupted install starts again.
    await removeFolder(p.venv);
    await removeFolder(p.comfy);
    await removeFolder(`${p.comfy}.new`); // left behind by 0.1.1 and older
    await mkdir(p.comfy, { recursive: true });
    await untar(tgz, p.comfy, 1, signal);

    const env = uvEnv(p);
    const uvRun = (...args: string[]) => exec(p.uv, args, env, signal);
    const unwatch = watchFolder(env.UV_CACHE_DIR, CACHE_BYTES, (f) => plan.report('engine', f));
    try {
      await uvRun('venv', '--python', PYTHON, '--managed-python', p.venv);
      await uvRun(
        'pip',
        'install',
        '--python',
        p.python,
        ...TORCH,
        ...(verdict.torchIndex ? ['--index-url', verdict.torchIndex] : [])
      );
      await uvRun('pip', 'install', '--python', p.python, '-r', join(p.comfy, 'requirements.txt'));
    } finally {
      unwatch();
    }
    await removeFolder(env.UV_CACHE_DIR);
    await writeFile(join(p.venv, 'loar-runtime'), runtime);
  }

  // ── Models ──
  const total = sum(missing);
  let before = 0;
  for (const m of missing) {
    const file = join(p.models, m.folder, m.name);
    await download(m, file, (done) => plan.report('models', (before + done) / total), signal);
    before += m.bytes;
    found.set(m, file);
  }

  const folders = new Map<string, Set<string>>();
  for (const [m, file] of found) {
    const dir = file.slice(0, -(m.name.length + 1));
    folders.set(m.folder, (folders.get(m.folder) ?? new Set()).add(dir));
  }
  await writeFile(p.modelConfig, modelPathsYaml(folders));
  await writeFile(
    p.stamp,
    JSON.stringify({
      runtime,
      models: [...found.values()],
      sha256: [...found.keys()].map((m) => m.sha256),
    })
  );
  return plan;
}
