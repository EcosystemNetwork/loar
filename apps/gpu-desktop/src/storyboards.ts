/**
 * Adds Blender for 3D storyboards. It is separate from setup because most
 * people don't need it, and it lives in the same folder `loar gpu blender
 * install` uses, so either one finds the other's.
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { blenderRoot, installBlender } from '../../cli/src/gpu-blender';
import { removeFolder } from './files';
import { freeBytes, type Machine } from './machine';
import { Plan, type Progress } from './progress';
import { fetchUv, uvEnv, watchFolder, type Paths } from './setup';

/** Python and Blender, unpacked. */
export const BLENDER_BYTES = 1.2e9;
/** uv holds a second copy until the install is over. */
const NEEDED_BYTES = 2 * BLENDER_BYTES + 1e9;

/** Blender's GPU renderer is only set up for NVIDIA cards here. */
export const canStoryboard = (m: Pick<Machine, 'kind'> | null) => m?.kind === 'nvidia';

/** Nothing else may be using the graphics card: this ends with a test render. */
export async function addStoryboards(
  p: Paths,
  o: { signal: AbortSignal; onProgress: (x: Progress) => void; log: (s: string) => void }
): Promise<void> {
  const root = blenderRoot();
  await mkdir(root, { recursive: true });
  const free = await freeBytes(root);
  if (free < NEEDED_BYTES) {
    const gb = (n: number) => Math.ceil(n / 1e9);
    throw new Error(`Not enough disk space: ${gb(NEEDED_BYTES)} GB needed, ${gb(free)} GB free.`);
  }
  const plan = new Plan(
    [
      { id: 'blender', label: 'Downloading Blender', seconds: 90 },
      { id: 'panel', label: 'Rendering a test panel', seconds: 120 },
    ],
    o.onProgress
  );
  plan.report('blender', 0);
  await fetchUv(p, o.signal);
  // Python goes beside Blender: the CLI uses both, and may outlive this app.
  const env = { ...uvEnv(p), UV_PYTHON_INSTALL_DIR: join(root, 'python') };
  const unwatch = watchFolder(env.UV_CACHE_DIR, BLENDER_BYTES, (f) => plan.report('blender', f));
  let ticker: NodeJS.Timeout | undefined;
  try {
    await installBlender(o.log, {
      uv: p.uv,
      uvEnv: { ...env, UV_PYTHON_PREFERENCE: 'only-managed' },
      signal: o.signal,
      onTest: () => {
        unwatch();
        const started = Date.now();
        const tick = () =>
          plan.report('panel', Math.min(0.95, (Date.now() - started) / 1000 / 120));
        tick();
        ticker = setInterval(tick, 1_000); // Blender says nothing until the panel is done
      },
    });
  } finally {
    unwatch();
    clearInterval(ticker);
    await removeFolder(env.UV_CACHE_DIR);
  }
}
