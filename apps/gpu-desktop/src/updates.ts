/**
 * Keeps the Windows app current. New versions download in the background and
 * install themselves between clips, once nobody is at the computer.
 * The release workflow publishes the feed this reads (see electron-builder.yml).
 */
import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { WorkerState } from './worker';

const CHECK_EVERY = 4 * 60 * 60_000;

/** What the updater is doing, for the window. */
export type UpdateStatus =
  | { state: 'unsupported' }
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'current'; checkedAt: number }
  | { state: 'downloading'; version: string | null; percent: number }
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string };

let manualCheck: (() => void) | null = null;

/** Ask the feed now, when someone presses "Check for updates". */
export function checkNow(): boolean {
  if (!manualCheck) return false;
  manualCheck();
  return true;
}

export function startUpdates(on: {
  ready: (version: string) => void;
  log: (line: string) => void;
  status?: (s: UpdateStatus) => void;
}): void {
  const status = on.status ?? (() => {});
  // Only Windows has a published feed; an unsigned Mac app can't update itself.
  if (process.platform !== 'win32' || !app.isPackaged) {
    status({ state: 'unsupported' });
    return;
  }
  autoUpdater.logger = null;
  let next: string | null = null;
  let ready = false;
  autoUpdater.on('checking-for-update', () => !ready && status({ state: 'checking' }));
  autoUpdater.on('update-not-available', () => status({ state: 'current', checkedAt: Date.now() }));
  autoUpdater.on('update-available', (u) => {
    next = u.version;
    status({ state: 'downloading', version: next, percent: 0 });
  });
  autoUpdater.on('download-progress', (p) =>
    status({ state: 'downloading', version: next, percent: Math.floor(p.percent) })
  );
  autoUpdater.on('update-downloaded', (u) => {
    ready = true;
    status({ state: 'ready', version: u.version });
    on.ready(u.version);
  });
  autoUpdater.on('error', (err) => {
    const message = err.message.split('\n')[0];
    on.log(`update: ${message}`);
    if (!ready)
      status({ state: 'error', message: "Couldn't check for updates. Trying again later." });
  });
  // Failures reach the 'error' event too; being offline is not worth more than a log line.
  const check = () => void autoUpdater.checkForUpdates().catch(() => {});
  manualCheck = check;
  status({ state: 'idle' });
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
