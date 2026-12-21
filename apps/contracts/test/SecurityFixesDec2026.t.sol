// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/proxy/ERC1967/ERC1967Proxy.sol";
import {SubscriptionManager} from "../src/revenue/SubscriptionManager.sol";
import {LaunchpadStaking} from "../src/revenue/LaunchpadStaking.sol";
import {TalentAgentRegistry} from "../src/revenue/TalentAgentRegistry.sol";
import {CreditManager} from "../src/revenue/CreditManager.sol";
import {CanonMarketplace} from "../src/revenue/CanonMarketplace.sol";
import {BondingCurve} from "../src/BondingCurve.sol";
import {PaymentRouter} from "../src/PaymentRouter.sol";
import {LoarToken} from "../src/LoarToken.sol";
import {MockPaymentRouter} from "./mocks/MockPaymentRouter.sol";
import {MockUniverseManager} from "./mocks/MockUniverseManager.sol";
import {MockLoarToken} from "./mocks/MockLoarToken.sol";
import {MockRightsRegistry} from "./mocks/MockRightsRegistry.sol";
import {ERC20} from "@openzeppelin/token/ERC20/ERC20.sol";

contract SimpleDiscountToken is ERC20 {
    constructor() ERC20("Discount", "DISC") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract CurveToken is ERC20 {
    constructor() ERC20("Curve", "CRV") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockGraduationManager {
    receive() external payable {}

    function graduateFromBondingCurve(uint256, uint256, uint256, address) external payable {}
}

/// @dev Votes-style mock used by CanonMarketplace tests.
contract MockVotesToken {
    mapping(address => uint256) public balances;
    uint256 public totalSupply_;

    function mint(address to, uint256 amount) external {
        balances[to] += amount;
        totalSupply_ += amount;
    }

    function getPastVotes(address account, uint256) external view returns (uint256) {
        return balances[account];
    }

    function getPastTotalSupply(uint256) external view returns (uint256) {
        return totalSupply_;
    }
}

contract MockUniverseLookup {
    mapping(uint256 => address) public universeTokens;

    function setUniverseToken(uint256 universeId, address token) external {
        universeTokens[universeId] = token;
    }

    function getUniverseData(uint256 id)
        external
        view
        returns (address, address, address, address, address, address)
    {
        return (address(0), universeTokens[id], address(0), address(0), address(0), address(0));
    }
}

contract SecurityFixesDec2026Test is Test {
    address platform = makeAddr("platform");
    address treasury = makeAddr("treasury");
    address creator = makeAddr("creator");
    address alice = makeAddr("alice");
    address agent = makeAddr("agent");

    function test_subscriptionUpgradeUsesPaidPriceNotLivePrice() public {
        MockPaymentRouter router = new MockPaymentRouter(treasury);
        MockUniverseManager um = new MockUniverseManager();
        um.setOwner(1, creator);

        SubscriptionManager impl = new SubscriptionManager();
        SubscriptionManager sub = SubscriptionManager(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(SubscriptionManager.initialize, (platform, address(router), 500))
                )
            )
        );
        sub.setUniverseManager(address(um));
        vm.prank(platform);
        sub.registerUniverse(1);

        vm.startPrank(creator);
        sub.configureTier(
            1, SubscriptionManager.SubscriptionTier.BASIC, 0.01 ether, true, false, true, false, 0
        );
        sub.configureTier(
            1, SubscriptionManager.SubscriptionTier.PREMIUM, 1 ether, true, true, true, false, 0
        );
        vm.stopPrank();

        vm.deal(alice, 10 ether);
        vm.prank(alice);
        sub.subscribe{value: 0.01 ether}(1, SubscriptionManager.SubscriptionTier.BASIC, 1);

        vm.prank(creator);
        sub.configureTier(
            1, SubscriptionManager.SubscriptionTier.BASIC, 1 ether, true, false, true, false, 0
        );

        vm.prank(alice);
        sub.subscribe{value: 1 ether}(1, SubscriptionManager.SubscriptionTier.PREMIUM, 1);

        (, uint256 expiresAt,,) = sub.getSubscription(alice, 1);
        // Remaining ~30 days of BASIC paid at 0.01 ETH credits 0.3 days of PREMIUM
        // at 1 ETH, plus the newly paid 30 days. Live-price bug would credit ~60 days.
        uint256 expected = block.timestamp + ((30 days * 0.01 ether) / 1 ether) + 30 days;
        assertEq(expiresAt, expected);
        assertEq(sub.pricePerMonthPaid(alice, 1), 1 ether);
    }

    function test_configureTierRejectsInvertedPrices() public {
        MockPaymentRouter router = new MockPaymentRouter(treasury);
        MockUniverseManager um = new MockUniverseManager();
        um.setOwner(1, creator);
        SubscriptionManager impl = new SubscriptionManager();
        SubscriptionManager sub = SubscriptionManager(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(SubscriptionManager.initialize, (platform, address(router), 500))
                )
            )
        );
        sub.setUniverseManager(address(um));
        vm.prank(platform);
        sub.registerUniverse(1);

        vm.prank(creator);
        sub.configureTier(
            1, SubscriptionManager.SubscriptionTier.BASIC, 1 ether, true, false, true, false, 0
        );

        vm.prank(creator);
        vm.expectRevert(SubscriptionManager.PriceNotMonotonic.selector);
        sub.configureTier(
            1, SubscriptionManager.SubscriptionTier.PREMIUM, 0.1 ether, true, true, true, false, 0
        );
    }

    function test_stakingTopUpCannotBypassLock() public {
        MockLoarToken loar = new MockLoarToken();
        vm.startPrank(address(this));
        LaunchpadStaking impl = new LaunchpadStaking();
        LaunchpadStaking staking = LaunchpadStaking(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        LaunchpadStaking.initialize, (address(loar), address(this), address(this))
                    )
                )
            )
        );
        vm.stopPrank();

        loar.mint(alice, 20_000e18);
        vm.prank(alice);
        loar.approve(address(staking), type(uint256).max);

        vm.prank(alice);
        staking.stake(1_000e18);

        vm.warp(block.timestamp + 77 days);
        vm.prank(alice);
        staking.stake(10_000e18);

        (, uint256 stakedAt,,) = staking.stakes(alice);
        assertGe(stakedAt + staking.minLockPeriod(), block.timestamp);

        uint256 before = loar.balanceOf(alice);
        vm.prank(alice);
        staking.unstake(11_000e18);
        uint256 received = loar.balanceOf(alice) - before;
        // 5% early-unstake penalty still applies after the top-up.
        assertEq(received, 11_000e18 - ((11_000e18 * 500) / 10_000));
    }

    function test_universeStakingTopUpCannotBypassLock() public {
        MockLoarToken loar = new MockLoarToken();
        LaunchpadStaking impl = new LaunchpadStaking();
        LaunchpadStaking staking = LaunchpadStaking(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        LaunchpadStaking.initialize, (address(loar), address(this), address(this))
                    )
                )
            )
        );

        loar.mint(alice, 20_000e18);
        vm.prank(alice);
        loar.approve(address(staking), type(uint256).max);

        vm.prank(alice);
        staking.stakeInUniverse(1, 1_000e18);
        vm.warp(block.timestamp + 77 days);
        vm.prank(alice);
        staking.stakeInUniverse(1, 10_000e18);

        (, uint256 stakedAt,) = staking.universeStakes(alice, 1);
        assertGe(stakedAt + staking.minLockPeriod(), block.timestamp);
    }

    function test_talentFeeIncreaseCannotZeroCreator() public {
        TalentAgentRegistry impl = new TalentAgentRegistry();
        TalentAgentRegistry registry = TalentAgentRegistry(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(TalentAgentRegistry.initialize, (platform, treasury, 0))
                )
            )
        );

        bytes32 id = keccak256("agreement");
        vm.prank(platform);
        registry.registerAgreement(id, agent, creator, 5000);

        registry.setPlatformFeeBps(5000);

        vm.deal(platform, 1 ether);
        uint256 creatorBefore = creator.balance;
        vm.prank(platform);
        registry.routeCommissionETH{value: 1 ether}(id, 1 ether, "test", bytes32(0));

        assertEq(creator.balance - creatorBefore, 0.5 ether);
        (uint256 agentAmt, uint256 platformAmt, uint256 creatorAmt) =
            registry.computeSplit(id, 1 ether);
        assertEq(agentAmt, 0.5 ether);
        assertEq(platformAmt, 0);
        assertEq(creatorAmt, 0.5 ether);
    }

    function test_holderDiscountRejectsSameBlockFlashHold() public {
        PaymentRouter routerImpl = new PaymentRouter();
        PaymentRouter router = PaymentRouter(
            address(
                new ERC1967Proxy(
                    address(routerImpl),
                    abi.encodeCall(PaymentRouter.initialize, (treasury, 1000, address(0), 0))
                )
            )
        );
        LoarToken loar = new LoarToken(treasury, address(this));
        CreditManager impl = new CreditManager();
        CreditManager credits = CreditManager(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        CreditManager.initialize,
                        (address(loar), platform, treasury, address(router))
                    )
                )
            )
        );

        SimpleDiscountToken token = new SimpleDiscountToken();
        token.mint(alice, 100e18);
        vm.prank(platform);
        credits.setHolderDiscount(address(token), 5000);
        vm.prank(platform);
        credits.createPackage("Starter", 100, 0.01 ether, 50e18, 0);

        vm.deal(alice, 1 ether);
        vm.prank(alice);
        credits.purchaseWithEth{value: 0.01 ether}(0, address(token));
        // Spot holding in the purchase block must not qualify.
        assertEq(credits.getBalance(alice), 100);

        vm.prank(alice);
        credits.checkpointHolderDiscount(address(token));
        vm.roll(block.number + 1);
        vm.prank(alice);
        credits.purchaseWithEth{value: 0.01 ether}(0, address(token));
        assertEq(credits.getBalance(alice), 250);
    }

    function test_holderDiscountRejectsStaleCheckpointAfterTokensLeave() public {
        PaymentRouter routerImpl = new PaymentRouter();
        PaymentRouter router = PaymentRouter(
            address(
                new ERC1967Proxy(
                    address(routerImpl),
                    abi.encodeCall(PaymentRouter.initialize, (treasury, 1000, address(0), 0))
                )
            )
        );
        LoarToken loar = new LoarToken(treasury, address(this));
        CreditManager impl = new CreditManager();
        CreditManager credits = CreditManager(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        CreditManager.initialize,
                        (address(loar), platform, treasury, address(router))
                    )
                )
            )
        );

        SimpleDiscountToken token = new SimpleDiscountToken();
        token.mint(alice, 100e18);
        vm.prank(platform);
        credits.setHolderDiscount(address(token), 5000);
        vm.prank(platform);
        credits.createPackage("Starter", 100, 0.01 ether, 50e18, 0);

        vm.prank(alice);
        credits.checkpointHolderDiscount(address(token));
        vm.prank(alice);
        token.transfer(makeAddr("bob"), 100e18);
        vm.roll(block.number + 2);

        // Same-block reacquisition must not revive a checkpoint that is no
        // longer the immediately preceding block.
        token.mint(alice, 100e18);
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        credits.purchaseWithEth{value: 0.01 ether}(0, address(token));
        assertEq(credits.getBalance(alice), 100);
    }

    function test_bondingCurveOneWeiBuyChargesAtLeastOneWei() public {
        CurveToken token = new CurveToken();
        MockGraduationManager manager = new MockGraduationManager();
        uint256 tokenSupply = 1_000_000_000 ether;
        uint256 lpAmount = (tokenSupply * 8000) / 10000;
        uint256 curveSupply = (lpAmount * 2) / 3;
        BondingCurve curve =
            new BondingCurve(address(token), address(manager), 1, curveSupply, 4 ether, 10_000);
        token.mint(address(curve), curveSupply);

        vm.deal(alice, 1 ether);
        uint256 ethBefore = alice.balance;
        vm.prank(alice);
        curve.buy{value: 1}(0, block.timestamp + 1 hours);

        assertEq(token.balanceOf(alice), 266_666_666_666_666_666);
        assertEq(ethBefore - alice.balance, 1);
        assertEq(curve.ethRaised(), 1);
    }

    function test_licenseCanonRejectsZeroValue() public {
        MockRightsRegistry rights = new MockRightsRegistry();
        MockPaymentRouter router = new MockPaymentRouter(platform);
        MockVotesToken votes = new MockVotesToken();
        MockUniverseLookup lookup = new MockUniverseLookup();

        CanonMarketplace impl = new CanonMarketplace();
        CanonMarketplace canon = CanonMarketplace(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        CanonMarketplace.initialize,
                        (platform, address(rights), address(router), 500, 300, 0.001 ether, 7 days)
                    )
                )
            )
        );
        canon.setUniverseManager(address(lookup));
        lookup.setUniverseToken(1, address(votes));
        votes.mint(alice, 100_000e18);
        vm.roll(20);

        bytes32 contentHash = keccak256("canon");
        rights.setContentCreator(contentHash, creator);
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        uint256 subId = canon.submit{value: 0.01 ether}(
            1, address(votes), CanonMarketplace.SubmissionType.LOCATION, contentHash, "ipfs://x"
        );
        vm.prank(alice);
        canon.vote(subId, true);
        vm.warp(block.timestamp + 7 days + 1);
        canon.finalize(subId);

        vm.prank(alice);
        vm.expectRevert(CanonMarketplace.InsufficientFee.selector);
        canon.licenseCanon(subId);

        vm.deal(alice, 1 ether);
        vm.prank(alice);
        uint256 licenseId = canon.licenseCanon{value: 0.01 ether}(subId);
        (uint256 licensedSub,, uint256 fee,) = canon.licenses(licenseId);
        assertEq(licensedSub, subId);
        assertEq(fee, 0.01 ether);
    }
}
