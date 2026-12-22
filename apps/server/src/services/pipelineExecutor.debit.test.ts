import { describe, expect, it, vi } from 'vitest';
import { runStepHandlerWithDebit, type AgentContext } from './pipelineExecutor';

const ctx: AgentContext = {
  agentId: 'agent-1',
  createdByUid: 'owner-1',
  universeId: null,
  permissions: [],
  useBYOK: false,
  chainId: 11155111,
};

describe('runStepHandlerWithDebit', () => {
  it('does not re-run a completed handler when debit fails and later succeeds', async () => {
    const handler = vi.fn(async () => ({ output: { ok: true }, creditsUsed: 4 }));
    const deduct = vi
      .fn()
      .mockRejectedValueOnce(new Error('insufficient credits'))
      .mockResolvedValueOnce(1);

    const result = await runStepHandlerWithDebit({
      handler,
      input: {},
      agentContext: ctx,
      agentId: 'agent-1',
      maxAttempts: 3,
      deduct,
      sleep: async () => {},
    });

    expect(result.creditsUsed).toBe(4);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(deduct).toHaveBeenCalledTimes(2);
  });

  it('retries the handler only when the handler itself fails', async () => {
    const handler = vi
      .fn()
      .mockRejectedValueOnce(new Error('provider timeout'))
      .mockResolvedValueOnce({ output: { ok: true }, creditsUsed: 2 });
    const deduct = vi.fn().mockResolvedValue(1);

    await runStepHandlerWithDebit({
      handler,
      input: {},
      agentContext: ctx,
      agentId: 'agent-1',
      maxAttempts: 3,
      deduct,
      sleep: async () => {},
    });

    expect(handler).toHaveBeenCalledTimes(2);
    expect(deduct).toHaveBeenCalledTimes(1);
  });

  it('never re-runs the handler when debit keeps failing', async () => {
    const handler = vi.fn(async () => ({ output: { ok: true }, creditsUsed: 3 }));
    const deduct = vi.fn().mockRejectedValue(new Error('ledger unavailable'));

    await expect(
      runStepHandlerWithDebit({
        handler,
        input: {},
        agentContext: ctx,
        agentId: 'agent-1',
        maxAttempts: 3,
        deduct,
        sleep: async () => {},
      })
    ).rejects.toThrow(/ledger unavailable/);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(deduct).toHaveBeenCalledTimes(3);
  });
});
