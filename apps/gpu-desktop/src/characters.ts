/**
 * Adds the small language model that plays LOAR characters the way a game on
 * this computer would. Separate from setup because most people don't need it,
 * and in the same folder `loar gpu text install` uses, so either finds the other's.
 */
import { mkdir } from 'node:fs/promises';
import { canRunText, installText, TEXT_BYTES, textRoot } from '../../cli/src/gpu-text';
import { download } from './download';
import { freeBytes, type Machine } from './machine';
import { Plan, type Progress } from './progress';

export const canPlayCharacters = (m: Pick<Machine, 'kind'> | null) =>
  m?.kind === 'nvidia' && canRunText();

/** Nothing else may be using the graphics card: this ends with a test line. */
export async function addCharacters(o: {
  signal: AbortSignal;
  onProgress: (x: Progress) => void;
  log: (s: string) => void;
}): Promise<void> {
  const root = textRoot();
  await mkdir(root, { recursive: true });
  const free = await freeBytes(root);
  const needed = TEXT_BYTES + 1e9;
  if (free < needed) {
    const gb = (n: number) => Math.ceil(n / 1e9);
    throw new Error(`Not enough disk space: ${gb(needed)} GB needed, ${gb(free)} GB free.`);
  }
  const plan = new Plan(
    [
      { id: 'model', label: 'Downloading the character model', seconds: TEXT_BYTES / 20e6 },
      { id: 'line', label: 'Asking it for a test line', seconds: 20 },
    ],
    o.onProgress
  );
  plan.report('model', 0);
  await installText(o.log, {
    signal: o.signal,
    fetchFile: download,
    onProgress: (f) => plan.report('model', f),
    onTest: () => plan.report('line', 0),
  });
}
