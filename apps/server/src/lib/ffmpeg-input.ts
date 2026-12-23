/**
 * Safe media input for ffmpeg.
 *
 * Handing a caller-supplied URL to `ffmpeg -i` is a blind SSRF: ffmpeg does
 * its own DNS lookup (no private-range check, open to rebinding), follows
 * HTTP redirects to internal hosts, and HLS playlists can make it fetch
 * further URLs. A `-protocol_whitelist https,tls,tcp` does not stop any of
 * that.
 *
 * Instead the server downloads the media itself:
 *   1. https only, and only from hosts LOAR serves media from
 *      (isAllowedMediaHost), so ffmpeg can't be turned into an open fetcher.
 *   2. safeFetch: every resolved address must be public (loopback, private,
 *      link-local, CGNAT and cloud-metadata ranges blocked), the connection is
 *      pinned to the validated IP, and redirects are refused.
 *   3. The body is streamed to a temp file under a byte cap.
 * ffmpeg then reads only that local file, with `-protocol_whitelist file`
 * so a crafted container/playlist can't open network or other protocols.
 */
import { createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { safeFetch } from './url-validator';
import { isAllowedMediaHost } from './media-hosts';

/** ffmpeg input options for a file produced by {@link downloadMediaForFfmpeg}. */
export const FFMPEG_LOCAL_INPUT_ARGS = ['-protocol_whitelist', 'file'] as const;

export const FFMPEG_INPUT_MAX_BYTES = 512 * 1024 * 1024;

export class UnsafeMediaUrlError extends Error {}

/** Throws UnsafeMediaUrlError unless `rawUrl` is an https URL on a LOAR media host. */
export function assertFfmpegMediaUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeMediaUrlError('Invalid media URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new UnsafeMediaUrlError('Only https:// media URLs are supported');
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeMediaUrlError('Media URL must not contain credentials');
  }
  if (!isAllowedMediaHost(parsed.toString())) {
    throw new UnsafeMediaUrlError(
      'Media URL host is not allowed. Upload the video to LOAR storage first.'
    );
  }
  return parsed;
}

/**
 * Download `rawUrl` to a temp file for ffmpeg. Call `cleanup()` when done.
 */
export async function downloadMediaForFfmpeg(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number; ext?: string } = {}
): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const parsed = assertFfmpegMediaUrl(rawUrl);
  const maxBytes = opts.maxBytes ?? FFMPEG_INPUT_MAX_BYTES;
  const res = await safeFetch(parsed.toString(), {
    redirect: 'error',
    signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
  });
  if (!res.ok || !res.body) {
    throw new Error(`Media download failed (${res.status})`);
  }
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Media exceeds ${maxBytes} bytes`);
  }

  const path = join(tmpdir(), `ffin-${randomUUID()}${opts.ext ?? '.bin'}`);
  const cleanup = () => unlink(path).catch(() => undefined);
  const out = createWriteStream(path, { flags: 'wx', mode: 0o600 });
  const reader = res.body.getReader();
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > maxBytes) throw new Error(`Media exceeds ${maxBytes} bytes`);
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
    }
    await new Promise<void>((resolve, reject) => {
      out.once('error', reject);
      out.end(resolve);
    });
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    out.destroy();
    await cleanup();
    throw err;
  }
  return { path, cleanup };
}
