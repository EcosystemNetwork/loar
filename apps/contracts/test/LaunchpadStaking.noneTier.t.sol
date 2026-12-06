// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/proxy/ERC1967/ERC1967Proxy.sol";
import {LaunchpadStaking} from "../src/revenue/LaunchpadStaking.sol";
import {MockLoarToken} from "./mocks/MockLoarToken.sol";

contract LaunchpadStakingNoneTierTest is Test {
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
        loar.mint(alice, 1_000e18);
        vm.prank(alice);
        loar.approve(address(staking), type(uint256).max);
    }

    function test_partialUnstakeAfterLoweringBronzeDoesNotUnderflow() public {
        vm.prank(alice);
        staking.stake(100);

        (uint256 amount, , , LaunchpadStaking.Tier tier) = staking.stakes(alice);
        assertEq(amount, 100);
        assertEq(uint256(tier), uint256(LaunchpadStaking.Tier.NONE));
        assertEq(staking.tierCount(LaunchpadStaking.Tier.NONE), 0);

        vm.prank(owner);
        staking.setTierConfig(LaunchpadStaking.Tier.BRONZE, 50, 100, 100, 100, false);

        vm.warp(block.timestamp + 8 days);
        vm.prank(alice);
        staking.unstake(40);

        (uint256 left, , , LaunchpadStaking.Tier newTier) = staking.stakes(alice);
        assertEq(left, 60);
        assertEq(uint256(newTier), uint256(LaunchpadStaking.Tier.BRONZE));
        assertEq(staking.tierCount(LaunchpadStaking.Tier.BRONZE), 1);
    }
}
