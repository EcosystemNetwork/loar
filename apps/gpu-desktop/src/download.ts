/** Resumable downloads, checked against a pinned SHA-256. */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { moveFile } from './files';
import type { Download } from './manifest';

const TRIES = 6;
const STALL_MS = 60_000;

const sizeOf = (p: string) =>
  stat(p).then(
    (s) => s.size,
    () => -1
  );

export async function sha256File(
  path: string,
  signal?: AbortSignal,
  onBytes?: (done: number) => void
): Promise<string> {
  const hash = createHash('sha256');
  const file = createReadStream(path, { highWaterMark: 1 << 20 });
  let done = 0;
  if (onBytes) file.on('data', (c) => onBytes((done += c.length)));
  await pipeline(file, hash, { signal });
  return hash.digest('hex');
}

/** The file is there, whole and genuine. */
export async function verified(
  path: string,
  d: Download,
  signal?: AbortSignal,
  onBytes?: (done: number) => void
): Promise<boolean> {
  return (await sizeOf(path)) === d.bytes && (await sha256File(path, signal, onBytes)) === d.sha256;
}

export async function download(
  d: Download,
  dest: string,
  onBytes: (done: number) => void,
  signal: AbortSignal,
  retryMs = 3_000
): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      let have = Math.max(0, await sizeOf(part));
      if (have > d.bytes) {
        await rm(part);
        have = 0;
      }
      if (have < d.bytes) {
        // Abort a connection that has gone quiet, so it can be resumed.
        const stalled = new AbortController();
        let timer = setTimeout(() => stalled.abort(), STALL_MS);
        try {
          const res = await fetch(d.url, {
            headers: have ? { range: `bytes=${have}-` } : {},
            signal: AbortSignal.any([signal, stalled.signal]),
          });
          if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
          if (have && res.status !== 206) have = 0; // it ignored the range: start over
          let done = have;
          const body = Readable.fromWeb(res.body as any);
          body.on('data', (chunk: Buffer) => {
            clearTimeout(timer);
            timer = setTimeout(() => stalled.abort(), STALL_MS);
            onBytes((done += chunk.length));
          });
          await pipeline(body, createWriteStream(part, { flags: have ? 'a' : 'w' }));
        } finally {
          clearTimeout(timer);
        }
      }
      if (!(await verified(part, d, signal))) {
        await rm(part, { force: true });
        throw new Error('it arrived damaged');
      }
      await moveFile(part, dest, signal);
      return;
    } catch (err) {
      signal.throwIfAborted();
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new Error('The disk is full.');
      if (attempt >= TRIES) {
        throw new Error(`Could not download ${d.name}: ${(err as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, attempt * retryMs));
    }
  }
}
