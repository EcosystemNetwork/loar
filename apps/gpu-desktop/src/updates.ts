/**
 * Keeps the Windows app current. New versions download in the background and
 * install themselves between clips, once nobody is at the computer.
 * The release workflow publishes the feed this reads (see electron-builder.yml).
 */
import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { WorkerState } from './worker';

const CHECK_EVERY = 4 * 60 * 60_000;

export function startUpdates(on: {
  ready: (version: string) => void;
  log: (line: string) => void;
}): void {
  // Only Windows has a published feed; an unsigned Mac app can't update itself.
  if (process.platform !== 'win32' || !app.isPackaged) return;
  autoUpdater.logger = null;
  autoUpdater.on('update-downloaded', (u) => on.ready(u.version));
  autoUpdater.on('error', (err) => on.log(`update: ${err.message.split('\n')[0]}`));
  // Failures reach the 'error' event too; being offline is not worth more than a log line.
  const check = () => void autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, CHECK_EVERY);
}

/** Runs the installer silently, which reopens the app. The app must be ready to quit. */
export const installUpdate = () => autoUpdater.quitAndInstall(true, true);

export function canInstallNow(s: {
  ready: string | null;
  /** The last version we tried, so a failing installer can't restart the app forever. */
  tried: string | null;
  busy: boolean;
  work: WorkerState;
  idleSeconds: number;
  awaySeconds: number;
}): boolean {
  return (
    s.ready !== null &&
    s.ready !== s.tried &&
    !s.busy &&
    s.work !== 'rendering' &&
    s.work !== 'starting' &&
    s.idleSeconds >= s.awaySeconds
  );
}
