/**
 * Writes graphs.json: the exact graphs LOAR sends hosts, one per benchmark job.
 * Run from apps/cli:  npx tsx ../../scripts/gpu-bench/graphs.ts
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildModelGraph } from '../../apps/cli/src/gpu-models';

const P =
  'A lighthouse keeper in a yellow raincoat climbs a spiral staircase, holding a glowing lantern, storm light through the window, cinematic';
const NEG = 'blurry, distorted, low quality';

/** Job name → [model id, params]. README.md's job table describes each. */
export const JOBS: Record<string, [string, unknown]> = {
  klein: ['flux2-klein-4b', { prompt: P, width: 1024, height: 1024, seed: 1, upscale: false }],
  zimage: ['z-image-turbo', { prompt: P, width: 1024, height: 1024, seed: 1, upscale: false }],
  upscale: ['flux2-klein-4b', { prompt: P, width: 512, height: 512, seed: 1, upscale: true }],
  wan13: [
    'wan21-1.3b-t2v',
    { prompt: P, negativePrompt: NEG, width: 832, height: 480, length: 81, seed: 1 },
  ],
  wan5: [
    'wan22-5b-fast-t2v',
    { prompt: P, negativePrompt: NEG, width: 832, height: 480, length: 121, seed: 1 },
  ],
  wan5hd: [
    'wan22-5b-fast-t2v',
    { prompt: P, negativePrompt: NEG, width: 1280, height: 704, length: 121, seed: 1 },
  ],
  ace: [
    'ace-step-1.5',
    {
      tags: 'cinematic orchestral, hopeful, strings, piano',
      lyrics: '[instrumental]',
      seconds: 60,
      bpm: 100,
      seed: 1,
    },
  ],
};

const out: Record<string, unknown> = {};
for (const [name, [id, params]] of Object.entries(JOBS)) {
  out[name] = buildModelGraph(id, params as never);
}
const file = join(dirname(fileURLToPath(import.meta.url)), 'graphs.json');
writeFileSync(file, JSON.stringify(out));
console.log(`wrote ${Object.keys(out).length} graphs to ${file}`);
