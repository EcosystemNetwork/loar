import { describe, it, expect } from 'vitest';
import { computeSeedIdHash, computeSeedSalt } from '../lib/ad-seed-id';

describe('AdSeedEscrow seed id parity', () => {
  it('matches seedIdFor(sponsor, salt) on-chain', () => {
    // cast keccak $(cast abi-encode "f(address,bytes32)" 0x11…11 0xab…ab)
    expect(
      computeSeedIdHash('0x1111111111111111111111111111111111111111', `0x${'ab'.repeat(32)}`)
    ).toBe('0xb7ff36d697a6fde72de475d4417893b0f76c6eac829e7ab1c9495780e0158e43');
  });

  it('binds the id to the sponsor wallet', () => {
    const salt = computeSeedSalt('uid', '0x1111111111111111111111111111111111111111', 'x');
    const a = computeSeedIdHash('0x1111111111111111111111111111111111111111', salt);
    const b = computeSeedIdHash('0x2222222222222222222222222222222222222222', salt);
    expect(a).not.toBe(b);
  });

  it('returns null without a wallet address', () => {
    expect(computeSeedIdHash('firebase-uid', `0x${'00'.repeat(32)}`)).toBeNull();
  });
});
