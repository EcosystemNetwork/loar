// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LoarSwapRouter} from "../src/LoarSwapRouter.sol";
import {MockLoarToken} from "./mocks/MockLoarToken.sol";
import {MockPartialFillManager} from "./mocks/MockPartialFillManager.sol";

contract LoarSwapRouterTest is Test {
    LoarSwapRouter internal router;
    MockPartialFillManager internal manager;
    MockLoarToken internal token0;
    MockLoarToken internal token1;
    PoolKey internal key;

    address internal user = makeAddr("user");
    address internal donor = makeAddr("donor");

    uint128 internal constant AMOUNT_IN = 100 ether;
    uint128 internal constant PARTIAL_SPENT = 40 ether;
    uint128 internal constant AMOUNT_OUT = 10 ether;

    function setUp() public {
        manager = new MockPartialFillManager();
        router = new LoarSwapRouter(IPoolManager(address(manager)));

        MockLoarToken a = new MockLoarToken();
        MockLoarToken b = new MockLoarToken();
        if (address(a) < address(b)) {
            token0 = a;
            token1 = b;
        } else {
            token0 = b;
            token1 = a;
        }

        key = PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });

        token0.mint(user, 1_000 ether);
        token1.mint(address(manager), 1_000 ether);

        vm.prank(user);
        token0.approve(address(router), type(uint256).max);
    }

    function _swapExactInput(uint128 amountIn, uint128 minOut) internal returns (uint128) {
        vm.prank(user);
        return router.swapExactInput(key, true, amountIn, minOut, block.timestamp + 60, "");
    }

    function test_swapExactInput_fullFill_doesNotRefund() public {
        manager.setDelta(-int128(AMOUNT_IN), int128(AMOUNT_OUT));

        uint256 userBefore = token0.balanceOf(user);
        uint128 out = _swapExactInput(AMOUNT_IN, AMOUNT_OUT);

        assertEq(out, AMOUNT_OUT);
        assertEq(token0.balanceOf(user), userBefore - AMOUNT_IN);
        assertEq(token1.balanceOf(user), AMOUNT_OUT);
        assertEq(token0.balanceOf(address(router)), 0);
    }

    function test_swapExactInput_partialFill_refundsUnspentErc20() public {
        manager.setDelta(-int128(PARTIAL_SPENT), int128(AMOUNT_OUT));

        uint256 userBefore = token0.balanceOf(user);
        uint128 out = _swapExactInput(AMOUNT_IN, AMOUNT_OUT);

        assertEq(out, AMOUNT_OUT);
        assertEq(token0.balanceOf(user), userBefore - PARTIAL_SPENT);
        assertEq(token1.balanceOf(user), AMOUNT_OUT);
        assertEq(token0.balanceOf(address(router)), 0);
        assertEq(token0.balanceOf(address(manager)), PARTIAL_SPENT);
    }

    function test_swapExactInput_partialFill_doesNotSweepPreExistingBalance() public {
        token0.mint(address(router), 25 ether);
        token0.mint(donor, 7 ether);
        vm.prank(donor);
        token0.transfer(address(router), 7 ether);

        manager.setDelta(-int128(PARTIAL_SPENT), int128(AMOUNT_OUT));

        uint256 userBefore = token0.balanceOf(user);
        _swapExactInput(AMOUNT_IN, AMOUNT_OUT);

        assertEq(token0.balanceOf(user), userBefore - PARTIAL_SPENT);
        assertEq(token0.balanceOf(address(router)), 32 ether);
    }

    function test_swapExactInput_revertsWhenSpentExceedsAmountIn() public {
        // Extra tokens already on the router would otherwise let the pool
        // pull more than this caller supplied.
        token0.mint(address(router), 50 ether);
        manager.setDelta(-int128(uint128(AMOUNT_IN + 10 ether)), int128(AMOUNT_OUT));

        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(
                LoarSwapRouter.ExcessiveInputAmount.selector,
                -int128(uint128(AMOUNT_IN + 10 ether)),
                AMOUNT_IN
            )
        );
        router.swapExactInput(key, true, AMOUNT_IN, AMOUNT_OUT, block.timestamp + 60, "");

        assertEq(token0.balanceOf(address(router)), 50 ether);
    }

    function test_swapExactInput_oneForZero_partialFill_refundsToken1() public {
        token1.mint(user, 1_000 ether);
        token0.mint(address(manager), 1_000 ether);
        vm.prank(user);
        token1.approve(address(router), type(uint256).max);

        manager.setDelta(int128(AMOUNT_OUT), -int128(PARTIAL_SPENT));

        uint256 userBefore = token1.balanceOf(user);
        vm.prank(user);
        uint128 out =
            router.swapExactInput(key, false, AMOUNT_IN, AMOUNT_OUT, block.timestamp + 60, "");

        assertEq(out, AMOUNT_OUT);
        assertEq(token1.balanceOf(user), userBefore - PARTIAL_SPENT);
        // setUp already minted 1000 ether of token0 to the user.
        assertEq(token0.balanceOf(user), 1000 ether + AMOUNT_OUT);
        assertEq(token1.balanceOf(address(router)), 0);
    }

    function _swapExactOutput(uint128 amountOut, uint128 maxIn) internal returns (uint128) {
        vm.prank(user);
        return router.swapExactOutput(key, true, amountOut, maxIn, block.timestamp + 60, "");
    }

    function test_swapExactOutput_fullFill() public {
        manager.setDelta(-int128(AMOUNT_IN), int128(AMOUNT_OUT));

        uint256 userBefore = token0.balanceOf(user);
        uint128 spent = _swapExactOutput(AMOUNT_OUT, AMOUNT_IN);

        assertEq(spent, AMOUNT_IN);
        assertEq(token0.balanceOf(user), userBefore - AMOUNT_IN);
        assertEq(token1.balanceOf(user), AMOUNT_OUT);
        assertEq(token0.balanceOf(address(router)), 0);
    }

    function test_swapExactOutput_partialFill_revertsInsufficientOutput() public {
        uint128 partialOut = 4 ether;
        manager.setDelta(-int128(PARTIAL_SPENT), int128(partialOut));

        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(
                LoarSwapRouter.InsufficientOutputAmount.selector, int128(partialOut), AMOUNT_OUT
            )
        );
        router.swapExactOutput(key, true, AMOUNT_OUT, AMOUNT_IN, block.timestamp + 60, "");
    }

    function test_swapExactOutput_zeroOutput_revertsNoSwapOccurred() public {
        manager.setDelta(-int128(PARTIAL_SPENT), int128(0));

        vm.prank(user);
        vm.expectRevert(LoarSwapRouter.NoSwapOccurred.selector);
        router.swapExactOutput(key, true, AMOUNT_OUT, AMOUNT_IN, block.timestamp + 60, "");
    }

    function test_swapExactOutput_oneForZero_partialFill_revertsInsufficientOutput() public {
        token1.mint(user, 1_000 ether);
        token0.mint(address(manager), 1_000 ether);
        vm.prank(user);
        token1.approve(address(router), type(uint256).max);

        uint128 partialOut = 3 ether;
        manager.setDelta(int128(partialOut), -int128(PARTIAL_SPENT));

        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(
                LoarSwapRouter.InsufficientOutputAmount.selector, int128(partialOut), AMOUNT_OUT
            )
        );
        router.swapExactOutput(key, false, AMOUNT_OUT, AMOUNT_IN, block.timestamp + 60, "");
    }
}
