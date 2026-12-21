/**
 * ~/.loar/config.json — the agent's local identity.
 *
 * Holds the server URL, the API key minted by `loar register`, and (when the
 * CLI generated it) the agent wallet's private key. Written 0600. Env vars
 * win over the file so CI / hosted agents never need a file on disk:
 *   LOAR_SERVER_URL, LOAR_API_KEY, LOAR_AGENT_PRIVATE_KEY, LOAR_CONFIG
 */
import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface LoarConfig {
  serverUrl: string;
  apiKey?: string;
  address?: string;
  privateKey?: `0x${string}`;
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
  const envKey = process.env.LOAR_AGENT_PRIVATE_KEY as `0x${string}` | undefined;
  return {
    ...file,
    serverUrl: (process.env.LOAR_SERVER_URL || file.serverUrl || DEFAULT_SERVER_URL).replace(
      /\/$/,
      ''
    ),
    apiKey: process.env.LOAR_API_KEY || file.apiKey,
    privateKey: envKey || file.privateKey,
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
    throw new Error('No API key. Run `loar register` (headless) or `loar login --api-key loar_…`.');
  }
  return cfg.apiKey;
}
