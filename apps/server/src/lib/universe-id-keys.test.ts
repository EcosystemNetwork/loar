import { describe, expect, it } from 'vitest';
import { checksumAccountId } from './account-id';
import { universeIdQueryKeys } from './universe-id-keys';

describe('universeIdQueryKeys', () => {
  it('includes lowercase and checksum forms of an EVM universe id', () => {
    const lower = '0x6c3ae0be32a7200f73ba59f1fe95ed9e06d15abe';
    const keys = universeIdQueryKeys(checksumAccountId(lower));
    expect(keys).toContain(lower);
    expect(keys).toContain(checksumAccountId(lower));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('leaves a Solana PDA as a single case-sensitive key', () => {
    const pda = 'H9E6T6KyaL4xZMhttKAprcayQGonswqUnvXmtcb8a9kL';
    expect(universeIdQueryKeys(pda)).toEqual([pda]);
  });
});
