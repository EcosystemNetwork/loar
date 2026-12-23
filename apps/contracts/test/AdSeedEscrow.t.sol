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

    bytes32 saltA = keccak256("seed-a");
    bytes32 saltB = keccak256("seed-b");
    bytes32 seedA;
    bytes32 seedB;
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
        seedB = escrow.fundSeed(saltB, AMOUNT, uint64(block.timestamp + 10 days));
        vm.prank(sponsorA);
        seedA = escrow.fundSeed(saltA, AMOUNT, uint64(block.timestamp + 1));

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

    // ── W2: a seed id commits to its sponsor, so it cannot be squatted ──

    function test_fundSeed_cannotSquatAnotherSponsorsSeed() public {
        bytes32 salt = keccak256("server-salt");
        bytes32 victimSeed = escrow.seedIdFor(sponsorA, salt);

        // Attacker front-runs with the same salt: it lands on a different id.
        vm.prank(sponsorB);
        bytes32 attackerSeed = escrow.fundSeed(salt, 1, uint64(block.timestamp + 1 days));
        assertTrue(attackerSeed != victimSeed);

        // The victim's own funding still succeeds and is bound to them.
        vm.prank(sponsorA);
        bytes32 got = escrow.fundSeed(salt, AMOUNT, uint64(block.timestamp + 1 days));
        assertEq(got, victimSeed);
        assertEq(escrow.getSeed(victimSeed).sponsor, sponsorA);
        assertEq(escrow.remaining(victimSeed), AMOUNT);
    }

    function test_fundSeed_sameSponsorSameSaltReverts() public {
        bytes32 salt = keccak256("s");
        vm.startPrank(sponsorA);
        escrow.fundSeed(salt, 1, uint64(block.timestamp + 1 days));
        vm.expectRevert(AdSeedEscrow.SeedAlreadyExists.selector);
        escrow.fundSeed(salt, 1, uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }
}
