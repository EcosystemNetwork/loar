import { formatEther } from 'viem';

/** Gas units budget for UniverseManager.createUniverse (fun mode). */
export const FUN_UNIVERSE_GAS_UNITS = 500_000n;
/** Gas units budget for createUniverseWithToken (universe + token + pool). */
export const MONETIZE_UNIVERSE_GAS_UNITS = 1_500_000n;

/**
 * Hard ceiling for the client-side balance check. A flat 0.005 ETH buffer
 * priced at the mainnet ETH/USD rate rendered as ~$8 on Sepolia even when
 * the mint fee was 0. Real Sepolia gas for this call is a fraction of that;
 * never ask the UI to reserve more than 0.02 ETH.
 */
export const MAX_GAS_BUDGET_WEI = 20_000_000_000_000_000n;

/** Used when the fee oracle hasn't loaded. 2 gwei is ample for current Sepolia. */
export const FALLBACK_MAX_FEE_PER_GAS = 2_000_000_000n;

export const SEPOLIA_CHAIN_ID = 11155111;

export function isTestnetChainId(chainId: number | undefined): boolean {
  return chainId === SEPOLIA_CHAIN_ID;
}

/** gas units × maxFeePerGas, plus 20% headroom, capped at MAX_GAS_BUDGET_WEI. */
export function gasBudgetWei(gasUnits: bigint, maxFeePerGas: bigint): bigint {
  if (gasUnits <= 0n || maxFeePerGas <= 0n) return 0n;
  const withHeadroom = (gasUnits * maxFeePerGas * 12n) / 10n;
  return withHeadroom > MAX_GAS_BUDGET_WEI ? MAX_GAS_BUDGET_WEI : withHeadroom;
}

export function formatGasEth(wei: bigint): string {
  const eth = Number(formatEther(wei));
  if (!Number.isFinite(eth) || eth === 0) return '0 ETH';
  if (eth < 0.0001) return `${eth.toFixed(6)} ETH`;
  if (eth < 1) return `${eth.toFixed(4)} ETH`;
  return `${eth.toFixed(3)} ETH`;
}
