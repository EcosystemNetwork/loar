/**
 * Where the LOAR GPU desktop installer is downloaded from. Built by
 * .github/workflows/gpu-desktop.yml and attached to a GitHub pre-release.
 * Set VITE_GPU_WINDOWS_URL to move it without a code change.
 */
export const GPU_APP_VERSION = '0.1.1';

export const GPU_WINDOWS_URL: string =
  import.meta.env.VITE_GPU_WINDOWS_URL ||
  `https://github.com/EcosystemNetwork/loar/releases/download/gpu-desktop-v${GPU_APP_VERSION}/LOAR-GPU-${GPU_APP_VERSION}-win-x64.exe`;
