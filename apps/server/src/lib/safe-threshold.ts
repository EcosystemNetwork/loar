/**
 * Safe admin threshold. A lone owner of an N-of-M Safe (`threshold > 1`) is
 * not a full universe admin — that requires the Safe itself (or a 1-of-N).
 */
export function safeThresholdAllowsEoaAdmin(threshold: bigint | number): boolean {
  const value = typeof threshold === 'bigint' ? threshold : BigInt(threshold);
  return value === 1n;
}

export function safeCallerMayAdmin(params: {
  caller: string;
  safeAddress: string;
  owners: string[];
  threshold: bigint | number;
}): boolean {
  const caller = params.caller.toLowerCase();
  const safe = params.safeAddress.toLowerCase();
  // The Safe contract acting as itself is the multisig, not a lone signer.
  if (caller === safe) return true;
  if (!safeThresholdAllowsEoaAdmin(params.threshold)) return false;
  return params.owners.some((o) => o.toLowerCase() === caller);
}
