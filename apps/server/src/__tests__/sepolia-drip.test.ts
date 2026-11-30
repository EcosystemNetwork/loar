import { describe, expect, it } from 'vitest';
import {
  createMemoryDripLedger,
  decideDrip,
  nextDripQuota,
  readDripConfig,
  redactSecret,
} from '../lib/sepolia-drip';
import { parseEther } from 'viem';

const KEY = `0x${'ab'.repeat(32)}`;

describe('sepolia drip', () => {
  it('is unconfigured without a 32-byte key', () => {
    expect(readDripConfig({}).privateKey).toBeUndefined();
    expect(readDripConfig({ SEPOLIA_DRIP_PRIVATE_KEY: 'not-a-key' }).privateKey).toBeUndefined();
    expect(readDripConfig({ SEPOLIA_DRIP_PRIVATE_KEY: KEY }).privateKey).toBe(KEY);
  });

  it('clamps a typo’d drip amount', () => {
    expect(readDripConfig({ SEPOLIA_DRIP_AMOUNT_ETH: '10' }).amountWei).toBe(parseEther('0.1'));
  });

  it('does not drip a wallet that already has gas', () => {
    expect(
      decideDrip({
        configured: true,
        balanceWei: parseEther('0.01'),
        minBalanceWei: parseEther('0.005'),
        lastSentAt: null,
        now: 0,
        cooldownMs: 1,
        dailyCount: 0,
        dailyCap: 10,
      })
    ).toEqual({ action: 'skip', status: 'sufficient' });
  });

  it('sends once for an empty wallet and then cools down', () => {
    const base = {
      configured: true,
      balanceWei: 0n,
      minBalanceWei: parseEther('0.005'),
      cooldownMs: 1000,
      dailyCount: 0,
      dailyCap: 10,
    };
    expect(decideDrip({ ...base, lastSentAt: null, now: 5000 })).toEqual({ action: 'send' });
    expect(decideDrip({ ...base, lastSentAt: 4000, now: 4500 })).toEqual({
      action: 'skip',
      status: 'cooldown',
    });
  });

  it('strips the key if a provider error echoes it', () => {
    expect(redactSecret(`invalid key ${KEY}`, KEY)).toBe('invalid key [redacted]');
  });

  it('a second reserve against the updated quota is a cooldown, not another send', () => {
    const first = nextDripQuota(
      { lastSentAt: null, dailyCount: 0 },
      {
        configured: true,
        balanceWei: 0n,
        minBalanceWei: parseEther('0.005'),
        now: 1_000,
        cooldownMs: 10_000,
        dailyCap: 2,
      }
    );
    expect(first.result.reserved).toBe(true);
    const second = nextDripQuota(first.next, {
      configured: true,
      balanceWei: 0n,
      minBalanceWei: parseEther('0.005'),
      now: 1_500,
      cooldownMs: 10_000,
      dailyCap: 2,
    });
    expect(second.result).toEqual({ reserved: false, status: 'cooldown' });
  });

  it('serializes overlapping reserves so only one drip is claimed', async () => {
    const ledger = createMemoryDripLedger();
    const base = {
      address: '0xabc',
      day: '2026-11-30',
      now: 5_000,
      balanceWei: 0n,
      minBalanceWei: parseEther('0.005'),
      cooldownMs: 60_000,
      dailyCap: 10,
    };
    const [a, b] = await Promise.all([
      ledger.reserve({ ...base, reservationId: 'a' }),
      ledger.reserve({ ...base, reservationId: 'b' }),
    ]);
    const reserved = [a, b].filter((r) => r.reserved);
    expect(reserved).toHaveLength(1);
  });
});
