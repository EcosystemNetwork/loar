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
 *
 * SENT is *not* success: the hash is known but the transaction is still
 * in-flight. Callers that mint, lock, or mark a ledger completed must wait
 * for CONFIRMED/COMPLETE and an on-chain receipt.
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

/** True only when Circle reports an on-chain success state *and* a hash. */
export function circleTxIsFinalSuccess(
  state: string | undefined | null,
  txHash?: string | null
): boolean {
  return circleTxOutcome(state) === 'success' && Boolean(txHash?.trim());
}

export type CirclePollDecision =
  | { action: 'return' }
  | { action: 'wait' }
  | { action: 'pending'; message: string }
  | { action: 'fail'; message: string };

/**
 * Decide what the sync poller should do with the latest Circle state.
 *
 * A successful on-chain state with a hash is returned immediately — including
 * when the poll deadline has already passed. Timing out on CONFIRMED used to
 * throw even though the hash was known, which is what surfaced as HTTP 500.
 *
 * SENT + hash at the deadline is *pending*, not a successful return. The
 * hash can be handed back so a client can wait on the receipt, but custodial
 * settlement must not mint or mark an intent completed from SENT alone.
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

  // Deadline. CONFIRMED/COMPLETE without a hash still fails closed.
  if (outcome === 'success') {
    return { action: 'fail', message: `Transaction ended in state: ${state}` };
  }

  // In-flight at the deadline — never treat as completed or failed.
  if (txHash) {
    return {
      action: 'pending',
      message: `Transaction still ${state} after timeout (tx ${txHash})`,
    };
  }

  return {
    action: 'pending',
    message: `Transaction still ${state} after timeout`,
  };
}
