/**
 * Where the LOAR GPU desktop installer is downloaded from. Built by
 * .github/workflows/gpu-desktop.yml and attached to a GitHub pre-release.
 * Set VITE_GPU_WINDOWS_URL to move it without a code change.
 */
export const GPU_APP_VERSION = '0.1.2';

export const GPU_WINDOWS_URL: string =
  import.meta.env.VITE_GPU_WINDOWS_URL ||
  `https://github.com/EcosystemNetwork/loar/releases/download/gpu-desktop-v${GPU_APP_VERSION}/LOAR-GPU-${GPU_APP_VERSION}-win-x64.exe`;

const parts = (v: string) => v.split('.').map((n) => Number.parseInt(n, 10) || 0);
const older = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
};

/**
 * Whether a connected machine should get the new installer. The app reports
 * "desktop-X.Y.Z" from 0.1.2 on; earlier apps and the CLI report a bare number,
 * so for those it can only be a "maybe" (they may be running the CLI).
 */
export function gpuAppUpdate(version: string | null | undefined): 'needed' | 'maybe' | null {
  if (!version) return null;
  if (version.startsWith('desktop-')) {
    return older(version.slice('desktop-'.length), GPU_APP_VERSION) ? 'needed' : null;
  }
  return 'maybe';
}
