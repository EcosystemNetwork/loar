// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Minimal PoolManager double that returns a configured swap delta
///         and settles / pays ERC20s so LoarSwapRouter can be unit-tested
///         without a live Uniswap v4 pool.
contract MockPartialFillManager {
    int128 public amount0;
    int128 public amount1;

    Currency private _synced;
    uint256 private _syncedBalance;

    function setDelta(int128 _amount0, int128 _amount1) external {
        amount0 = _amount0;
        amount1 = _amount1;
    }

    function unlock(bytes calldata data) external returns (bytes memory) {
        return IUnlockCallback(msg.sender).unlockCallback(data);
    }

    function swap(PoolKey memory, SwapParams memory, bytes calldata)
        external
        view
        returns (BalanceDelta)
    {
        return toBalanceDelta(amount0, amount1);
    }

    function sync(Currency currency) external {
        _synced = currency;
        address token = Currency.unwrap(currency);
        _syncedBalance =
            token == address(0) ? address(this).balance : IERC20(token).balanceOf(address(this));
    }

    function settle() external payable returns (uint256 paid) {
        address token = Currency.unwrap(_synced);
        if (token == address(0)) {
            paid = msg.value;
        } else {
            paid = IERC20(token).balanceOf(address(this)) - _syncedBalance;
        }
    }

    function take(Currency currency, address to, uint256 amount) external {
        IERC20(Currency.unwrap(currency)).transfer(to, amount);
    }
}
