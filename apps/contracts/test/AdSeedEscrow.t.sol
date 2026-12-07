// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/proxy/ERC1967/ERC1967Proxy.sol";
import {AdSeedEscrow} from "../src/revenue/AdSeedEscrow.sol";
import {TalentAgentRegistry} from "../src/revenue/TalentAgentRegistry.sol";
import {MockLoarToken} from "./mocks/MockLoarToken.sol";

contract AdSeedEscrowTest is Test {
    AdSeedEscrow escrow;
    MockLoarToken loar;

    address owner = makeAddr("owner");
    address platform = makeAddr("platform");
    address sponsorA = makeAddr("sponsorA");
    address sponsorB = makeAddr("sponsorB");
    address creator = makeAddr("creator");

    bytes32 seedA = keccak256("seed-a");
    bytes32 seedB = keccak256("seed-b");
    uint256 constant AMOUNT = 100_000e18;

    function setUp() public {
        loar = new MockLoarToken();
        vm.startPrank(owner);
        AdSeedEscrow impl = new AdSeedEscrow();
        escrow = AdSeedEscrow(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(AdSeedEscrow.initialize, (platform, address(loar)))
                )
            )
        );
        vm.stopPrank();

        loar.mint(sponsorA, AMOUNT);
        loar.mint(sponsorB, AMOUNT);
        vm.prank(sponsorA);
        loar.approve(address(escrow), type(uint256).max);
        vm.prank(sponsorB);
        loar.approve(address(escrow), type(uint256).max);
    }

    function test_refundedSeedCannotSpendAnotherSponsorsFunds() public {
        vm.prank(sponsorB);
        escrow.fundSeed(seedB, AMOUNT, uint64(block.timestamp + 10 days));
        vm.prank(sponsorA);
        escrow.fundSeed(seedA, AMOUNT, uint64(block.timestamp + 1));

        vm.warp(block.timestamp + 2);
        vm.prank(sponsorA);
        escrow.refundExpiredSeed(seedA);

        assertEq(escrow.remaining(seedA), 0);
        assertEq(loar.balanceOf(address(escrow)), AMOUNT);

        vm.prank(sponsorA);
        vm.expectRevert(AdSeedEscrow.AlreadyRefunded.selector);
        escrow.extendExpiry(seedA, uint64(block.timestamp + 10 days));

        vm.prank(platform);
        vm.expectRevert(AdSeedEscrow.AlreadyRefunded.selector);
        escrow.approvePlacement(seedA, keccak256("placement"), creator, AMOUNT);

        assertEq(loar.balanceOf(creator), 0);
        assertEq(loar.balanceOf(address(escrow)), AMOUNT);
    }

    function test_implementationCannotBeInitialized() public {
        AdSeedEscrow impl = new AdSeedEscrow();
        vm.expectRevert();
        impl.initialize(platform, address(loar));

        TalentAgentRegistry registry = new TalentAgentRegistry();
        vm.expectRevert();
        registry.initialize(platform, owner, 100);
    }
}
