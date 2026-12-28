/**
 * Smoke harness configuration.
 * All values read from environment at startup; safe defaults enable local runs.
 */

export interface SmokeConfig {
  serverUrl: string;
  // Origin header to send with CORS-protected requests (must match CORS_ORIGIN on server)
  origin: string;
  // Request timeout for HTTP calls (ms)
  timeout: number;
  // If true, only print failures and the final summary
  quiet: boolean;
  // If set, only run this specific layer
  layer: string | undefined;
  // If true, emit JSON to stdout (for CI parsing)
  json: boolean;
}

export function loadConfig(): SmokeConfig {
  return {
    serverUrl: (process.env.SERVER_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
    // Vite in this repo runs on port 3001 (see apps/web/vite.config.ts). Match the
    // first allowed origin from CORS_ORIGIN; override via SMOKE_ORIGIN env var.
    origin: (
      process.env.SMOKE_ORIGIN ??
      process.env.CORS_ORIGIN?.split(',')[0]?.trim() ??
      'http://localhost:3001'
    ).replace(/\/$/, ''),
    timeout: Number(process.env.SMOKE_TIMEOUT ?? 15_000),
    quiet: process.env.SMOKE_QUIET === '1' || process.env.SMOKE_QUIET === 'true',
    layer: process.env.SMOKE_LAYER ?? getArgFlag('--layer'),
    json: process.argv.includes('--json'),
  };
}

function getArgFlag(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}
