/** The LOAR GPU window and tray icon. All work happens here; the page only shows it. */
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  safeStorage,
  shell,
  Tray,
} from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectGpu, startGpu, type GpuConfig } from '../../cli/src/gpu';
import { blenderReady } from '../../cli/src/gpu-blender';
import { clearOutput, speedTest, startComfy, type SpeedTest } from './comfy';
import { estimate } from './earnings';
import { GpuGate } from './gpu-gate';
import { detectMachine, gpuLoad, judge, type Machine, type Verdict } from './machine';
import { KINDS, planFor, RUNTIME_BYTES, type Kind } from './manifest';
import { Plan, type Progress } from './progress';
import { isInstalled, paths, setup } from './setup';
import { addStoryboards, BLENDER_BYTES, canStoryboard } from './storyboards';
import { canInstallNow, checkNow, installUpdate, startUpdates, type UpdateStatus } from './updates';
import { Worker, type PauseReason, type WorkerState } from './worker';

const SERVER = process.env.LOAR_SERVER_URL ?? 'https://api.loar.fun';
const SITE = 'https://loar.fun/settings/gpu';
const AWAY_SECONDS = 5 * 60;

interface Settings {
  onlyWhenAway: boolean;
  startWithComputer: boolean;
  usdPerKwh: number;
  modelDirs: string[];
  speed: SpeedTest | null;
  /** Kinds of model the user chose not to download. */
  skip: Kind[];
  /** The app version the engine was last set up or checked with. */
  setupVersion: string | null;
  /** The last update we tried to install, and whether to come back without a window. */
  triedUpdate: string | null;
  reopenHidden: boolean;
}

if (!app.requestSingleInstanceLock()) app.exit(0);

const data = app.getPath('userData');
const p = paths(join(data, 'engine'));
const settingsFile = join(data, 'settings.json');
const accountFile = join(data, 'account.bin');
const page = pathToFileURL(join(__dirname, 'ui', 'index.html')).href;

let settings: Settings = {
  onlyWhenAway: true,
  startWithComputer: false,
  usdPerKwh: 0.17,
  modelDirs: [],
  speed: null,
  skip: [],
  setupVersion: null,
  triedUpdate: null,
  reopenHidden: false,
};
try {
  settings = { ...settings, ...JSON.parse(readFileSync(settingsFile, 'utf8')) };
} catch {
  // first run
}
function save(change: Partial<Settings>) {
  settings = { ...settings, ...change };
  mkdirSync(data, { recursive: true });
  const text = JSON.stringify(settings, null, 2);
  try {
    writeFileSync(`${settingsFile}.tmp`, text);
    renameSync(`${settingsFile}.tmp`, settingsFile);
  } catch {
    // Windows antivirus can block the rename for a moment. Settings are not worth
    // failing a setup over.
    try {
      writeFileSync(settingsFile, text);
    } catch (err) {
      log.push(`settings not saved: ${(err as Error).message}`);
    }
  }
}

// The token only works on /api/gpu, but it is still kept in the system keychain
// where there is one. The first byte says which form the file is in.
function loadAccount(): GpuConfig | null {
  try {
    const raw = readFileSync(accountFile);
    const body = raw.subarray(1);
    return JSON.parse(raw[0] === 1 ? safeStorage.decryptString(body) : body.toString('utf8'));
  } catch {
    return null;
  }
}
function saveAccount(a: GpuConfig | null) {
  if (!a) return rmSync(accountFile, { force: true });
  const text = JSON.stringify(a);
  const secure = safeStorage.isEncryptionAvailable();
  const body = secure ? safeStorage.encryptString(text) : Buffer.from(text);
  writeFileSync(accountFile, Buffer.concat([Buffer.from([secure ? 1 : 0]), body]), { mode: 0o600 });
}

let machine: Machine | null = null;
let verdict: Verdict | null = null;
let installed = false;
let account: GpuConfig | null = null;
let busy: { kind: 'setup' | 'test' | 'connect' | 'storyboards'; stop: AbortController } | null =
  null;
let progress: Progress | null = null;
let connectLines: string[] = [];
let problem: string | null = null;
let work: { state: WorkerState; pausedFor: PauseReason[]; error: string | null } = {
  state: 'stopped',
  pausedFor: [],
  error: null,
};
let updateReady: string | null = null;
let updateStatus: UpdateStatus = { state: 'idle' };
let clips = 0;
let clip: { percent: number; startedAt: number } | null = null;
const log: string[] = [];
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

const view = () => ({
  machine,
  verdict,
  installed,
  connected: account !== null,
  busy: busy?.kind ?? null,
  progress,
  connectLines,
  problem,
  version: app.getVersion(),
  updateReady,
  updateStatus,
  work,
  clips,
  clip:
    clip && work.state === 'rendering'
      ? { percent: clip.percent, seconds: Math.round((Date.now() - clip.startedAt) / 1000) }
      : null,
  log: log.slice(-40),
  settings,
  plan: verdict?.ok ? planFor(verdict, settings.skip) : [],
  runtimeBytes: RUNTIME_BYTES,
  storyboards: canStoryboard(machine) ? { ready: blenderReady(), bytes: BLENDER_BYTES } : null,
  estimate: settings.speed
    ? estimate(settings.speed.seconds, settings.speed.watts, settings.usdPerKwh)
    : null,
});
function push() {
  if (win && !win.isDestroyed()) win.webContents.send('state', view());
  drawTray();
}

const worker = new Worker({
  startEngine: (signal) =>
    startComfy(p, machine?.index ?? null, signal, (f) => {
      if (clip) clip.percent = Math.round(f * 100);
      push();
    }),
  // The site compares this with the newest release to say when to update.
  runAgent: (cfg, o) => startGpu(cfg, { ...o, version: `desktop-${app.getVersion()}` }),
  onChange: (w) => {
    if (w.state !== 'rendering') clip = null;
    else if (work.state !== 'rendering') clip = { percent: 0, startedAt: Date.now() };
    work = w;
    push();
  },
  log: (line) => {
    log.push(`${new Date().toLocaleTimeString()}  ${line}`);
    if (log.length > 200) log.shift();
    if (/^clip \w+: done/.test(line)) clips++;
    // Blender runs outside ComfyUI, so its progress comes from the agent's words.
    const panel = /^panel (\d+) of (\d+)$/.exec(line);
    if (panel && clip) clip.percent = Math.round((95 * Number(panel[1])) / Number(panel[2]));
    push();
  },
  onDisconnected: () => {
    account = null;
    saveAccount(null);
    problem = 'This GPU was removed from your LOAR account. Connect it again to keep going.';
    push();
  },
});

/** Run one long task at a time, with its errors shown rather than thrown. */
async function task(kind: NonNullable<typeof busy>['kind'], fn: (s: AbortSignal) => Promise<void>) {
  if (busy) return;
  const mine = { kind, stop: new AbortController() };
  busy = mine;
  problem = null;
  push();
  try {
    await fn(mine.stop.signal);
  } catch (err) {
    if (!mine.stop.signal.aborted) problem = (err as Error).message;
  } finally {
    busy = null;
    progress = null;
    connectLines = [];
    push();
  }
}

/** At most a few redraws a second, however fast the bytes come in. */
let drawnAt = 0;
const show = (x: Progress) => {
  const news = x.percent !== progress?.percent || x.step !== progress?.step;
  progress = x;
  if (news || Date.now() - drawnAt > 1_000) {
    drawnAt = Date.now();
    push();
  }
};

async function runTest(signal: AbortSignal, plan: Plan) {
  let fraction = 0;
  const report = () => plan.report('test', fraction);
  report();
  const timer = setInterval(report, 1_000); // keeps the time left moving
  try {
    const engine = await startComfy(p, machine?.index ?? null, signal, (f) => {
      fraction = f;
      report();
    });
    try {
      save({ speed: await speedTest(engine.url, machine?.index ?? null, signal) });
    } finally {
      await engine.stop();
      await clearOutput(p, 0);
    }
  } finally {
    clearInterval(timer);
  }
}

const actions: Record<string, (value: unknown) => unknown> = {
  setup: () =>
    task('setup', async (signal) => {
      const withTest = !settings.speed; // an engine update keeps the earlier result
      const plan = await setup({
        withTest,
        root: p.root,
        verdict: verdict!,
        modelDirs: settings.modelDirs,
        skip: settings.skip,
        signal,
        onProgress: show,
      });
      installed = true;
      save({ setupVersion: app.getVersion() });
      try {
        // The test renders a 720p-class Wan clip; smaller cards skip it.
        if (withTest && verdict!.fullVideo && !settings.skip.includes('video')) {
          await runTest(signal, plan);
        }
      } finally {
        // An app update can reinstall the engine under a connected GPU.
        if (account && !quitting) await worker.setAccount(account);
      }
    }),
  // The worker must let go of the GPU first, or both would run out of memory.
  test: () =>
    task('test', async (signal) => {
      if (!verdict?.fullVideo) {
        throw new Error('The speed test is for sharing clips, which needs 16 GB.');
      }
      const was = account;
      await worker.setAccount(null);
      try {
        const seconds = settings.speed?.seconds ?? 150;
        const stages = [{ id: 'test', label: 'Rendering a test clip', seconds }];
        await runTest(signal, new Plan(stages, show));
      } finally {
        if (!quitting) await worker.setAccount(was);
      }
    }),
  /** Also repairs an install. The worker restarts after, and then offers storyboards. */
  storyboards: () =>
    task('storyboards', async (signal) => {
      if (!canStoryboard(machine)) throw new Error('3D storyboards need an NVIDIA graphics card.');
      const was = account;
      await worker.setAccount(null);
      try {
        await addStoryboards(p, { signal, onProgress: show, log: (line) => log.push(line) });
      } finally {
        if (!quitting) await worker.setAccount(was);
      }
    }),
  connect: () =>
    task('connect', async (signal) => {
      account = await connectGpu(SERVER, {
        signal,
        log: (s) => {
          connectLines.push(s.trim());
          push();
        },
        open: (url) => void openSafe(url),
      });
      saveAccount(account);
      await worker.setAccount(account);
    }),
  disconnect: async () => {
    account = null;
    saveAccount(null);
    await worker.setAccount(null);
    push();
  },
  cancel: () => busy?.stop.abort(),
  pause: (on) => worker.pause('user', on === true),
  onlyWhenAway: (on) => {
    save({ onlyWhenAway: on === true });
    checkUse();
    push();
  },
  startWithComputer: (on) => {
    save({ startWithComputer: on === true });
    setAutostart(on === true);
    push();
  },
  usdPerKwh: (v) => {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && n <= 5) save({ usdPerKwh: n });
    push();
  },
  pickModels: async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: "Choose your ComfyUI's models folder",
      properties: ['openDirectory'],
    });
    if (r.filePaths[0]) save({ modelDirs: [r.filePaths[0]] });
    push();
  },
  website: () => openSafe(SITE),
  /** Turn one kind of model on or off; adding one means setting up again. */
  want: async (value) => {
    const { kind, on } = (value ?? {}) as { kind?: Kind; on?: boolean };
    if (!kind || !KINDS.includes(kind) || busy) return;
    const skip = settings.skip.filter((k) => k !== kind);
    if (!on) skip.push(kind);
    // At least one kind, or there is nothing to set up.
    if (verdict?.ok && planFor(verdict, skip).every((i) => !i.chosen)) return push();
    save({ skip });
    if (verdict?.ok) installed = await isInstalled(p, verdict, skip);
    push();
  },
  update: () => restartToUpdate(false),
  checkUpdate: () => {
    if (checkNow()) {
      updateStatus = { state: 'checking' };
      push();
    }
  },
};

async function openSafe(url: string) {
  const u = new URL(url);
  if (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost')) {
    await shell.openExternal(url);
  }
}

function setAutostart(on: boolean) {
  if (process.platform !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
    return;
  }
  const file = join(homedir(), '.config', 'autostart', 'loar-gpu.desktop');
  if (!on) return rmSync(file, { force: true });
  const exe = process.env.APPIMAGE ?? process.execPath;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `[Desktop Entry]\nType=Application\nName=LOAR GPU\nExec="${exe.replace(/(["\\`$])/g, '\\$1')}" --hidden\n`
  );
}

/** Hand back any clip and stop ComfyUI before leaving. */
async function windDown() {
  quitting = true;
  busy?.stop.abort();
  await Promise.race([worker.shutdown(), new Promise((r) => setTimeout(r, 15_000))]);
  await clearOutput(p, 0);
}

async function restartToUpdate(hidden: boolean) {
  if (!updateReady || quitting) return;
  save({ triedUpdate: updateReady, reopenHidden: hidden });
  await windDown().catch(() => {});
  // If the installer couldn't start we are still here: come back as we were. A
  // non-zero exit keeps the updater from trying again on the way out.
  setTimeout(() => {
    app.relaunch();
    app.exit(1);
  }, 20_000);
  installUpdate();
}

function updateWhenAway() {
  const now = canInstallNow({
    ready: updateReady,
    tried: settings.triedUpdate,
    busy: busy !== null,
    work: work.state,
    idleSeconds: powerMonitor.getSystemIdleTime(),
    awaySeconds: AWAY_SECONDS,
  });
  if (now) void restartToUpdate(!win?.isVisible());
}

/** Give the computer back the moment its owner is using it. */
function checkUse() {
  void worker.pause(
    'in-use',
    settings.onlyWhenAway && powerMonitor.getSystemIdleTime() < AWAY_SECONDS
  );
  void worker.pause('battery', powerMonitor.isOnBatteryPower());
}

const gate = new GpuGate();
async function checkGpu() {
  if (busy) return; // setup or a test clip is using it
  const load = await gpuLoad(machine?.index ?? null);
  if (busy || work.state === 'starting') return;
  const engine =
    work.state === 'rendering' ? 'rendering' : work.state === 'waiting' ? 'waiting' : 'off';
  void worker.pause('gpu-busy', gate.update(load, engine, Date.now()));
}

const LABEL: Record<WorkerState, string> = {
  stopped: 'Not connected',
  starting: 'Starting',
  waiting: 'Waiting for clips',
  rendering: 'Rendering a clip',
  paused: 'Paused',
  error: 'Needs attention',
};

let trayText = '';
function drawTray() {
  if (!tray) return;
  const paused = work.pausedFor.includes('user');
  const text = `LOAR GPU: ${LABEL[work.state]}`;
  if (trayText === text + paused) return;
  trayText = text + paused;
  tray.setToolTip(text);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: LABEL[work.state], enabled: false },
      { label: 'Open', click: showWindow },
      {
        label: paused ? 'Resume' : 'Pause',
        enabled: account !== null,
        click: () => void worker.pause('user', !paused),
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ])
  );
}

function showWindow() {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 560,
    height: 780,
    minWidth: 420,
    minHeight: 560,
    title: 'LOAR GPU',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Closing the window keeps the GPU working; Quit in the tray stops it.
  win.on('close', (e) => {
    if (!quitting && tray) {
      e.preventDefault();
      win?.hide();
    }
  });
  void win.loadURL(page);
}

ipcMain.handle('state', (e) => (e.senderFrame?.url === page ? view() : null));
ipcMain.handle('act', async (e, name: string, value: unknown) => {
  if (e.senderFrame?.url !== page || !Object.hasOwn(actions, name)) return;
  await actions[name](value);
});

app.on('second-instance', showWindow);
app.on('activate', showWindow);
app.on('window-all-closed', () => {
  if (!tray) app.quit();
});
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  void windDown().finally(() => app.exit(0));
});

void app.whenReady().then(async () => {
  try {
    tray = new Tray(nativeImage.createFromPath(join(__dirname, 'ui', 'tray.png')));
    tray.on('click', showWindow);
  } catch {
    tray = null; // some Linux desktops have no tray
  }
  const hidden =
    process.argv.includes('--hidden') ||
    (process.argv.includes('--updated') && settings.reopenHidden);
  if (!hidden || !tray) showWindow();
  machine = await detectMachine();
  verdict = judge(machine);
  installed = await isInstalled(p, verdict, settings.skip);
  account = loadAccount();
  checkUse();
  await checkGpu();
  setInterval(() => {
    checkUse();
    void checkGpu();
    updateWhenAway();
  }, 5_000);
  setInterval(() => void clearOutput(p, 10 * 60_000), 5 * 60_000);
  startUpdates({
    ready: (version) => {
      updateReady = version;
      push();
    },
    log: (line) => log.push(line),
    status: (s) => {
      updateStatus = s;
      push();
    },
  });
  if (installed) {
    if (settings.setupVersion !== app.getVersion()) save({ setupVersion: app.getVersion() });
    if (account) await worker.setAccount(account);
  } else if (verdict.ok && existsSync(p.stamp) && settings.setupVersion !== app.getVersion()) {
    // This version needs a newer engine or another model. The computer was set
    // up before, so carry on without waiting for someone to press the button.
    void actions.setup(null);
  }
  push();
});
