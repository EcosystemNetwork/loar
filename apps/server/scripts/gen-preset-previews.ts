/**
 * Generate looping preview clips for viral presets (the cards in the editor's
 * Viral Presets panel).
 *
 * For each preset it builds the exact prompt the live pipeline would send
 * (shot framing + demo subject + style + camera fragment), renders it on
 * Seedance 2 with native camera control, shrinks the result to a small muted
 * loop, saves it to apps/web/public/presets/<id>.mp4, and records it in
 * src/services/scene-controls/preset-previews.ts.
 *
 * Usage (from apps/server):
 *   pnpm tsx scripts/gen-preset-previews.ts --dry-run            # print prompts, spend nothing
 *   BYTEDANCE_API_KEY=… pnpm tsx scripts/gen-preset-previews.ts  # all presets missing a preview
 *   BYTEDANCE_API_KEY=… pnpm tsx scripts/gen-preset-previews.ts --only bullet_time,vertigo
 *   … --category trick       # just one category
 *   … --force                # regenerate even if a preview exists
 *
 * Cost: one 5s 720p Seedance 2 call per preset, billed to the key you pass.
 * Requires ffmpeg on PATH.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bytedanceService } from '../src/services/bytedance';
import { applyStyleToPrompt } from '../src/services/scene-controls/styles';
import { translateCameraPreset } from '../src/services/scene-controls/camera';
import {
  listAllViralPresets,
  buildViralPresetPrompt,
  type ViralPreset,
} from '../src/services/scene-controls/viral-presets';
import { PRESET_PREVIEWS } from '../src/services/scene-controls/preset-previews';

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_PRESETS_DIR = path.resolve(SERVER_ROOT, '../web/public/presets');
const MANIFEST = path.resolve(SERVER_ROOT, 'src/services/scene-controls/preset-previews.ts');
const SEEDANCE_MODEL = 'dreamina-seedance-2-0-260128';
const POLL_MS = 8_000;
const TIMEOUT_MS = 10 * 60_000;

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => {
  const i = args.indexOf(`--${n}`);
  return i === -1 ? undefined : args[i + 1];
};

const DRY = flag('dry-run');
const FORCE = flag('force');
const ONLY = opt('only')
  ?.split(',')
  .map((s) => s.trim());
const CATEGORY = opt('category');

function buildPrompt(p: ViralPreset): { prompt: string; camera: Record<string, unknown> } {
  const base = buildViralPresetPrompt(p, { hasImage: false });
  const styled = applyStyleToPrompt(base, p.style);
  const cam = translateCameraPreset('bytedance', p.camera, p.cameraIntensity);
  return {
    prompt: cam.promptSuffix ? `${styled}, ${cam.promptSuffix}` : styled,
    camera: cam.providerParams,
  };
}

async function render(prompt: string, camera: Record<string, unknown>, apiKey: string) {
  const job = await bytedanceService.generateVideo({
    apiKey,
    prompt,
    model: SEEDANCE_MODEL,
    mode: 'text_to_video',
    duration: 5,
    aspectRatio: '16:9',
    resolution: '720p',
    audio: false,
    ...camera,
  } as Parameters<typeof bytedanceService.generateVideo>[0]);
  if (job.status === 'failed') throw new Error(job.error || 'submit failed');
  if (job.videoUrl) return job.videoUrl;

  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const s = await bytedanceService.getTaskStatus(job.id, apiKey);
    if (s.status === 'completed' && s.videoUrl) return s.videoUrl;
    if (s.status === 'failed') throw new Error(s.error || 'generation failed');
  }
  throw new Error('timed out');
}

/** Small, muted, fast-start loop: 480p, ~1 Mbps, no audio. */
async function saveLoop(url: string, id: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download ${res.status}`);
  const raw = path.join(tmpdir(), `preset-${id}-${Date.now()}.mp4`);
  writeFileSync(raw, Buffer.from(await res.arrayBuffer()));
  mkdirSync(WEB_PRESETS_DIR, { recursive: true });
  const out = path.join(WEB_PRESETS_DIR, `${id}.mp4`);
  try {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-i',
        raw,
        '-vf',
        'scale=-2:480',
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        'slow',
        '-crf',
        '28',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        out,
      ],
      { stdio: 'inherit' }
    );
  } finally {
    rmSync(raw, { force: true });
  }
  return `/presets/${id}.mp4`;
}

function writeManifest(entries: Record<string, string>) {
  const src = readFileSync(MANIFEST, 'utf8');
  const sorted = Object.keys(entries)
    .sort()
    .map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(entries[k])},`)
    .join('\n');
  const body = sorted ? `{\n${sorted}\n}` : '{}';
  const next = src.replace(
    /export const PRESET_PREVIEWS: Record<string, string> = \{[\s\S]*?\};/,
    `export const PRESET_PREVIEWS: Record<string, string> = ${body};`
  );
  writeFileSync(MANIFEST, next);
}

async function main() {
  const presets = listAllViralPresets().filter(
    (p) =>
      (!ONLY || ONLY.includes(p.id)) &&
      (!CATEGORY || p.category === CATEGORY) &&
      (FORCE || !PRESET_PREVIEWS[p.id] || !existsSync(path.join(WEB_PRESETS_DIR, `${p.id}.mp4`)))
  );
  if (ONLY) {
    const unknown = ONLY.filter((id) => !listAllViralPresets().some((p) => p.id === id));
    if (unknown.length) throw new Error(`Unknown preset id(s): ${unknown.join(', ')}`);
  }
  console.log(`${presets.length} preset(s) to render${DRY ? ' (dry run)' : ''}\n`);

  if (DRY) {
    for (const p of presets) {
      const { prompt, camera } = buildPrompt(p);
      console.log(`■ ${p.id}  ${JSON.stringify(camera)}\n  ${prompt}\n`);
    }
    return;
  }

  const apiKey = process.env.BYTEDANCE_API_KEY?.trim();
  if (!apiKey) throw new Error('Set BYTEDANCE_API_KEY (your own ModelArk key) or pass --dry-run');

  const manifest = { ...PRESET_PREVIEWS };
  const failed: string[] = [];
  for (const p of presets) {
    const { prompt, camera } = buildPrompt(p);
    process.stdout.write(`■ ${p.id} … `);
    try {
      const url = await render(prompt, camera, apiKey);
      manifest[p.id] = await saveLoop(url, p.id);
      writeManifest(manifest); // save progress after each clip
      console.log('ok');
    } catch (err) {
      failed.push(p.id);
      console.log(`FAILED: ${(err as Error).message}`);
    }
  }
  console.log(`\nDone. ${presets.length - failed.length} ok, ${failed.length} failed.`);
  if (failed.length) {
    console.log(`Retry: pnpm tsx scripts/gen-preset-previews.ts --only ${failed.join(',')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
