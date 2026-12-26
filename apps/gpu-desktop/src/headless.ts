/**
 * The same installer and worker without a window, for servers and testing.
 *   node dist/headless.cjs check | setup | storyboards | test | run
 *     --data DIR  --models DIR (repeatable; an existing ComfyUI models folder)
 */
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { connectGpu, startGpu, type GpuConfig } from '../../cli/src/gpu';
import { clearOutput, speedTest, startComfy } from './comfy';
import { estimate } from './earnings';
import { detectMachine, judge } from './machine';
import { isInstalled, paths, setup } from './setup';
import { addStoryboards, canStoryboard } from './storyboards';
import { Worker } from './worker';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { data: { type: 'string' }, models: { type: 'string', multiple: true } },
});
const root = values.data ?? join(homedir(), '.loar', 'gpu');
const p = paths(root);
const say = (s: string) => process.stdout.write(`${s}\n`);
const stop = new AbortController();
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => stop.abort());

async function main() {
  const cmd = positionals[0] ?? 'check';
  const machine = await detectMachine();
  const verdict = judge(machine);
  say(`${machine.gpuName ?? 'No supported GPU'}, ${machine.memoryGb.toFixed(0)} GB`);
  if (verdict.message) say(verdict.message);
  if (!verdict.ok) return 1;
  if (cmd === 'check')
    return (say((await isInstalled(p, verdict)) ? 'Installed.' : 'Not installed.'), 0);

  if (cmd === 'setup') {
    await setup({
      root,
      verdict,
      modelDirs: values.models ?? [],
      signal: stop.signal,
      onProgress: (() => {
        let last = '';
        return (x) => {
          const line = `${String(x.percent).padStart(3)}%  ${x.step} (step ${x.number} of ${x.of})`;
          if (line !== last) say((last = line));
        };
      })(),
    });
    return 0;
  }
  if (cmd === 'storyboards') {
    if (!canStoryboard(machine)) throw new Error('3D storyboards need an NVIDIA graphics card.');
    await addStoryboards(p, { signal: stop.signal, onProgress: () => {}, log: say });
    return 0;
  }
  if (!(await isInstalled(p, verdict))) throw new Error('Run setup first.');
  if (cmd === 'test') {
    const engine = await startComfy(p, machine.index, stop.signal);
    try {
      const r = await speedTest(engine.url, machine.index, stop.signal);
      say(JSON.stringify({ ...r, estimate: estimate(r.seconds, r.watts, 0.17) }, null, 2));
    } finally {
      await engine.stop();
      await clearOutput(p, 0);
    }
    return 0;
  }
  if (cmd === 'run') {
    const file = join(root, 'account.json');
    let account: GpuConfig;
    if (existsSync(file)) account = JSON.parse(await readFile(file, 'utf8'));
    else {
      const url = process.env.LOAR_SERVER_URL ?? 'https://api.loar.fun';
      account = await connectGpu(url, { log: say, signal: stop.signal, open: () => {} });
      await mkdir(root, { recursive: true });
      await writeFile(file, JSON.stringify(account), { mode: 0o600 });
      await chmod(file, 0o600);
    }
    const worker = new Worker({
      startEngine: (s) => startComfy(p, machine.index, s),
      runAgent: startGpu,
      onChange: ({ state, error }) => say(error ? `[${state}] ${error}` : `[${state}]`),
      log: say,
      onDisconnected: () => stop.abort(),
    });
    await worker.setAccount(account);
    const sweep = setInterval(() => void clearOutput(p, 10 * 60_000), 5 * 60_000);
    await new Promise<void>((r) => {
      if (stop.signal.aborted) r();
      stop.signal.addEventListener('abort', () => r(), { once: true });
    });
    clearInterval(sweep);
    await worker.shutdown();
    await clearOutput(p, 0);
    return 0;
  }
  throw new Error('Usage: check | setup | storyboards | test | run');
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  }
);
