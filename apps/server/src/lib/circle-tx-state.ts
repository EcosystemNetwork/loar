/**
 * Circle Developer-Controlled Wallets transaction states.
 *
 * Circle's own lifecycle is INITIATED → … → SENT → CONFIRMED → COMPLETE.
 * CONFIRMED means the transaction is included on-chain and `txHash` is set.
 * COMPLETE is a later "Circle finished bookkeeping" state that Sepolia
 * contract executions often never reach inside our poll window.
 *
 * Treating only COMPLETE as success made POST /api/tx/write return
 * "Transaction ended in state: CONFIRMED" after the contract was already
 * deployed. Callers then retried and deployed a second universe.
 */

const SUCCESS = new Set(['COMPLETE', 'CONFIRMED']);
const FAILURE = new Set(['FAILED', 'CANCELLED', 'DENIED']);

export type CircleTxOutcome = 'success' | 'failed' | 'pending';

export function circleTxOutcome(state: string | undefined | null): CircleTxOutcome {
  const normalized = (state ?? '').trim().toUpperCase();
  if (SUCCESS.has(normalized)) return 'success';
  if (FAILURE.has(normalized)) return 'failed';
  return 'pending';
}

export type CirclePollDecision =
  | { action: 'return' }
  | { action: 'wait' }
  | { action: 'fail'; message: string };

/**
 * Decide what the sync poller should do with the latest Circle state.
 *
 * A successful on-chain state with a hash is returned immediately — including
 * when the poll deadline has already passed. Timing out on CONFIRMED used to
 * throw even though the hash was known, which is what surfaced as HTTP 500.
 * SENT + hash at the deadline is also returned so the client can wait for the
 * receipt instead of submitting a second transaction.
 */
export function resolveCirclePoll(input: {
  state: string | undefined | null;
  txHash?: string | null;
  timedOut: boolean;
}): CirclePollDecision {
  const state = (input.state ?? '').trim().toUpperCase() || 'UNKNOWN';
  const outcome = circleTxOutcome(state);
  const txHash = input.txHash?.trim() || undefined;

  if (outcome === 'failed') {
    return { action: 'fail', message: `Transaction ended in state: ${state}` };
  }

  if (outcome === 'success' && txHash) {
    return { action: 'return' };
  }

  if (!input.timedOut) {
    return { action: 'wait' };
  }

  // Deadline. Prefer handing back a broadcast hash over forcing a retry.
  if (txHash && (outcome === 'success' || state === 'SENT')) {
    return { action: 'return' };
  }

  if (txHash) {
    return {
      action: 'fail',
      message: `Transaction still ${state} after timeout (tx ${txHash})`,
    };
  }

  return { action: 'fail', message: `Transaction ended in state: ${state}` };
}
