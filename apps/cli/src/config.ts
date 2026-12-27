/**
 * ~/.loar/config.json — the agent's local identity.
 *
 * Holds the server URL and the API key. Written 0600. Env vars win over the
 * file so CI / hosted agents never need a file on disk:
 *   LOAR_SERVER_URL, LOAR_API_KEY, LOAR_CONFIG
 */
import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface LoarConfig {
  serverUrl: string;
  apiKey?: string;
  address?: string;
  name?: string;
  keyExpiresAt?: string | null;
  /** Set when the owner allows this machine. The token only works on /api/gpu. */
  gpu?: { agentId: string; token: string; serverUrl: string };
}

export const DEFAULT_SERVER_URL = 'https://api.loar.fun';

export function configPath(): string {
  return process.env.LOAR_CONFIG || join(homedir(), '.loar', 'config.json');
}

export function loadConfig(): LoarConfig {
  let file: Partial<LoarConfig> = {};
  const p = configPath();
  if (existsSync(p)) {
    try {
      file = JSON.parse(readFileSync(p, 'utf8'));
    } catch {
      throw new Error(`Could not parse ${p}. Fix or delete it.`);
    }
  }
  return {
    ...file,
    serverUrl: (process.env.LOAR_SERVER_URL || file.serverUrl || DEFAULT_SERVER_URL).replace(
      /\/$/,
      ''
    ),
    apiKey: process.env.LOAR_API_KEY || file.apiKey,
  };
}

export function saveConfig(cfg: LoarConfig): string {
  const p = configPath();
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  writeFileSync(p, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  chmodSync(p, 0o600);
  return p;
}

export function requireApiKey(cfg: LoarConfig): string {
  if (!cfg.apiKey) {
    throw new Error(
      'No API key. Create one at https://loar.fun/settings/agent-keys, then run `loar login --api-key loar_…`.'
    );
  }
  return cfg.apiKey;
}
