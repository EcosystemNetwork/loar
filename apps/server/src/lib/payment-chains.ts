/**
 * Chains that may credit a paid product (credits, entitlements, treasury).
 *
 * Sepolia ETH is free. Accepting it on a deployment that also grants
 * production balances turns a testnet transfer into a real entitlement.
 * Production defaults to mainnet. Testnet deploys opt in with
 * PAYMENT_ALLOW_SEPOLIA=true or an explicit PAYMENT_CHAIN_IDS list.
 */
import { mainnet, sepolia } from 'viem/chains';

export function allowedPaymentChainIds(): Set<number> {
  const raw = process.env.PAYMENT_CHAIN_IDS?.trim();
  if (raw) {
    const ids = raw
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) {
      throw new Error('PAYMENT_CHAIN_IDS is set but contains no chain ids');
    }
    return new Set(ids);
  }
  if (process.env.NODE_ENV === 'production' && process.env.PAYMENT_ALLOW_SEPOLIA !== 'true') {
    return new Set([mainnet.id]);
  }
  return new Set([mainnet.id, sepolia.id]);
}

/**
 * Resolve the chain a payment receipt must be read from.
 * An omitted chain id stays on Sepolia only while Sepolia is an accepted
 * payment chain (local and explicit testnet deploys). Production, which
 * accepts mainnet only, requires the caller to pass chain id 1.
 */
export function resolvePaymentChainId(chainId?: number): number {
  const allowed = allowedPaymentChainIds();
  const only = allowed.size === 1 ? [...allowed][0] : undefined;
  const resolved =
    chainId === undefined ? (only ?? (allowed.has(sepolia.id) ? sepolia.id : undefined)) : chainId;
  if (resolved === undefined || !allowed.has(resolved)) {
    throw new Error(
      `Chain ${chainId ?? 'unset'} is not accepted for payment. Accepted: ${[...allowed].join(', ')}.`
    );
  }
  return resolved;
}

/**
 * Firestore document ids are case-sensitive. A 32-byte tx hash is not:
 * `0xAb` and `0xab` are the same payment. Lowercase hashes before they
 * become dedup keys. Non-hash refs (Stripe payment intent ids) are unchanged.
 */
export function canonicalOnchainRef(ref: string): string {
  return /^0x[0-9a-fA-F]{64}$/.test(ref) ? ref.toLowerCase() : ref;
}
