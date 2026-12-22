import { describe, expect, it } from 'vitest';
import { circleTxIsFinalSuccess, circleTxOutcome, resolveCirclePoll } from '../lib/circle-tx-state';

const HASH = '0x' + 'ab'.repeat(32);

describe('circle transaction states', () => {
  it('treats CONFIRMED as success, not a failure', () => {
    expect(circleTxOutcome('CONFIRMED')).toBe('success');
    expect(circleTxOutcome('confirmed')).toBe('success');
    expect(circleTxOutcome('COMPLETE')).toBe('success');
    expect(circleTxOutcome('FAILED')).toBe('failed');
    expect(circleTxOutcome('SENT')).toBe('pending');
    expect(circleTxIsFinalSuccess('SENT', HASH)).toBe(false);
    expect(circleTxIsFinalSuccess('CONFIRMED', HASH)).toBe(true);
    expect(circleTxIsFinalSuccess('CONFIRMED', undefined)).toBe(false);
  });

  it('returns a CONFIRMED tx that has a hash instead of throwing', () => {
    // This is the production failure: the poll deadline hit while Circle
    // still reported CONFIRMED, and the server responded 500.
    expect(resolveCirclePoll({ state: 'CONFIRMED', txHash: HASH, timedOut: true })).toEqual({
      action: 'return',
    });
    expect(resolveCirclePoll({ state: 'CONFIRMED', txHash: HASH, timedOut: false })).toEqual({
      action: 'return',
    });
  });

  it('keeps waiting for CONFIRMED until a hash exists, then fails closed', () => {
    expect(resolveCirclePoll({ state: 'CONFIRMED', timedOut: false })).toEqual({ action: 'wait' });
    expect(resolveCirclePoll({ state: 'CONFIRMED', timedOut: true }).action).toBe('fail');
  });

  it('treats SENT + hash at the deadline as pending, not a successful return', () => {
    expect(resolveCirclePoll({ state: 'SENT', txHash: HASH, timedOut: true })).toEqual({
      action: 'pending',
      message: `Transaction still SENT after timeout (tx ${HASH})`,
    });
    expect(resolveCirclePoll({ state: 'SENT', txHash: HASH, timedOut: false })).toEqual({
      action: 'wait',
    });
    expect(resolveCirclePoll({ state: 'INITIATED', timedOut: true }).action).toBe('pending');
  });

  it('still fails terminal Circle failures', () => {
    expect(resolveCirclePoll({ state: 'FAILED', txHash: HASH, timedOut: false })).toEqual({
      action: 'fail',
      message: 'Transaction ended in state: FAILED',
    });
    expect(resolveCirclePoll({ state: 'DENIED', timedOut: true }).action).toBe('fail');
  });
});
