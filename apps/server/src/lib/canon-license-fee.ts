/**
 * Authoritative canon-license fee. `marketplace.licenseCanon` previously
 * trusted the client-supplied `fee` string. The charged fee is the on-chain
 * `requiredLicenseFee` (max of the global minimum and the per-submission fee).
 */
import { decodeEventLog, parseAbiItem } from 'viem';

const CANON_LICENSED_EVENT = parseAbiItem(
  'event CanonLicensed(uint256 indexed licenseId, uint256 submissionId, address licensee, uint256 fee)'
);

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

/**
 * True when the receipt contains CanonMarketplace.CanonLicensed for this
 * submission and licensee. A payable `submit(...)` to the same contract can
 * satisfy sender/recipient/value checks without creating a license.
 */
export function receiptHasCanonLicensed(
  receipt:
    | { logs?: Array<{ address?: string; data?: string; topics?: string[] }> }
    | null
    | undefined,
  opts: { contract: string; submissionId: bigint; licensee: string }
): boolean {
  const contract = opts.contract.toLowerCase();
  const licensee = opts.licensee.toLowerCase();
  for (const log of receipt?.logs ?? []) {
    if ((log.address ?? '').toLowerCase() !== contract) continue;
    try {
      const decoded = decodeEventLog({
        abi: [CANON_LICENSED_EVENT],
        data: (log.data ?? '0x') as `0x${string}`,
        topics: (log.topics ?? []) as [`0x${string}`, ...`0x${string}`[]],
      });
      if (decoded.eventName !== 'CanonLicensed') continue;
      if (decoded.args.submissionId !== opts.submissionId) continue;
      if (decoded.args.licensee.toLowerCase() !== licensee) continue;
      return true;
    } catch {
      // Not a CanonLicensed log.
    }
  }
  return false;
}
