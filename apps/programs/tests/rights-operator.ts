import { Keypair } from '@solana/web3.js';

/**
 * One operator for the singleton `rights_config` PDA. licensing.ts and
 * rights.ts share a validator, so a random key in each file leaves the
 * second suite unauthorized.
 */
export function sharedRightsOperator(): Keypair {
  return Keypair.fromSeed(Uint8Array.from({ length: 32 }, () => 7));
}
