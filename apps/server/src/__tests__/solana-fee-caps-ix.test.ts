import { describe, it, expect } from 'vitest';
import { Keypair } from '@solana/web3.js';
import { buildChargeRemixFeeIx, buildSubscribeIx } from '../lib/anchor-ix';

const pk = () => Keypair.generate().publicKey;

describe('W2 fee caps are encoded into the instruction data', () => {
  it('charge_remix_fee appends max_fee as u64 LE after (universe, content_hash)', () => {
    const universe = pk();
    const ix = buildChargeRemixFeeIx({
      programId: pk(),
      remixer: pk(),
      universeAccount: universe,
      universe,
      loarMint: pk(),
      tokenProgramId: pk(),
      associatedTokenProgramId: pk(),
      remixerAta: pk(),
      originalCreator: pk(),
      creatorAta: pk(),
      lpAta: pk(),
      treasuryAta: pk(),
      contentHash: Buffer.alloc(32, 1),
      maxFee: 123_456_789n,
    });
    expect(ix.data.length).toBe(8 + 32 + 32 + 8);
    expect(ix.data.readBigUInt64LE(72)).toBe(123_456_789n);
  });

  it('subscribe appends max_total_lamports as u64 LE after (universe, tier_id, months)', () => {
    const universe = pk();
    const ix = buildSubscribeIx({
      programId: pk(),
      subscriber: pk(),
      universeAccount: universe,
      universe,
      creator: pk(),
      platformTreasury: pk(),
      tierId: 1,
      months: 3,
      maxTotalLamports: 3_000_000_000n,
    });
    expect(ix.data.length).toBe(8 + 32 + 1 + 1 + 8);
    expect(ix.data.readBigUInt64LE(42)).toBe(3_000_000_000n);
  });
});
