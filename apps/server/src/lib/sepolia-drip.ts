/**
 * Optional Sepolia ETH drip for Circle wallets that ship empty.
 *
 * Email sign-up creates an EOA with a zero balance, and public faucets that
 * require mainnet ETH (Alchemy) won't fund it. When the operator sets
 * SEPOLIA_DRIP_PRIVATE_KEY to a dedicated, funded Sepolia account, signed-in
 * users can ask POST /api/faucet/sepolia for a small drip of testnet ETH.
 *
 * Unset key → the route reports `unconfigured` and the client falls back
 * (Create for Fun saves the universe in the account; the faucet page links
 * to faucets that work for new wallets). The key is never logged or returned.
 */
import { parseEther } from 'viem';

export const SEPOLIA_CHAIN_ID = 11155111;
const MAX_DRIP_WEI = parseEther('0.1');
const DEFAULT_DRIP_WEI = parseEther('0.02');
const DEFAULT_MIN_BALANCE_WEI = parseEther('0.005');

export interface DripConfig {
  /** 32-byte hex private key. Absent when the drip is not configured. */
  privateKey?: `0x${string}`;
  amountWei: bigint;
  minBalanceWei: bigint;
  dailyCap: number;
  cooldownMs: number;
}

export type DripDecision =
  | { action: 'skip'; status: 'sufficient' | 'cooldown' | 'daily_cap' | 'unconfigured' }
  | { action: 'send' };

function parseEth(raw: string | undefined, fallback: bigint, cap: bigint): bigint {
  if (!raw?.trim()) return fallback;
  try {
    const wei = parseEther(raw.trim() as `${number}`);
    if (wei <= 0n) return fallback;
    return wei > cap ? cap : wei;
  } catch {
    return fallback;
  }
}

function isPrivateKey(value: string | undefined): value is `0x${string}` {
  return !!value && /^0x[0-9a-fA-F]{64}$/.test(value);
}

export function readDripConfig(env: NodeJS.ProcessEnv = process.env): DripConfig {
  const privateKey = isPrivateKey(env.SEPOLIA_DRIP_PRIVATE_KEY)
    ? env.SEPOLIA_DRIP_PRIVATE_KEY
    : undefined;
  const dailyRaw = Number(env.SEPOLIA_DRIP_DAILY_CAP ?? '50');
  const dailyCap =
    Number.isFinite(dailyRaw) && dailyRaw > 0 ? Math.min(Math.floor(dailyRaw), 500) : 50;
  const hoursRaw = Number(env.SEPOLIA_DRIP_COOLDOWN_HOURS ?? '24');
  const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? hoursRaw : 24;
  return {
    privateKey,
    amountWei: parseEth(env.SEPOLIA_DRIP_AMOUNT_ETH, DEFAULT_DRIP_WEI, MAX_DRIP_WEI),
    minBalanceWei: parseEth(
      env.SEPOLIA_DRIP_MIN_BALANCE_ETH,
      DEFAULT_MIN_BALANCE_WEI,
      parseEther('1')
    ),
    dailyCap,
    cooldownMs: hours * 60 * 60 * 1000,
  };
}

export function decideDrip(input: {
  configured: boolean;
  balanceWei: bigint;
  minBalanceWei: bigint;
  lastSentAt: number | null;
  now: number;
  cooldownMs: number;
  dailyCount: number;
  dailyCap: number;
}): DripDecision {
  if (!input.configured) return { action: 'skip', status: 'unconfigured' };
  if (input.balanceWei >= input.minBalanceWei) return { action: 'skip', status: 'sufficient' };
  if (input.lastSentAt != null && input.now - input.lastSentAt < input.cooldownMs) {
    return { action: 'skip', status: 'cooldown' };
  }
  if (input.dailyCount >= input.dailyCap) return { action: 'skip', status: 'daily_cap' };
  return { action: 'send' };
}

export function redactSecret(message: string, secret?: string): string {
  if (!secret) return message;
  return message.split(secret).join('[redacted]');
}
