// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/proxy/ERC1967/ERC1967Proxy.sol";
import {SubscriptionManager} from "../src/revenue/SubscriptionManager.sol";
import {MockPaymentRouter} from "./mocks/MockPaymentRouter.sol";
import {MockUniverseManager} from "./mocks/MockUniverseManager.sol";

contract SubscriptionManagerSecurityTest is Test {
    SubscriptionManager public sub;
    MockPaymentRouter public router;
    MockUniverseManager public universeManager;

    address platform = makeAddr("platform");
    address treasury = makeAddr("treasury");
    address creator = makeAddr("creator");
    address alice = makeAddr("alice");

    uint256 constant UNIVERSE_ID = 1;
    uint16 constant FEE_BPS = 500;
    uint256 constant BASIC_PRICE = 0.01 ether;
    uint256 constant PREMIUM_PRICE = 0.05 ether;

    function setUp() public {
        vm.deal(alice, 100 ether);
        router = new MockPaymentRouter(treasury);
        universeManager = new MockUniverseManager();
        universeManager.setOwner(UNIVERSE_ID, creator);

        SubscriptionManager impl = new SubscriptionManager();
        sub = SubscriptionManager(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        SubscriptionManager.initialize, (platform, address(router), FEE_BPS)
                    )
                )
            )
        );
        sub.setUniverseManager(address(universeManager));

        vm.prank(platform);
        sub.registerUniverse(UNIVERSE_ID);

        vm.startPrank(creator);
        sub.configureTier(
            UNIVERSE_ID,
            SubscriptionManager.SubscriptionTier.BASIC,
            BASIC_PRICE,
            true,
            false,
            true,
            false,
            10
        );
        sub.configureTier(
            UNIVERSE_ID,
            SubscriptionManager.SubscriptionTier.PREMIUM,
            PREMIUM_PRICE,
            true,
            true,
            true,
            true,
            50
        );
        vm.stopPrank();
    }

    function test_configureTier_rejectsNonMonotonicPrice() public {
        vm.prank(creator);
        vm.expectRevert(SubscriptionManager.NonMonotonicTierPrice.selector);
        sub.configureTier(
            UNIVERSE_ID,
            SubscriptionManager.SubscriptionTier.PREMIUM,
            BASIC_PRICE - 1,
            true,
            true,
            true,
            true,
            50
        );
    }

    function test_configureTier_rejectsRaisingLowerTierAboveHigher() public {
        vm.prank(creator);
        vm.expectRevert(SubscriptionManager.NonMonotonicTierPrice.selector);
        sub.configureTier(
            UNIVERSE_ID,
            SubscriptionManager.SubscriptionTier.BASIC,
            PREMIUM_PRICE + 1,
            true,
            false,
            true,
            false,
            10
        );
    }

    function test_upgrade_usesSnapshottedPaidPriceAfterLiveRaise() public {
        vm.prank(alice);
        sub.subscribe{value: BASIC_PRICE}(
            UNIVERSE_ID, SubscriptionManager.SubscriptionTier.BASIC, 1
        );

        vm.warp(block.timestamp + 15 days);

        // Raise BASIC, still below PREMIUM so configureTier succeeds.
        vm.prank(creator);
        sub.configureTier(
            UNIVERSE_ID,
            SubscriptionManager.SubscriptionTier.BASIC,
            0.04 ether,
            true,
            false,
            true,
            false,
            10
        );

        uint256 remaining = 15 days;
        uint256 expectedCredit = (remaining * BASIC_PRICE) / PREMIUM_PRICE;
        uint256 inflatedCredit = (remaining * 0.04 ether) / PREMIUM_PRICE;
        assertGt(inflatedCredit, expectedCredit);

        vm.prank(alice);
        sub.subscribe{value: PREMIUM_PRICE}(
            UNIVERSE_ID, SubscriptionManager.SubscriptionTier.PREMIUM, 1
        );

        (, uint256 expiresAt,,) = sub.getSubscription(alice, UNIVERSE_ID);
        uint256 expectedExpiry = block.timestamp + expectedCredit + 30 days;
        assertEq(expiresAt, expectedExpiry);
        assertLt(expiresAt, block.timestamp + inflatedCredit + 30 days);
    }

    function test_renewalThenUpgrade_proratesFromBlendedPaidPrice() public {
        vm.prank(alice);
        sub.subscribe{value: BASIC_PRICE}(
            UNIVERSE_ID, SubscriptionManager.SubscriptionTier.BASIC, 1
        );

        vm.warp(block.timestamp + 10 days);

        vm.prank(creator);
        sub.configureTier(
            UNIVERSE_ID,
            SubscriptionManager.SubscriptionTier.BASIC,
            0.02 ether,
            true,
            false,
            true,
            false,
            10
        );

        uint256 remainingBeforeRenew = 20 days;
        vm.prank(alice);
        sub.subscribe{value: 0.02 ether}(UNIVERSE_ID, SubscriptionManager.SubscriptionTier.BASIC, 1);

        (,,,,, uint256 paid) = sub.subscriptions(alice, UNIVERSE_ID);
        uint256 newSecs = 30 days;
        uint256 blended = (remainingBeforeRenew * BASIC_PRICE + newSecs * 0.02 ether)
            / (remainingBeforeRenew + newSecs);
        assertEq(paid, blended);

        vm.warp(block.timestamp + 5 days);
        uint256 remaining = (remainingBeforeRenew + newSecs) - 5 days;

        vm.prank(alice);
        sub.subscribe{value: PREMIUM_PRICE}(
            UNIVERSE_ID, SubscriptionManager.SubscriptionTier.PREMIUM, 1
        );

        (, uint256 expiresAt,,) = sub.getSubscription(alice, UNIVERSE_ID);
        uint256 expectedCredit = (remaining * blended) / PREMIUM_PRICE;
        assertEq(expiresAt, block.timestamp + expectedCredit + 30 days);
    }

    function _setBasicPrice(uint256 price) internal {
        vm.prank(creator);
        sub.configureTier(
            UNIVERSE_ID,
            SubscriptionManager.SubscriptionTier.BASIC,
            price,
            true,
            false,
            true,
            false,
            10
        );
    }

    /// Free months must stay worth nothing after the tier gets a price.
    function test_upgrade_freeTermEarnsNoCreditAfterLiveRaise() public {
        _setBasicPrice(0);
        vm.prank(alice);
        sub.subscribe(UNIVERSE_ID, SubscriptionManager.SubscriptionTier.BASIC, 120);

        _setBasicPrice(0.04 ether);

        vm.prank(alice);
        sub.subscribe{value: PREMIUM_PRICE}(
            UNIVERSE_ID, SubscriptionManager.SubscriptionTier.PREMIUM, 1
        );
        (, uint256 expiresAt,,) = sub.getSubscription(alice, UNIVERSE_ID);
        assertEq(expiresAt, block.timestamp + 30 days);
    }

    /// Renewing a free term at a real price blends from 0, not the live price.
    function test_renewal_freeTermBlendsFromZero() public {
        _setBasicPrice(0);
        vm.prank(alice);
        sub.subscribe(UNIVERSE_ID, SubscriptionManager.SubscriptionTier.BASIC, 1);

        _setBasicPrice(0.04 ether);
        vm.startPrank(alice);
        sub.subscribe{value: 0.04 ether}(UNIVERSE_ID, SubscriptionManager.SubscriptionTier.BASIC, 1);
        // 60 days left at an average of 0.02 ether = 24 days of PREMIUM.
        sub.subscribe{value: PREMIUM_PRICE}(
            UNIVERSE_ID, SubscriptionManager.SubscriptionTier.PREMIUM, 1
        );
        vm.stopPrank();
        (, uint256 expiresAt,,) = sub.getSubscription(alice, UNIVERSE_ID);
        assertEq(expiresAt, block.timestamp + 24 days + 30 days);
    }
}
