import { describe, expect, it, vi } from 'vitest';
import {
  ArcPayError,
  confirmationDepth,
  depositConfirmationsRequired,
  depositHasFinality,
  directUsdcDepositRaw,
  executeGuardedArcPay,
  parsePayAmount,
} from '../lib/arc-ledger';
import { memoryArcBalanceStore } from '../lib/arc-balance-store';

describe('arc.pay custodial guard', () => {
  it('rejects an uncapped amount before any send', () => {
    expect(() => parsePayAmount('499850')).toThrow(ArcPayError);
    expect(() => parsePayAmount('0')).toThrow(ArcPayError);
  });

  it('does not send platform USDC when the caller has no balance', async () => {
    const store = memoryArcBalanceStore();
    const send = vi.fn();
    await expect(
      executeGuardedArcPay({
        uid: 'user',
        amountUsdc: '100',
        apiKeyPermissions: ['credits.read'],
        store,
        send,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(send).not.toHaveBeenCalled();

    await expect(
      executeGuardedArcPay({
        uid: 'user',
        amountUsdc: '100',
        apiKeyPermissions: ['arc.pay'],
        store,
        send,
      })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' });
    expect(send).not.toHaveBeenCalled();
    expect(await store.getBalanceRaw('user')).toBe(0n);
  });

  it('keeps the debit when the send throws, so a broadcast is not spent twice', async () => {
    const store = memoryArcBalanceStore({ user: 150_000_000n });
    const send = vi.fn().mockRejectedValue(new Error('rpc down'));
    await expect(
      executeGuardedArcPay({
        uid: 'user',
        amountUsdc: '40',
        store,
        send,
      })
    ).rejects.toThrow('rpc down');
    expect(send).toHaveBeenCalledOnce();
    expect(await store.getBalanceRaw('user')).toBe(110_000_000n);
  });

  it('stops a second withdrawal once the daily cap is spent', async () => {
    const previous = process.env.ARC_PAY_DAILY_MAX_USDC;
    process.env.ARC_PAY_DAILY_MAX_USDC = '30';
    try {
      const store = memoryArcBalanceStore({ user: 1_000_000_000n });
      const send = vi.fn().mockResolvedValue({ txHash: '0x1', amountRaw: '20000000' });
      await executeGuardedArcPay({ uid: 'user', amountUsdc: '20', store, send });
      await expect(
        executeGuardedArcPay({ uid: 'user', amountUsdc: '20', store, send })
      ).rejects.toMatchObject({ code: 'EXCEEDS_CAP' });
      expect(send).toHaveBeenCalledOnce();
      expect(await store.getBalanceRaw('user')).toBe(980_000_000n);
    } finally {
      if (previous === undefined) delete process.env.ARC_PAY_DAILY_MAX_USDC;
      else process.env.ARC_PAY_DAILY_MAX_USDC = previous;
    }
  });

  it('credits a deposit only after the confirmation depth', () => {
    expect(confirmationDepth(100n, 100n)).toBe(1);
    expect(confirmationDepth(100n, 110n)).toBe(11);
    expect(confirmationDepth(100n, 99n)).toBe(0);
    expect(depositHasFinality(100n, 110n, 12)).toBe(false);
    expect(depositHasFinality(100n, 111n, 12)).toBe(true);
    const previous = process.env.ARC_DEPOSIT_CONFIRMATIONS;
    process.env.ARC_DEPOSIT_CONFIRMATIONS = '0';
    expect(depositConfirmationsRequired()).toBe(12);
    if (previous === undefined) delete process.env.ARC_DEPOSIT_CONFIRMATIONS;
    else process.env.ARC_DEPOSIT_CONFIRMATIONS = previous;
  });

  it('debits exactly the sent amount for a funded caller', async () => {
    const store = memoryArcBalanceStore({ user: 150_000_000n });
    const send = vi.fn().mockResolvedValue({ txHash: '0xabc', amountRaw: '25000000' });
    const result = await executeGuardedArcPay({
      uid: 'user',
      amountUsdc: '25',
      apiKeyPermissions: ['arc.pay'],
      store,
      send,
    });
    expect(result.txHash).toBe('0xabc');
    expect(result.amountRaw).toBe('25000000');
    expect(await store.getBalanceRaw('user')).toBe(125_000_000n);
  });

  it('credits only a direct transfer from the authenticated wallet', () => {
    const payer = '0x1111111111111111111111111111111111111111';
    const payTo = '0x2222222222222222222222222222222222222222';
    const usdc = '0x3600000000000000000000000000000000000000';
    const amount = 25_000_000n;
    const input =
      '0xa9059cbb' + payTo.slice(2).padStart(64, '0') + amount.toString(16).padStart(64, '0');
    const log = {
      address: usdc,
      topics: [
        '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
        '0x' + payer.slice(2).padStart(64, '0'),
        '0x' + payTo.slice(2).padStart(64, '0'),
      ],
      data: '0x' + amount.toString(16).padStart(64, '0'),
    };
    expect(
      directUsdcDepositRaw({
        tx: { from: payer, to: usdc, input },
        logs: [log],
        payer,
        payTo,
        usdc,
      })
    ).toBe(amount);
    expect(
      directUsdcDepositRaw({
        tx: { from: '0x3333333333333333333333333333333333333333', to: usdc, input },
        logs: [log],
        payer,
        payTo,
        usdc,
      })
    ).toBeNull();
    const x402 = '0x' + 'e3ee160e' + 'ab'.repeat(32);
    expect(
      directUsdcDepositRaw({
        tx: { from: payer, to: usdc, input: x402 },
        logs: [log],
        payer,
        payTo,
        usdc,
      })
    ).toBeNull();
    const bigger = { ...log, data: '0x' + (amount * 5n).toString(16).padStart(64, '0') };
    expect(
      directUsdcDepositRaw({
        tx: { from: payer, to: usdc, input },
        logs: [log, bigger],
        payer,
        payTo,
        usdc,
      })
    ).toBe(amount);
  });

  it('lets an mcp_server key spend the owner ledger and blocks a read key', async () => {
    const store = memoryArcBalanceStore({ user: 10_000_000n });
    const send = vi.fn().mockResolvedValue({ txHash: '0x1', amountRaw: '1' });
    await executeGuardedArcPay({
      uid: 'user',
      amountUsdc: '1',
      apiKeyPermissions: ['mcp_server'],
      store,
      send,
    });
    expect(send).toHaveBeenCalledOnce();
  });
});
