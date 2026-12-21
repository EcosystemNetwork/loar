// SPDX-License-Identifier: MIT
// pragma widened: this test deploys Uniswap v4 PoolManager (solc 0.8.26).
// LoarSwapRouter is compiled separately at 0.8.30 and deployed via vm.deployCode
// so the two pragma pins never meet in one compilation unit.
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Deployers} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

interface ILoarSwapRouter {
    function swapExactInput(
        PoolKey calldata key,
        bool zeroForOne,
        uint128 amountIn,
        uint128 amountOutMinimum,
        uint256 deadline,
        bytes calldata hookData
    ) external payable returns (uint128 amountOut);

    function approveToken(address token) external;
}

contract LoarSwapRouterPartialFillTest is Test, Deployers {
    ILoarSwapRouter router;
    address victim = makeAddr("victim");

    function setUp() public {
        deployFreshManagerAndRouters();
        router = ILoarSwapRouter(
            deployCode("LoarSwapRouter.sol:LoarSwapRouter", abi.encode(address(manager)))
        );
        (currency0, currency1) = deployMintAndApprove2Currencies();

        key = PoolKey(currency0, currency1, 3000, 60, IHooks(address(0)));
        manager.initialize(key, SQRT_PRICE_1_1);

        MockERC20(Currency.unwrap(currency0))
            .approve(address(modifyLiquidityRouter), type(uint256).max);
        MockERC20(Currency.unwrap(currency1))
            .approve(address(modifyLiquidityRouter), type(uint256).max);
        modifyLiquidityRouter.modifyLiquidity(
            key,
            ModifyLiquidityParams({tickLower: -60, tickUpper: 60, liquidityDelta: 1e18, salt: 0}),
            ZERO_BYTES
        );

        MockERC20(Currency.unwrap(currency0)).mint(victim, 1_000 ether);
        vm.prank(victim);
        IERC20(Currency.unwrap(currency0)).approve(address(router), type(uint256).max);

        router.approveToken(Currency.unwrap(currency0));
        router.approveToken(Currency.unwrap(currency1));
    }

    function test_partialExactInputRefundsUnspentErc20() public {
        uint256 amountIn = 1_000 ether;
        uint256 victimBefore = IERC20(Currency.unwrap(currency0)).balanceOf(victim);

        vm.prank(victim);
        uint128 amountOut =
            router.swapExactInput(key, true, uint128(amountIn), 0, block.timestamp + 60, "");

        uint256 victimAfter = IERC20(Currency.unwrap(currency0)).balanceOf(victim);
        uint256 spent = victimBefore - victimAfter;
        uint256 stuck = IERC20(Currency.unwrap(currency0)).balanceOf(address(router));

        assertGt(amountOut, 0);
        assertLt(spent, amountIn);
        assertEq(stuck, 0);
    }

    function test_fullExactInputLeavesNoResidual() public {
        uint256 amountIn = 0.001 ether;
        uint256 victimBefore = IERC20(Currency.unwrap(currency0)).balanceOf(victim);

        vm.prank(victim);
        uint128 amountOut =
            router.swapExactInput(key, true, uint128(amountIn), 0, block.timestamp + 60, "");

        uint256 spent = victimBefore - IERC20(Currency.unwrap(currency0)).balanceOf(victim);
        assertGt(amountOut, 0);
        assertEq(spent, amountIn);
        assertEq(IERC20(Currency.unwrap(currency0)).balanceOf(address(router)), 0);
    }

    function test_preexistingDonationIsNotSweptToCaller() public {
        MockERC20(Currency.unwrap(currency0)).mint(address(router), 5 ether);

        vm.prank(victim);
        router.swapExactInput(key, true, uint128(0.001 ether), 0, block.timestamp + 60, "");

        assertEq(IERC20(Currency.unwrap(currency0)).balanceOf(address(router)), 5 ether);
    }
}
