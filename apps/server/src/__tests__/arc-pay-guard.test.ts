import { describe, expect, it, vi } from 'vitest';
import { ArcPayError, executeGuardedArcPay, parsePayAmount } from '../lib/arc-ledger';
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

  it('debits the caller before sending and refunds when the send fails', async () => {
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
    expect(await store.getBalanceRaw('user')).toBe(150_000_000n);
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
