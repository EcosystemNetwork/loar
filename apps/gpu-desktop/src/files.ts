/** File moves and deletes that survive Windows antivirus holding a new file open. */
import { rename, rm } from 'node:fs/promises';

const LOCKED = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** Waits about 25 seconds in all before giving up. */
export async function moveFile(
  from: string,
  to: string,
  signal: AbortSignal,
  move: typeof rename = rename,
  waitMs = 250
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await move(from, to);
    } catch (err) {
      if (!LOCKED.has((err as NodeJS.ErrnoException).code ?? '') || attempt >= 15) throw err;
      await new Promise((r) => setTimeout(r, Math.min(attempt, 10) * waitMs));
    }
  }
}

export const removeFolder = (dir: string) =>
  rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
