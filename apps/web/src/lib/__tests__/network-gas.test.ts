import { describe, expect, it } from 'vitest';
import {
  FALLBACK_MAX_FEE_PER_GAS,
  FUN_UNIVERSE_GAS_UNITS,
  MAX_GAS_BUDGET_WEI,
  formatGasEth,
  gasBudgetWei,
} from '../network-gas';

describe('gasBudgetWei', () => {
  it('prices a fun-mode create at the fallback fee far below the old 0.005 ETH buffer', () => {
    const budget = gasBudgetWei(FUN_UNIVERSE_GAS_UNITS, FALLBACK_MAX_FEE_PER_GAS);
    // 500_000 × 2 gwei × 1.2 = 0.0012 ETH. The old UI reserved 0.005 ETH and
    // multiplied by the mainnet ETH price (~$1,600), which is the ~$8.33 figure.
    expect(budget).toBe(1_200_000_000_000_000n);
    expect(budget < 5_000_000_000_000_000n).toBe(true);
  });

  it('caps a runaway fee quote', () => {
    const budget = gasBudgetWei(FUN_UNIVERSE_GAS_UNITS, 1_000_000_000_000n); // 1000 gwei
    expect(budget).toBe(MAX_GAS_BUDGET_WEI);
  });

  it('formats testnet amounts as ETH, not dollars', () => {
    expect(formatGasEth(1_200_000_000_000_000n)).toBe('0.0012 ETH');
    expect(formatGasEth(0n)).toBe('0 ETH');
  });
});
