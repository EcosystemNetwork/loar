/**
 * After a shared clip is uploaded, remove that one file and its prompt from the
 * host's ComfyUI, as hosts promise when they join. Never touches anything else:
 * one clip, image or song, by exact name, inside ComfyUI's own output/loar folder.
 */
import { unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

export interface SavedClip {
  promptId: string;
  file: { filename: string; subfolder?: string };
}

const TIMEOUT_MS = 5_000;
/** An interrupted prompt lands in ComfyUI's history a moment after it stops. */
const SETTLE_MS = 2_000;

async function forgetPrompt(comfyUrl: string, promptId: string): Promise<void> {
  await fetch(`${comfyUrl}/history`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ delete: [promptId] }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** ComfyUI's output folder from its own command line, or null if it is unclear. */
export function outputDirFrom(argv: string[]): string | null {
  const flag = (name: string): string | null => {
    const i = argv.findIndex((a) => a === name || a.startsWith(`${name}=`));
    if (i < 0) return null;
    return argv[i].includes('=') ? argv[i].slice(name.length + 1) : (argv[i + 1] ?? null);
  };
  const base = flag('--base-directory') ?? (argv[0] ? dirname(argv[0]) : null);
  const dir = flag('--output-directory') ?? (base ? join(base, 'output') : null);
  // A relative path depends on where ComfyUI was started, which we can't know.
  return dir && isAbsolute(dir) ? dir : null;
}

/** The full path of a clip we saved, or null if it is not one of ours. */
export function clipPath(outputDir: string, file: SavedClip['file']): string | null {
  const path = resolve(outputDir, file.subfolder ?? '', file.filename);
  const ours = path.startsWith(join(outputDir, 'loar') + sep) && /\.(mp4|png|mp3)$/.test(path);
  return ours ? path : null;
}

/**
 * Works for a render that failed or was cancelled too, when only the prompt (or
 * nothing) got as far as ComfyUI. Returns false if something may be left behind.
 */
export async function forgetClip(comfyUrl: string, clip: Partial<SavedClip>): Promise<boolean> {
  if (!clip.promptId) return true;
  try {
    await forgetPrompt(comfyUrl, clip.promptId);
    if (!clip.file) {
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      await forgetPrompt(comfyUrl, clip.promptId);
      return true;
    }
    // A ComfyUI on another machine has a disk we can't reach.
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(comfyUrl).hostname)) return false;
    const res = await fetch(`${comfyUrl}/system_stats`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const stats = (await res.json()) as { system?: { argv?: string[] } };
    const dir = outputDirFrom(stats.system?.argv ?? []);
    const path = dir && clipPath(dir, clip.file);
    if (!path) return false;
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}
