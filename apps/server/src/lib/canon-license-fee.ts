/**
 * Authoritative canon-license fee. `marketplace.licenseCanon` previously
 * trusted the client-supplied `fee` string. The charged fee is the on-chain
 * `requiredLicenseFee` (max of the global minimum and the per-submission fee).
 */

export function parseWeiAmount(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value >= 0n ? value : null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

export function resolveCanonLicenseFeeWei(params: {
  onchainFeeWei?: unknown;
  submissionFeeWei?: unknown;
}): bigint {
  const onchain = parseWeiAmount(params.onchainFeeWei);
  if (onchain !== null) return onchain;
  const stored = parseWeiAmount(params.submissionFeeWei);
  if (stored !== null) return stored;
  throw new Error('Canon license fee is not configured');
}

export function splitCanonLicenseFee(
  feeWei: bigint,
  feeBps: number
): { platformFeeWei: bigint; creatorReceivesWei: bigint } {
  const platformFeeWei = (feeWei * BigInt(feeBps)) / 10_000n;
  return { platformFeeWei, creatorReceivesWei: feeWei - platformFeeWei };
}
