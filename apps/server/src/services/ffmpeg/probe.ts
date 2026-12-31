/**
 * ffprobe / ffmpeg helpers for reading real facts about a video.
 *
 * Used where callers previously assumed values (e.g. "source is 1920x1080")
 * or skipped work entirely (video fingerprinting). Shells out via `execFile`
 * like the rest of the ffmpeg code — no fluent-ffmpeg dependency.
 *
 * Remote inputs must be https: ffmpeg's default protocol set includes
 * `file:`, `concat:`, `subfile:` etc., which would let a user-controlled URL
 * read local files, so remote reads are pinned with `-protocol_whitelist`.
 */
import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * Flags that keep ffprobe/ffmpeg from following a playlist, concat script, or
 * subfile inside a downloaded (or caller-supplied) local path. `file` is the
 * only protocol, and the demuxer list excludes concat, hls, and dash, so a
 * playlist is refused before it can open anything.
 *
 * Don't add `-allowed_extensions`: it belongs to the hls demuxer, and ffmpeg
 * exits with "Option not found" when the input is an ordinary video.
 */
export const LOCAL_PROBE_FORMATS =
  'mov,matroska,avi,flv,mpegts,gif,image2,png_pipe,apng,ogg,wav,mp3,aac';

export function localProbeGuard(): string[] {
  return ['-protocol_whitelist', 'file', '-format_whitelist', LOCAL_PROBE_FORMATS];
}

export interface VideoProbe {
  width: number;
  height: number;
  /** Container duration in seconds; 0 when the container doesn't report one. */
  durationSec: number;
}

/**
 * True for a local absolute path; false for a URL. Throws on anything but
 * https URLs, and on https URLs that resolve to private/internal addresses
 * (audit R4-10) — the protocol pin alone still let ffprobe reach an https
 * service on an internal or link-local IP.
 */
async function assertProbeInput(input: string): Promise<{ remote: boolean }> {
  if (input.startsWith('/')) return { remote: false };
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('probe input must be an absolute path or https URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('probe input must be an https URL');
  }
  const { validateUploadUrl } = await import('../../lib/url-validator');
  await validateUploadUrl(input);
  return { remote: true };
}

const REMOTE_PROBE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Remote media is downloaded through the pinned SSRF-safe fetch and probed
 * from a local file. ffprobe is never given the caller URL, so it cannot
 * re-resolve DNS after the private-IP check (DNS-rebinding TOCTOU).
 */
export async function materializeProbeInput(input: string): Promise<{
  localPath: string;
  cleanup: () => Promise<void>;
}> {
  const { remote } = await assertProbeInput(input);
  if (!remote) return { localPath: input, cleanup: async () => {} };

  const { safeFetch, readResponseCapped } = await import('../../lib/url-validator');
  const response = await safeFetch(input);
  if (!response.ok) {
    throw new Error(`probe download failed: HTTP ${response.status}`);
  }
  const bytes = await readResponseCapped(response, REMOTE_PROBE_MAX_BYTES);
  const dir = await mkdtemp(join(tmpdir(), 'loar-probe-'));
  const localPath = join(dir, `media-${randomBytes(6).toString('hex')}`);
  await writeFile(localPath, bytes);
  return {
    localPath,
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** Parse `ffprobe -of json` output for the first video stream + container duration. */
export function parseProbeOutput(stdout: string): VideoProbe {
  const json = JSON.parse(stdout) as {
    streams?: Array<{ width?: number; height?: number; duration?: string }>;
    format?: { duration?: string };
  };
  const stream = json.streams?.[0];
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('no video stream found');
  }
  const rawDuration = Number(json.format?.duration ?? stream?.duration);
  return {
    width,
    height,
    durationSec: Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0,
  };
}

export async function probeVideo(input: string, timeoutMs = 30_000): Promise<VideoProbe> {
  const materialized = await materializeProbeInput(input);
  try {
    const args = [
      '-v',
      'error',
      ...localProbeGuard(),
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,duration:format=duration',
      '-of',
      'json',
      materialized.localPath,
    ];
    const { stdout } = await execFileAsync('ffprobe', args, { timeout: timeoutMs });
    return parseProbeOutput(stdout);
  } finally {
    await materialized.cleanup();
  }
}

/** Length in seconds of a file's first audio stream; throws if it has none. */
/** Duration of a local media file, from the container. 0 when unknown. */
export async function probeLocalDurationSec(
  localPath: string,
  timeoutMs = 30_000
): Promise<number> {
  if (!localPath.startsWith('/')) throw new Error('probe input must be an absolute path');
  const args = [
    '-v',
    'error',
    ...localProbeGuard(),
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    localPath,
  ];
  const { stdout } = await execFileAsync('ffprobe', args, { timeout: timeoutMs });
  const seconds = Number(stdout.trim());
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

export async function probeAudioDuration(input: string, timeoutMs = 30_000): Promise<number> {
  const materialized = await materializeProbeInput(input);
  try {
    const args = [
      '-v',
      'error',
      ...localProbeGuard(),
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=codec_type,duration:format=duration',
      '-of',
      'json',
      materialized.localPath,
    ];
    const { stdout } = await execFileAsync('ffprobe', args, { timeout: timeoutMs });
    const json = JSON.parse(stdout) as {
      streams?: Array<{ codec_type?: string; duration?: string }>;
      format?: { duration?: string };
    };
    const stream = json.streams?.[0];
    if (stream?.codec_type !== 'audio') throw new Error('no audio stream found');
    const seconds = Number(json.format?.duration ?? stream.duration);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  } finally {
    await materialized.cleanup();
  }
}

/**
 * Decode a single frame at `atSec` and return it as a PNG buffer.
 * `-ss` before `-i` seeks by keyframe, which is plenty for fingerprinting.
 */
export async function extractFramePng(
  input: string,
  atSec: number,
  timeoutMs = 30_000
): Promise<Buffer> {
  const materialized = await materializeProbeInput(input);
  const args = [
    '-v',
    'error',
    ...localProbeGuard(),
    '-ss',
    String(Math.max(0, atSec)),
    '-i',
    materialized.localPath,
    '-frames:v',
    '1',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    'pipe:1',
  ];
  try {
    const { stdout } = await execFileAsync('ffmpeg', args, {
      timeout: timeoutMs,
      encoding: 'buffer',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (!stdout.length) throw new Error(`no frame decoded at ${atSec}s`);
    return stdout;
  } finally {
    await materialized.cleanup();
  }
}

/** Does the media file carry at least one audio stream? Local paths and https URLs. */
export async function probeHasAudio(input: string, timeoutMs = 30_000): Promise<boolean> {
  const materialized = await materializeProbeInput(input);
  try {
    const args = [
      '-v',
      'error',
      ...localProbeGuard(),
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=codec_type',
      '-of',
      'csv=p=0',
      materialized.localPath,
    ];
    const { stdout } = await execFileAsync('ffprobe', args, { timeout: timeoutMs });
    return stdout.trim().length > 0;
  } finally {
    await materialized.cleanup();
  }
}

/**
 * Channel count of the first audio stream, or 0 when there is none. Mixdown
 * needs it because a mono file must be duplicated to both channels at unity to
 * match what browsers play — ffmpeg's default mono→stereo upmix is 3 dB quieter.
 */
export async function probeAudioChannels(input: string, timeoutMs = 30_000): Promise<number> {
  const materialized = await materializeProbeInput(input);
  try {
    const args = [
      '-v',
      'error',
      ...localProbeGuard(),
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=channels',
      '-of',
      'csv=p=0',
      materialized.localPath,
    ];
    const { stdout } = await execFileAsync('ffprobe', args, { timeout: timeoutMs });
    const n = Number.parseInt(stdout.trim(), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } finally {
    await materialized.cleanup();
  }
}
