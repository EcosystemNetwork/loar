/**
 * TokenSwapWidget — In-app token swap interface for universe tokens.
 *
 * Supports three modes:
 * - compact: small button for sidebars
 * - card: medium card with price + quick buy
 * - full: complete buy/sell interface with amount input and price estimate
 *
 * Automatically detects whether the token is in bonding curve phase or LP pool phase.
 */
import { useState, useMemo } from 'react';
import { useTokenPool, getSwapUrl } from '@/hooks/useTokenSwap';
import {
  usePoolData,
  useSwapHistory,
  ethPricePerToken,
  formatTokenAmount,
  computeAmountOut,
} from '@/hooks/useTokens';
import {
  useCurveState,
  useCurveProgress,
  useBondingCurveActions,
  usePreviewBuy,
} from '@/hooks/useBondingCurve';
import { useSwapExecution } from '@/hooks/useSwapExecution';
import { useChainId, useBalance } from 'wagmi';
import { useWalletAccount as useAccount } from '@/hooks/useWalletAccount';
import { formatEther, parseUnits, type Address } from 'viem';
import {
  ArrowUpDown,
  ExternalLink,
  Loader2,
  TrendingUp,
  Zap,
  Flame,
  Lock,
  Info,
  CheckCircle2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Link } from '@tanstack/react-router';
import { openExternal } from '@/utils/open-external';
import { Price } from '@/components/Price';

interface TokenSwapWidgetProps {
  universeAddress: string;
  bondingCurveAddress?: string;
  compact?: boolean;
  mode?: 'compact' | 'card' | 'full';
}

export function TokenSwapWidget({
  universeAddress,
  bondingCurveAddress,
  compact = false,
  mode: modeProp,
}: TokenSwapWidgetProps) {
  const chainId = useChainId();
  const { address } = useAccount();
  const { data: ethBalance } = useBalance({ address });
  const { data: pool, isLoading, isError } = useTokenPool(universeAddress);
  const { data: poolData } = usePoolData(pool?.poolId);
  // One swap snapshot is enough to read latest sqrtPriceX96 + liquidity for
  // the on-chain quote simulation.
  const { data: latestSwaps } = useSwapHistory(pool?.poolId, 1);
  const [buyAmount, setBuyAmount] = useState('');
  const [showLpInfo, setShowLpInfo] = useState(false);

  // Bonding curve state
  const curveAddr = bondingCurveAddress as Address | undefined;
  const { state: curveState } = useCurveState(curveAddr);
  const { progress } = useCurveProgress(curveAddr);
  const { tokensOut: previewTokens } = usePreviewBuy(curveAddr, buyAmount);
  const {
    buy,
    status: curveStatus,
    error: curveError,
    reset: curveReset,
  } = useBondingCurveActions(curveAddr);

  // Native LP swap execution (post-graduation).
  const {
    executeSwap,
    status: swapStatus,
    error: swapError,
    isNativeSwapAvailable,
    reset: swapReset,
  } = useSwapExecution();

  const isInBondingPhase = !!curveAddr && curveState != null && !curveState.graduated;

  // Which side of the v4 pool holds the universe token. Defaults to currency0
  // until the pool indexer catches up.
  const tokenIsCurrency0 = useMemo(() => {
    if (!poolData || !pool) return true;
    return poolData.currency0.toLowerCase() === pool.tokenAddress.toLowerCase();
  }, [poolData, pool]);

  const latestSqrtPriceX96 = latestSwaps?.[0]?.sqrtPriceX96 ?? poolData?.sqrtPriceX96 ?? null;
  const latestLiquidity = latestSwaps?.[0]?.liquidity ?? null;

  const mode = modeProp ?? (compact ? 'compact' : 'card');

  // Calculate current ETH-per-token price — bonding curve or LP pool. The
  // pool helper handles currency0/currency1 ordering so we always quote in
  // ETH per token and return null for untraded pools.
  const currentPrice = isInBondingPhase
    ? curveState && curveState.currentPrice > 0n
      ? Number(formatEther(curveState.currentPrice))
      : null
    : poolData && pool
      ? ethPricePerToken(poolData, pool.tokenAddress)
      : null;

  // Real expected output in wei for LP swaps via single-tick simulation.
  const lpExpectedOutWei = useMemo(() => {
    if (isInBondingPhase) return null;
    if (!buyAmount || isNaN(Number(buyAmount)) || Number(buyAmount) <= 0) return null;
    if (!latestSqrtPriceX96 || !latestLiquidity) return null;
    let amountInWei: bigint;
    try {
      amountInWei = parseUnits(Number(buyAmount).toFixed(18), 18);
    } catch {
      return null;
    }
    // Buy direction: input is WETH → zeroForOne when WETH is currency0
    // (i.e. token is currency1, so tokenIsCurrency0 = false).
    const zeroForOne = !tokenIsCurrency0;
    return computeAmountOut({
      sqrtPriceX96: latestSqrtPriceX96,
      liquidity: latestLiquidity,
      amountInWei,
      zeroForOne,
    });
  }, [isInBondingPhase, buyAmount, tokenIsCurrency0, latestSqrtPriceX96, latestLiquidity]);

  const estimatedTokens = useMemo(() => {
    if (isInBondingPhase) {
      return previewTokens > 0n ? Number(formatEther(previewTokens)) : null;
    }
    if (lpExpectedOutWei == null) return null;
    return Number(formatEther(lpExpectedOutWei));
  }, [isInBondingPhase, previewTokens, lpExpectedOutWei]);

  // Single entry point for LP swap (quick buttons + form Buy). Uses the live
  // simulation result above for slippage protection. Falls back to opening
  // Uniswap only when no router is deployed for this chain.
  const lpBuy = async (ethAmount: string) => {
    if (!pool || !poolData) return;
    swapReset();
    if (!isNativeSwapAvailable) {
      const url = `${getSwapUrl(pool.tokenAddress, chainId)}&exactAmount=${ethAmount}&exactField=input`;
      openExternal(url);
      return;
    }
    // Recompute expected-out for the requested amount (quick buttons may pass
    // a different value than the form input).
    let expectedOut: bigint | undefined = undefined;
    try {
      const amountInWei = parseUnits(Number(ethAmount).toFixed(18), 18);
      const out = computeAmountOut({
        sqrtPriceX96: latestSqrtPriceX96,
        liquidity: latestLiquidity,
        amountInWei,
        zeroForOne: !tokenIsCurrency0,
      });
      if (out && out > 0n) expectedOut = out;
    } catch {
      // fall through with undefined → executeSwap will refuse with a clear error
    }
    await executeSwap({
      tokenAddress: pool.tokenAddress,
      tokenSymbol: pool.tokenSymbol,
      poolKey: {
        currency0: poolData.currency0 as Address,
        currency1: poolData.currency1 as Address,
        fee: poolData.fee,
        tickSpacing: poolData.tickSpacing,
        hooks: poolData.hooks as Address,
      },
      mode: 'buy',
      amount: ethAmount,
      slippageBps: 100, // 1% default for embedded widget
      expectedOutWei: expectedOut,
    });
  };

  const lpBusy =
    swapStatus === 'confirming' ||
    swapStatus === 'pending' ||
    swapStatus === 'approving' ||
    swapStatus === 'approval-pending';

  const curveBusy = curveStatus === 'confirming';

  if (isLoading) {
    return mode === 'compact' ? null : (
      <div className="flex items-center justify-center py-3 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin mr-1" />
        Loading pool...
      </div>
    );
  }

  if (!pool || isError) return null;

  const progressPct = progress ? Number(progress.percentBps) / 100 : 0;

  // ─── Compact mode ────────────────────────────────────────────────────
  if (mode === 'compact') {
    return (
      <div className="flex gap-1.5">
        <Link to="/tokens/$address" params={{ address: pool.tokenAddress }} className="flex-1">
          <Button
            variant="outline"
            size="sm"
            className="w-full h-8 text-xs gap-1.5 border-violet-200 dark:border-violet-700 hover:bg-violet-100 dark:hover:bg-violet-900/50 text-violet-700 dark:text-violet-300"
          >
            <TrendingUp className="h-3 w-3" />${pool.tokenSymbol}
            {isInBondingPhase && (
              <Badge
                variant="outline"
                className="text-[8px] h-4 px-1 border-orange-400 text-orange-500"
              >
                CURVE
              </Badge>
            )}
            {currentPrice && (
              <span className="font-mono text-[10px] opacity-70">
                {currentPrice < 0.001 ? currentPrice.toExponential(1) : currentPrice.toFixed(4)}
              </span>
            )}
          </Button>
        </Link>
        <Link to="/tokens/$address" params={{ address: pool.tokenAddress }}>
          <Button
            variant="outline"
            size="sm"
            className="h-8 w-8 p-0 border-green-200 dark:border-green-700 hover:bg-green-100 dark:hover:bg-green-900/50 text-green-700 dark:text-green-300"
          >
            <ArrowUpDown className="h-3 w-3" />
          </Button>
        </Link>
      </div>
    );
  }

  // ─── Card mode ───────────────────────────────────────────────────────
  if (mode === 'card') {
    return (
      <div className="bg-gradient-to-br from-violet-50 to-violet-100 dark:from-violet-950/20 dark:to-violet-900/20 border border-violet-200 dark:border-violet-800 rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {isInBondingPhase ? (
              <Flame className="h-4 w-4 text-orange-500" />
            ) : (
              <ArrowUpDown className="h-4 w-4 text-violet-600 dark:text-violet-400" />
            )}
            <span className="text-sm font-medium text-violet-700 dark:text-violet-300">
              ${pool.tokenSymbol}
            </span>
            {isInBondingPhase && (
              <Badge
                variant="outline"
                className="text-[9px] h-4 px-1.5 border-orange-400 text-orange-500"
              >
                Bonding Curve
              </Badge>
            )}
          </div>
          {currentPrice && (
            <span className="font-mono text-xs text-violet-800 dark:text-violet-200">
              {currentPrice < 0.001 ? currentPrice.toExponential(3) : currentPrice.toFixed(6)} ETH
            </span>
          )}
        </div>

        {/* Bonding curve progress bar */}
        {isInBondingPhase && progress && (
          <div className="space-y-1">
            <div className="flex justify-between text-[10px] text-muted-foreground">
              <span>
                <Price wei={progress.raised} hideChain /> raised
              </span>
              <span>{progressPct.toFixed(1)}%</span>
            </div>
            <div className="h-2 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-orange-400 to-orange-600 rounded-full transition-all duration-500"
                style={{ width: `${Math.min(progressPct, 100)}%` }}
              />
            </div>
            <p className="text-[9px] text-center text-muted-foreground">
              Graduates to LP at <Price wei={progress.target} hideChain />
            </p>
          </div>
        )}

        {/* Quick buy amounts */}
        <div className="grid grid-cols-4 gap-1.5">
          {['0.01', '0.05', '0.1', '0.5'].map((val) => (
            <Button
              key={val}
              variant="outline"
              size="sm"
              className="text-[10px] h-7 border-violet-200 dark:border-violet-700"
              disabled={isInBondingPhase ? curveBusy : lpBusy}
              onClick={() => {
                if (isInBondingPhase) {
                  buy(val);
                } else {
                  void lpBuy(val);
                }
              }}
            >
              <Price eth={parseFloat(val)} hideChain />
            </Button>
          ))}
        </div>

        {/* Tx feedback for in-app LP swaps */}
        {!isInBondingPhase && lpBusy && (
          <div className="flex items-center gap-1.5 text-[10px] text-blue-600 dark:text-blue-400">
            <Loader2 className="h-3 w-3 animate-spin" />
            {swapStatus === 'approving'
              ? 'Approve in wallet…'
              : swapStatus === 'approval-pending'
                ? 'Waiting for approval…'
                : swapStatus === 'confirming'
                  ? 'Confirm in wallet…'
                  : 'Transaction pending…'}
          </div>
        )}
        {!isInBondingPhase && swapStatus === 'success' && (
          <div className="flex items-center gap-1.5 text-[10px] text-green-600 dark:text-green-400">
            <CheckCircle2 className="h-3 w-3" />
            Swap confirmed
          </div>
        )}
        {!isInBondingPhase && swapError && <p className="text-[10px] text-red-500">{swapError}</p>}

        <div className="flex gap-2">
          <Link to="/tokens/$address" params={{ address: pool.tokenAddress }} className="flex-1">
            <Button variant="outline" size="sm" className="w-full text-xs">
              <TrendingUp className="h-3 w-3 mr-1" />
              Chart
            </Button>
          </Link>
          <Button
            className="flex-1 bg-violet-600 hover:bg-violet-500 text-white text-xs"
            size="sm"
            disabled={isInBondingPhase ? curveBusy : lpBusy}
            onClick={() => (isInBondingPhase ? buy('0.05') : void lpBuy('0.05'))}
          >
            {(isInBondingPhase ? curveBusy : lpBusy) ? (
              <Loader2 className="h-3 w-3 mr-1 animate-spin" />
            ) : (
              <ArrowUpDown className="h-3 w-3 mr-1" />
            )}
            {isInBondingPhase ? 'Buy' : 'Swap'}
          </Button>
        </div>

        <div className="text-center">
          <button
            type="button"
            onClick={() => !isInBondingPhase && setShowLpInfo(!showLpInfo)}
            className="inline-flex items-center justify-center gap-1.5 text-[10px] text-violet-600 dark:text-violet-400 hover:text-violet-700 dark:hover:text-violet-300 transition-colors"
          >
            {isInBondingPhase ? (
              <>
                <Zap className="h-2.5 w-2.5" />
                Anti-whale: max 2% per tx
              </>
            ) : (
              <>
                <Lock className="h-2.5 w-2.5" />
                LP locked forever
                <Info className="h-2.5 w-2.5 opacity-60" />
              </>
            )}
          </button>
          {showLpInfo && !isInBondingPhase && (
            <div className="mt-2 p-2.5 bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 rounded-lg text-[10px] text-left text-violet-700 dark:text-violet-300 space-y-1">
              <p className="font-medium">What does "LP locked forever" mean?</p>
              <p>
                Liquidity pool tokens are permanently locked at the protocol level. The creator
                cannot withdraw liquidity or "rug pull" the pool. Only swap fee rewards can be
                claimed by the reward admin.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ─── Full mode ───────────────────────────────────────────────────────
  return (
    <div className="bg-gradient-to-br from-violet-50 to-violet-100 dark:from-violet-950/20 dark:to-violet-900/20 border border-violet-200 dark:border-violet-800 rounded-xl p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {isInBondingPhase ? (
            <Flame className="h-5 w-5 text-orange-500" />
          ) : (
            <ArrowUpDown className="h-5 w-5 text-violet-600 dark:text-violet-400" />
          )}
          <span className="font-semibold text-violet-700 dark:text-violet-300">
            Buy ${pool.tokenSymbol}
          </span>
          {isInBondingPhase && (
            <Badge variant="outline" className="text-[9px] border-orange-400 text-orange-500">
              Bonding Curve
            </Badge>
          )}
        </div>
        <Link to="/tokens/$address" params={{ address: pool.tokenAddress }}>
          <Badge variant="outline" className="text-[10px] cursor-pointer hover:bg-violet-200/50">
            Full Chart
          </Badge>
        </Link>
      </div>

      {/* Bonding curve progress */}
      {isInBondingPhase && progress && (
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">Progress to LP</span>
            <span className="font-mono font-medium">{progressPct.toFixed(1)}%</span>
          </div>
          <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-orange-400 via-orange-500 to-green-500 rounded-full transition-all duration-500"
              style={{ width: `${Math.min(progressPct, 100)}%` }}
            />
          </div>
          <div className="flex justify-between text-[10px] text-muted-foreground">
            <span>
              <Price wei={progress.raised} hideChain /> raised
            </span>
            <span>
              <Price wei={progress.target} hideChain /> target
            </span>
          </div>
        </div>
      )}

      {currentPrice && (
        <div className="text-center py-2">
          <p className="text-xs text-muted-foreground">Current Price</p>
          <p className="text-xl font-bold font-mono">
            {currentPrice < 0.001 ? currentPrice.toExponential(3) : currentPrice.toFixed(6)}
          </p>
          <p className="text-xs text-muted-foreground">ETH per ${pool.tokenSymbol}</p>
        </div>
      )}

      {/* Amount Input */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>Amount (ETH)</span>
          {ethBalance && (
            <button
              onClick={() => setBuyAmount(ethBalance.formatted)}
              className="hover:text-foreground"
            >
              Balance: <Price wei={ethBalance.value} hideChain />
            </button>
          )}
        </div>
        <Input
          type="number"
          placeholder="0.0"
          value={buyAmount}
          onChange={(e) => setBuyAmount(e.target.value)}
          className="h-10 font-mono"
        />
      </div>

      {estimatedTokens && estimatedTokens > 0 && (
        <div className="p-2 bg-white/50 dark:bg-black/20 rounded text-center">
          <p className="text-xs text-muted-foreground">You receive (est.)</p>
          <p className="font-bold font-mono text-sm">
            {formatTokenAmount(String(parseUnits(estimatedTokens.toFixed(18), 18)))} $
            {pool.tokenSymbol}
          </p>
        </div>
      )}

      {/* Quick amounts */}
      <div className="grid grid-cols-4 gap-1.5">
        {['0.01', '0.05', '0.1', '0.5'].map((val) => (
          <Button
            key={val}
            variant="outline"
            size="sm"
            className="text-xs h-8"
            onClick={() => setBuyAmount(val)}
          >
            {val}
          </Button>
        ))}
      </div>

      {curveError && <p className="text-xs text-red-500 text-center">{curveError}</p>}
      {!isInBondingPhase && swapError && (
        <p className="text-xs text-red-500 text-center">{swapError}</p>
      )}
      {!isInBondingPhase && lpBusy && (
        <div className="flex items-center justify-center gap-1.5 text-[11px] text-blue-600 dark:text-blue-400">
          <Loader2 className="h-3 w-3 animate-spin" />
          {swapStatus === 'approving'
            ? 'Approve in wallet…'
            : swapStatus === 'approval-pending'
              ? 'Waiting for approval…'
              : swapStatus === 'confirming'
                ? 'Confirm in wallet…'
                : 'Transaction pending…'}
        </div>
      )}
      {!isInBondingPhase && swapStatus === 'success' && (
        <div className="flex items-center justify-center gap-1.5 text-[11px] text-green-600 dark:text-green-400">
          <CheckCircle2 className="h-3 w-3" />
          Swap confirmed
        </div>
      )}

      <Button
        className="w-full h-11 bg-green-600 hover:bg-green-500 text-white font-bold"
        onClick={() => {
          if (isInBondingPhase) {
            buy(buyAmount);
          } else {
            void lpBuy(buyAmount);
          }
        }}
        disabled={
          !buyAmount ||
          Number(buyAmount) <= 0 ||
          (isInBondingPhase ? curveBusy : lpBusy) ||
          // Native LP swap requires a fresh pool snapshot to enforce slippage.
          (!isInBondingPhase && isNativeSwapAvailable && lpExpectedOutWei === null)
        }
      >
        {(isInBondingPhase ? curveBusy : lpBusy) ? (
          <Loader2 className="h-4 w-4 animate-spin mr-2" />
        ) : (
          <ArrowUpDown className="h-4 w-4 mr-2" />
        )}
        {isInBondingPhase
          ? `Buy $${pool.tokenSymbol}`
          : isNativeSwapAvailable
            ? `Buy $${pool.tokenSymbol}`
            : `Buy $${pool.tokenSymbol} on Uniswap`}
        {!isInBondingPhase && !isNativeSwapAvailable && (
          <ExternalLink className="h-3 w-3 ml-2 opacity-50" />
        )}
      </Button>

      <div className="text-center">
        <button
          type="button"
          onClick={() => !isInBondingPhase && setShowLpInfo(!showLpInfo)}
          className="inline-flex items-center justify-center gap-1.5 text-[10px] text-muted-foreground hover:text-foreground transition-colors"
        >
          {isInBondingPhase ? (
            'Bonding curve — price rises with each buy — max 2% per tx — no rugs'
          ) : (
            <>
              <Lock className="h-2.5 w-2.5" />
              Swaps on Uniswap v4 — LP locked forever — No rugs
              <Info className="h-2.5 w-2.5 opacity-60" />
            </>
          )}
        </button>
        {showLpInfo && !isInBondingPhase && (
          <div className="mt-2 p-3 bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800 rounded-lg text-xs text-left text-violet-700 dark:text-violet-300 space-y-1.5">
            <p className="font-semibold flex items-center gap-1.5">
              <Lock className="h-3 w-3" />
              Permanent LP Lock
            </p>
            <p>
              Liquidity pool tokens are permanently locked at the protocol level. The creator cannot
              withdraw liquidity or perform a "rug pull."
            </p>
            <p>
              Only accumulated swap fee rewards can be claimed by the designated reward admin. The
              underlying liquidity is irreversibly locked.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
