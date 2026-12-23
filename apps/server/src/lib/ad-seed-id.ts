import { encodeAbiParameters, isAddress, keccak256, toBytes, type Hex } from 'viem';

/** Salt the sponsor passes to AdSeedEscrow.fundSeed. */
export function computeSeedSalt(
  advertiserUid: string,
  advertiserAddress: string,
  salt: string
): Hex {
  return keccak256(
    toBytes(`${advertiserUid.toLowerCase()}:${advertiserAddress.toLowerCase()}:${salt}`)
  );
}

/** Mirrors AdSeedEscrow.seedIdFor(sponsor, salt) = keccak256(abi.encode(sponsor, salt)).
 *  The on-chain id commits to the sponsor wallet, so another wallet cannot
 *  fund (squat) the same seed first. Returns null without a valid address. */
export function computeSeedIdHash(sponsor: string, seedSalt: Hex): Hex | null {
  if (!isAddress(sponsor)) return null;
  return keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [sponsor, seedSalt])
  );
}
