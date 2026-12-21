// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Math} from "@openzeppelin/utils/math/Math.sol";
import {IUniverseManager} from "../interfaces/IUniverseManager.sol";

/// @notice Pool opening price and LP range for a bonding-curve graduation,
///         derived on-chain from the amounts actually graduated. The creator's
///         stored tick/range is never used: an inflated opening price paired
///         all raised WETH with a sliver of tokens, which pre-bought tokens
///         could then drain.
/// @dev Ticks are in the "LOAR is token0" orientation used by LoarHook and the
///      LP locker, which negate them when LOAR sorts as token1. Both the
///      universe token and WETH have 18 decimals, so raw amounts give the price.
library GraduationPricing {
    error InvalidGraduationAmounts();
    error GraduationPriceOutOfRange();
    error InvalidTickSpacing();

    /// @return tick Tick at price = ethAmount / tokenAmount (WETH per LOAR).
    function canonicalTick(uint256 ethAmount, uint256 tokenAmount)
        internal
        pure
        returns (int24 tick)
    {
        if (ethAmount == 0 || tokenAmount == 0) revert InvalidGraduationAmounts();
        // sqrtPriceX96 = sqrt(eth / token) * 2^96 = sqrt(eth * 2^192 / token).
        uint256 ratioX192 = FullMath.mulDiv(ethAmount, 1 << 192, tokenAmount);
        uint256 sqrtPriceX96 = Math.sqrt(ratioX192);
        if (sqrtPriceX96 < TickMath.MIN_SQRT_PRICE || sqrtPriceX96 >= TickMath.MAX_SQRT_PRICE) {
            revert GraduationPriceOutOfRange();
        }
        tick = TickMath.getTickAtSqrtPrice(uint160(sqrtPriceX96));
    }

    /// @return Largest usable tick for `tickSpacing`; the full range is [-bound, bound].
    function fullRangeBound(int24 tickSpacing) internal pure returns (int24) {
        if (!isValidTickSpacing(tickSpacing)) revert InvalidTickSpacing();
        return (TickMath.MAX_TICK / tickSpacing) * tickSpacing;
    }

    function isValidTickSpacing(int24 tickSpacing) internal pure returns (bool) {
        return tickSpacing >= TickMath.MIN_TICK_SPACING && tickSpacing <= TickMath.MAX_TICK_SPACING;
    }

    /// @return startTick Opening tick for the pool.
    /// @return bound Full-range bound; the single LP position is [-bound, bound].
    function graduationRange(uint256 ethAmount, uint256 tokenAmount, int24 tickSpacing)
        internal
        pure
        returns (int24 startTick, int24 bound)
    {
        bound = fullRangeBound(tickSpacing);
        startTick = canonicalTick(ethAmount, tokenAmount);
        // The locker requires the position to strictly contain the start tick.
        if (startTick <= -bound || startTick >= bound) revert GraduationPriceOutOfRange();
    }

    /// @notice Overwrite a stored graduation config's opening tick and LP
    ///         range with values derived from the graduated amounts: one
    ///         full-range position at the fair price.
    /// @dev External (linked library) so the tick math and array writes are
    ///      not inlined into UniverseManager, which sits at the EIP-170 limit.
    function applyGraduationPricing(
        IUniverseManager.DeploymentConfig storage config,
        uint256 ethAmount,
        uint256 tokenAmount
    ) external {
        (int24 startTick, int24 bound) = graduationRange(
            ethAmount, tokenAmount, config.poolConfig.tickSpacing
        );
        config.poolConfig.tickIfToken0IsLoar = startTick;

        IUniverseManager.LockerConfig storage locker = config.lockerConfig;
        delete locker.tickLower;
        delete locker.tickUpper;
        delete locker.positionBps;
        locker.tickLower.push(-bound);
        locker.tickUpper.push(bound);
        locker.positionBps.push(10_000);
    }
}
