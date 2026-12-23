import { describe, expect, it } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';
import {
  buildBuyContentIx,
  buildCanonFinalizeIx,
  buildRouteWithSplitsIx,
  deriveBuyerDealPda,
  deriveCanonConfigPda,
  deriveCanonContentPda,
  deriveLicensingConfigPda,
  deriveRegistrationPda,
  deriveRightsPda,
  deriveSplitRouterConfigPda,
  deriveSplitsPda,
} from './anchor-ix';

const licensingProgram = Keypair.generate().publicKey;
const splitProgram = Keypair.generate().publicKey;
const canonProgram = Keypair.generate().publicKey;
const rightsProgram = Keypair.generate().publicKey;
const contentHash = Buffer.alloc(32, 0xab);

describe('rights-gated instruction builders', () => {
  it('buy_content includes the rights PDA and marks registration writable', () => {
    const buyer = Keypair.generate().publicKey;
    const creator = Keypair.generate().publicKey;
    const ix = buildBuyContentIx({
      programId: licensingProgram,
      rightsProgramId: rightsProgram,
      buyer,
      creator,
      contentHash,
      maxPrice: 1n,
    });

    const [configPda] = deriveLicensingConfigPda(licensingProgram);
    const [rightsPda] = deriveRightsPda(rightsProgram, contentHash);
    const [registrationPda] = deriveRegistrationPda(licensingProgram, contentHash);
    const [buyerDealPda] = deriveBuyerDealPda(licensingProgram, contentHash, buyer);

    expect(ix.keys.map((k) => k.pubkey.toBase58())).toEqual([
      buyer.toBase58(),
      creator.toBase58(),
      configPda.toBase58(),
      rightsPda.toBase58(),
      registrationPda.toBase58(),
      buyerDealPda.toBase58(),
      PublicKey.default.toBase58(),
    ]);
    expect(ix.keys[4]!.isWritable).toBe(true);
  });

  it('route_with_splits includes the rights PDA before treasury', () => {
    const payer = Keypair.generate().publicKey;
    const treasury = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;
    const ix = buildRouteWithSplitsIx({
      programId: splitProgram,
      rightsProgramId: rightsProgram,
      payer,
      entityHash: contentHash,
      treasury,
      recipients: [recipient],
      amountLamports: 1_000n,
      platformFeeBps: 250,
    });

    const [configPda] = deriveSplitRouterConfigPda(splitProgram);
    const [splitsPda] = deriveSplitsPda(splitProgram, contentHash);
    const [rightsPda] = deriveRightsPda(rightsProgram, contentHash);

    expect(ix.keys.map((k) => k.pubkey.toBase58())).toEqual([
      payer.toBase58(),
      configPda.toBase58(),
      splitsPda.toBase58(),
      rightsPda.toBase58(),
      treasury.toBase58(),
      PublicKey.default.toBase58(),
      recipient.toBase58(),
    ]);
  });

  it('canon finalize includes content and rights accounts', () => {
    const universe = Keypair.generate().publicKey;
    const submission = Keypair.generate().publicKey;
    const treasury = Keypair.generate().publicKey;
    const ix = buildCanonFinalizeIx({
      programId: canonProgram,
      rightsProgramId: rightsProgram,
      submission,
      universe,
      contentHash,
      treasury,
    });

    const [contentPda] = deriveCanonContentPda(canonProgram, universe, contentHash);
    const [rightsPda] = deriveRightsPda(rightsProgram, contentHash);
    const [configPda] = deriveCanonConfigPda(canonProgram);

    expect(ix.keys.map((k) => k.pubkey.toBase58())).toEqual([
      submission.toBase58(),
      contentPda.toBase58(),
      rightsPda.toBase58(),
      treasury.toBase58(),
      configPda.toBase58(),
    ]);
  });
});
