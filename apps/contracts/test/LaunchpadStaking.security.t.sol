// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/proxy/ERC1967/ERC1967Proxy.sol";
import {LaunchpadStaking} from "../src/revenue/LaunchpadStaking.sol";
import {MockLoarToken} from "./mocks/MockLoarToken.sol";

contract LaunchpadStakingSecurityTest is Test {
    LaunchpadStaking staking;
    MockLoarToken loar;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");

    function setUp() public {
        loar = new MockLoarToken();
        vm.startPrank(owner);
        LaunchpadStaking impl = new LaunchpadStaking();
        staking = LaunchpadStaking(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(LaunchpadStaking.initialize, (address(loar), owner, owner))
                )
            )
        );
        vm.stopPrank();
        loar.mint(alice, 2_000_000e18);
        vm.prank(alice);
        loar.approve(address(staking), type(uint256).max);
    }

    function test_agedSeedTopUpCannotBypassMinLock() public {
        vm.prank(alice);
        staking.stake(1);

        vm.warp(block.timestamp + 30 days);

        vm.prank(alice);
        staking.stake(1_000_000e18);

        (, uint256 stakedAt,,) = staking.stakes(alice);
        assertGe(stakedAt, block.timestamp - staking.minLockPeriod());
        assertTrue(staking.wouldIncurPenalty(alice));

        uint256 balBefore = loar.balanceOf(alice);
        uint256 amount = 1_000_000e18 + 1;
        vm.prank(alice);
        staking.unstake(amount);
        uint256 received = loar.balanceOf(alice) - balBefore;
        uint256 expectedPenalty = (amount * uint256(staking.earlyUnstakePenaltyBps())) / 10_000;
        assertEq(received, amount - expectedPenalty);
    }

    function test_universeAgedSeedTopUpCannotBypassMinLock() public {
        vm.prank(alice);
        staking.stakeInUniverse(1, 1);

        vm.warp(block.timestamp + 30 days);

        vm.prank(alice);
        staking.stakeInUniverse(1, 1_000_000e18);

        (, uint256 stakedAt,) = staking.universeStakes(alice, 1);
        assertGe(stakedAt, block.timestamp - staking.minLockPeriod());

        uint256 balBefore = loar.balanceOf(alice);
        uint256 amount = 1_000_000e18 + 1;
        vm.prank(alice);
        staking.unstakeFromUniverse(1, amount);
        uint256 received = loar.balanceOf(alice) - balBefore;
        uint256 expectedPenalty = (amount * uint256(staking.earlyUnstakePenaltyBps())) / 10_000;
        assertEq(received, amount - expectedPenalty);
    }

    function test_setDistributionGuard_enforcesFloorAndCeiling() public {
        assertEq(staking.MIN_MAX_REWARD_BPS(), 100);
        assertEq(staking.MAX_MAX_REWARD_BPS(), 500);

        vm.startPrank(owner);
        vm.expectRevert(bytes("Max bps below floor"));
        staking.setDistributionGuard(1, 99);

        vm.expectRevert(bytes("Max bps above ceiling"));
        staking.setDistributionGuard(1, 501);

        staking.setDistributionGuard(10, 500);
        assertEq(staking.maxRewardBpsPerDistribution(), 500);
        vm.stopPrank();
    }
}
