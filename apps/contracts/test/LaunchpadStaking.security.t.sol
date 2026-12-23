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
        assertEq(stakedAt, block.timestamp);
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
        assertEq(stakedAt, block.timestamp);

        uint256 balBefore = loar.balanceOf(alice);
        uint256 amount = 1_000_000e18 + 1;
        vm.prank(alice);
        staking.unstakeFromUniverse(1, amount);
        uint256 received = loar.balanceOf(alice) - balBefore;
        uint256 expectedPenalty = (amount * uint256(staking.earlyUnstakePenaltyBps())) / 10_000;
        assertEq(received, amount - expectedPenalty);
    }

    function test_largeAgedStakeCannotUnlockSmallTopUpEarly() public {
        vm.prank(alice);
        staking.stake(99e18);

        vm.warp(block.timestamp + 30 days);

        vm.prank(alice);
        staking.stake(1e18);

        (, uint256 stakedAt,,) = staking.stakes(alice);
        assertEq(stakedAt, block.timestamp);
        assertTrue(staking.wouldIncurPenalty(alice));

        // The reviewer's residual case: after a short wait the weighted clock
        // would have expired, but the restarted lock still charges a penalty.
        vm.warp(block.timestamp + 2 hours);
        assertTrue(staking.wouldIncurPenalty(alice));

        uint256 balBefore = loar.balanceOf(alice);
        uint256 amount = 100e18;
        vm.prank(alice);
        staking.unstake(amount);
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

    // ── W2: guard seeded at deploy; dust and small-pool math ──

    address bob = makeAddr("bob");

    function _fundDistributor() internal {
        loar.mint(owner, 1_000_000e18);
        vm.prank(owner);
        loar.approve(address(staking), type(uint256).max);
    }

    function test_w2_distributionGuardSeededOnDeploy() public view {
        assertEq(staking.minDistributionInterval(), staking.DEFAULT_DISTRIBUTION_INTERVAL());
        assertEq(staking.maxRewardBpsPerDistribution(), staking.DEFAULT_MAX_REWARD_BPS());
    }

    function test_w2_initializeGuardV2_noopAfterSeed() public {
        vm.prank(owner);
        staking.setDistributionGuard(500, 200);
        vm.prank(owner);
        staking.initializeDistributionGuardV2();
        assertEq(staking.minDistributionInterval(), 500);
        assertEq(staking.maxRewardBpsPerDistribution(), 200);
    }

    function test_w2_cooldownAppliesFromDeploy() public {
        _fundDistributor();
        vm.prank(alice);
        staking.stakeInUniverse(1, 1_000e18);
        vm.prank(owner);
        staking.distributeUniverseReward(1, 1e18);
        vm.roll(block.number + 1);
        vm.prank(owner);
        vm.expectRevert(LaunchpadStaking.DistributionTooSoon.selector);
        staking.distributeUniverseReward(1, 1e18);
    }

    function test_w2_oneWeiPoolRoutesToTreasury() public {
        _fundDistributor();
        vm.prank(alice);
        staking.stakeInUniverse(1, 1);

        uint256 tBefore = loar.balanceOf(owner); // treasury == owner in setUp
        vm.prank(owner);
        staking.distributeUniverseReward(1, 1e18);
        // Sent to treasury (owner), not booked against a 1 wei denominator.
        assertEq(loar.balanceOf(owner), tBefore);
        (, uint256 acc,) = staking.universePools(1);
        assertEq(acc, 0);
    }

    function test_w2_zeroAmountDistributionReverts() public {
        vm.prank(owner);
        vm.expectRevert(LaunchpadStaking.ZeroAmount.selector);
        staking.distributeUniverseReward(1, 0);
    }

    function test_w2_oneWeiRewardIsCarriedNotLost() public {
        _fundDistributor();
        // 3e18 staked: 1 wei * 1e18 / 3e18 rounds to 0 per share.
        vm.prank(alice);
        staking.stakeInUniverse(1, 3e18);

        vm.prank(owner);
        staking.distributeUniverseReward(1, 1);
        assertEq(staking.rewardDust(1), 1);
        (, uint256 acc,) = staking.universePools(1);
        assertEq(acc, 0);

        vm.roll(block.number + staking.minDistributionInterval());
        vm.prank(owner);
        staking.distributeUniverseReward(1, 2);
        assertEq(staking.rewardDust(1), 0);
        assertEq(staking.pendingUniverseReward(alice, 1), 3);
    }

    /// Rewards booked to stakers plus carried dust always equal what was
    /// distributed, and claims never exceed it.
    function testFuzz_w2_distributionConservesValue(
        uint96 stakeA,
        uint96 stakeB,
        uint64 r1,
        uint64 r2
    ) public {
        _fundDistributor();
        loar.mint(bob, 2_000_000e18);
        vm.prank(bob);
        loar.approve(address(staking), type(uint256).max);

        uint256 a = bound(stakeA, 1, 1_000_000e18);
        uint256 b = bound(stakeB, 1, 1_000_000e18);
        vm.prank(alice);
        staking.stakeInUniverse(1, a);
        vm.prank(bob);
        staking.stakeInUniverse(1, b);

        uint256 total = a + b;
        uint256 cap = (total * staking.maxRewardBpsPerDistribution()) / 10_000;
        uint256 x1 = bound(r1, 1, cap > 1 ? cap : 1);
        uint256 x2 = bound(r2, 1, cap > 1 ? cap : 1);

        uint256 distributed;
        vm.prank(owner);
        staking.distributeUniverseReward(1, x1);
        if (total >= staking.MIN_REWARD_POOL_STAKE()) distributed += x1;
        vm.roll(block.number + staking.minDistributionInterval());
        vm.prank(owner);
        staking.distributeUniverseReward(1, x2);
        if (total >= staking.MIN_REWARD_POOL_STAKE()) distributed += x2;

        uint256 owed =
            staking.pendingUniverseReward(alice, 1) + staking.pendingUniverseReward(bob, 1);
        // Entitlement plus carried dust never exceeds what was funded, and
        // the rounding loss is at most 1 wei per distribution.
        assertLe(owed + staking.rewardDust(1), distributed);
        if (total >= staking.MIN_REWARD_POOL_STAKE()) {
            (, uint256 acc,) = staking.universePools(1);
            uint256 booked = (acc * total) / 1e18;
            assertLe(booked + staking.rewardDust(1), distributed);
            assertGe(booked + staking.rewardDust(1) + 2, distributed);
        }
        // Everything staked or owed is held by the contract.
        assertGe(loar.balanceOf(address(staking)), total + owed);
    }
}
