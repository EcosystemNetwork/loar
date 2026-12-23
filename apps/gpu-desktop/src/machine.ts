/** What this computer has, and which models it can render. */
import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const GB = 1024 ** 3;

export interface Machine {
  platform: string;
  arch: string;
  kind: 'nvidia' | 'apple' | 'none';
  gpuName: string | null;
  /** Video memory; on a Mac, the memory it shares with the CPU. */
  memoryGb: number;
  driver: string | null;
  computeCap: number | null;
  /** nvidia-smi's number for the card we use. */
  index: number | null;
}

export interface Verdict {
  ok: boolean;
  /** Why not, or what to expect. */
  message: string | null;
  /** PyTorch package index; null means PyPI. */
  torchIndex: string | null;
  /** Video memory the model catalog is matched against. */
  memoryGb: number;
  /**
   * Downloads Wan 2.2. 16 GB cards render any size and can share clips; 8–15 GB
   * NVIDIA cards render their owner's clips at 480p with the fast graph, which
   * offloads to system memory (7.2 GB peak on an 8 GB cap).
   */
  video: boolean;
  /** Room for full-size Wan (16 GB): runs the speed test and may share clips. */
  fullVideo: boolean;
  /** NVIDIA cards also get the catalog's image and music models; Macs only Wan. */
  catalog: boolean;
  /** NVIDIA compute capability (12 = RTX 50), which picks the image model. */
  computeCap: number | null;
}

export function parseSmi(csv: string): Omit<Machine, 'platform' | 'arch' | 'kind'> | null {
  const cards = csv
    .trim()
    .split('\n')
    .map((l) => l.split(',').map((x) => x.trim()))
    .filter((c) => c.length >= 4 && Number(c[2]) > 0)
    .map(([index, gpuName, mib, driver, cap]) => ({
      index: Number(index),
      gpuName,
      memoryGb: Number(mib) / 1024,
      driver,
      computeCap: Number(cap) || null,
    }));
  // Most memory wins, then the newest generation.
  cards.sort((a, b) => b.memoryGb - a.memoryGb || (b.computeCap ?? 0) - (a.computeCap ?? 0));
  return cards[0] ?? null;
}

export async function detectMachine(): Promise<Machine> {
  const base = { platform: process.platform, arch: process.arch };
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    const chip = await run('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'])
      .then((r) => r.stdout.trim())
      .catch(() => 'Apple Silicon');
    return {
      ...base,
      kind: 'apple',
      gpuName: chip,
      memoryGb: totalmem() / GB,
      driver: null,
      computeCap: null,
      index: null,
    };
  }
  try {
    const { stdout } = await run(
      'nvidia-smi',
      [
        '--query-gpu=index,name,memory.total,driver_version,compute_cap',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 15_000, windowsHide: true }
    );
    const card = parseSmi(stdout);
    if (card) return { ...base, kind: 'nvidia', ...card };
  } catch {
    // no NVIDIA driver
  }
  return {
    ...base,
    kind: 'none',
    gpuName: null,
    memoryGb: 0,
    driver: null,
    computeCap: null,
    index: null,
  };
}

export function judge(m: Machine): Verdict {
  const no = (message: string): Verdict => ({
    ok: false,
    message,
    torchIndex: null,
    memoryGb: m.memoryGb,
    video: false,
    fullVideo: false,
    catalog: false,
    computeCap: m.computeCap,
  });
  if (m.platform === 'darwin') {
    if (m.kind !== 'apple')
      return no('Intel Macs are too slow for video. You need an M-series Mac.');
    if (m.memoryGb < 23) {
      return no(
        `This Mac has ${Math.round(m.memoryGb)} GB of memory. Rendering video needs at least 24 GB.`
      );
    }
    return {
      ok: true,
      torchIndex: null,
      memoryGb: m.memoryGb,
      video: true,
      fullVideo: true,
      catalog: false,
      computeCap: null,
      message:
        'Mac support is experimental. Macs render much more slowly than NVIDIA cards, so run the speed test before you share.',
    };
  }
  if (m.arch !== 'x64')
    return no('This app needs a 64-bit Intel or AMD computer, or an M-series Mac.');
  if (m.kind !== 'nvidia') {
    return no(
      'No NVIDIA graphics card found. If you have one, install its driver and reopen the app.'
    );
  }
  // "8 GB" and "16 GB" cards report a little under or over.
  if (m.memoryGb < 7.5) {
    return no(
      `${m.gpuName} has ${Math.round(m.memoryGb)} GB of video memory. Rendering needs at least 8 GB.`
    );
  }
  const fullVideo = m.memoryGb >= 15;
  const driver = parseInt(m.driver ?? '0', 10);
  const newest = (m.computeCap ?? 0) >= 12; // RTX 50 series
  const needed = newest ? 580 : 525;
  if (driver < needed) {
    return no(`Update your NVIDIA driver to version ${needed} or newer (you have ${m.driver}).`);
  }
  return {
    ok: true,
    message: fullVideo
      ? null
      : `${m.gpuName} has ${Math.round(m.memoryGb)} GB of video memory: enough for images, music and your own 480p clips. 720p and sharing clips need 16 GB.`,
    torchIndex: `https://download.pytorch.org/whl/${newest ? 'cu130' : 'cu126'}`,
    memoryGb: m.memoryGb,
    video: true,
    fullVideo,
    catalog: true,
    computeCap: m.computeCap,
  };
}

export async function freeBytes(dir: string): Promise<number> {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
}

/** CUDA numbers cards fastest-first unless told to match nvidia-smi. */
export const cudaEnv = (index: number | null): Record<string, string> =>
  index === null ? {} : { CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: String(index) };

export interface Load {
  watts: number | null;
  percent: number;
  usedGb: number;
}

/** What the card is doing now, or null where the machine can't say. */
export async function gpuLoad(index: number | null): Promise<Load | null> {
  if (index === null) return null;
  try {
    const { stdout } = await run(
      'nvidia-smi',
      [
        '-i',
        String(index),
        '--query-gpu=power.draw,utilization.gpu,memory.used',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 5_000, windowsHide: true }
    );
    const [watts, percent, mib] = stdout.split(',').map(parseFloat);
    if (!Number.isFinite(percent) || !Number.isFinite(mib)) return null;
    return { watts: Number.isFinite(watts) ? watts : null, percent, usedGb: mib / 1024 };
  } catch {
    return null;
  }
}
