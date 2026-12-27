// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Initializable} from "@openzeppelin-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin-upgradeable/access/OwnableUpgradeable.sol";
import {
    ReentrancyGuardUpgradeable
} from "@openzeppelin-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin-upgradeable/utils/PausableUpgradeable.sol";
import {IPaymentRouter} from "../interfaces/IPaymentRouter.sol";
import {IERC721} from "@openzeppelin/token/ERC721/IERC721.sol";

/// @title SubscriptionManager
/// @notice Manages subscriptions to universes. Subscribers get early episodes,
///         voting rights, premium content, and behind-the-scenes access.
contract SubscriptionManager is
    Initializable,
    UUPSUpgradeable,
    OwnableUpgradeable,
    ReentrancyGuardUpgradeable,
    PausableUpgradeable
{
    enum SubscriptionTier {
        FREE,
        BASIC,
        PREMIUM,
        VIP
    }

    struct TierConfig {
        uint256 pricePerMonth; // in wei
        bool earlyAccess;
        bool votingBoost;
        bool premiumContent;
        bool behindTheScenes;
        uint16 creditBonus; // bonus credits per month
        bool active;
    }

    struct Subscription {
        uint256 universeId;
        SubscriptionTier tier;
        uint256 startedAt;
        uint256 expiresAt;
        bool autoRenew;
        /// @notice Price per month actually paid for the current term.
        ///         Upgrade proration uses this snapshot so a later live-price
        ///         increase on the old tier cannot inflate remaining credit.
        ///         Appended for UUPS compatibility; legacy records read as 0
        ///         and fall back to the live tier price until the next subscribe.
        ///         A term that really cost nothing is stored as PAID_ZERO, so it
        ///         is never mistaken for a legacy record.
        uint256 paidPricePerMonth;
    }

    // universeId => tier => config
    mapping(uint256 => mapping(SubscriptionTier => TierConfig)) public tierConfigs;
    // user => universeId => subscription
    mapping(address => mapping(uint256 => Subscription)) public subscriptions;
    // universeId => subscriber count per tier
    mapping(uint256 => mapping(SubscriptionTier => uint256)) public subscriberCount;
    address public platform;
    IPaymentRouter public paymentRouter;
    uint16 public platformFeeBps;

    /// @notice On-chain source of truth for universe ownership (ERC-721)
    address public universeManager;

    // Universe creator receives revenue
    mapping(uint256 => address) public universeCreators;

    event TierConfigured(uint256 indexed universeId, SubscriptionTier tier, uint256 pricePerMonth);
    event TierDeactivated(uint256 indexed universeId, SubscriptionTier tier);
    event Subscribed(
        address indexed user, uint256 indexed universeId, SubscriptionTier tier, uint256 expiresAt
    );
    event SubscriptionRenewed(address indexed user, uint256 indexed universeId, uint256 newExpiry);
    event SubscriptionCancelled(address indexed user, uint256 indexed universeId);

    error InvalidTier();
    error InsufficientPayment();
    error TierNotActive();
    error NotPlatform();
    error NotCreator();
    error AlreadySubscribed();
    error NoActiveSubscription();
    error NoRevenue();
    error TransferFailed();
    error FeeTooHigh();
    error TierDowngradeNotAllowed();
    error NonMonotonicTierPrice();
    error UpgradePriceNotHigher();

    uint16 public constant MAX_FEE_BPS = 5000;

    /// @dev `paidPricePerMonth` marker for "paid 0". Real prices are capped at
    ///      100 ether, so it cannot collide with one.
    uint256 internal constant PAID_ZERO = type(uint256).max;

    modifier onlyPlatform() {
        _checkPlatform();
        _;
    }

    function _checkPlatform() internal view {
        if (msg.sender != platform) revert NotPlatform();
    }

    error ZeroAddress();
    error MonthsTooHigh();
    error CreatorNotRegistered();
    error RefundFailed();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address _platform, address _paymentRouter, uint16 _platformFeeBps)
        external
        initializer
    {
        __Ownable_init(msg.sender);
        __UUPSUpgradeable_init();
        __ReentrancyGuard_init();
        __Pausable_init();
        if (_platform == address(0) || _paymentRouter == address(0)) revert ZeroAddress();
        if (_platformFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        platform = _platform;
        paymentRouter = IPaymentRouter(_paymentRouter);
        platformFeeBps = _platformFeeBps;
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    error NotAuthorized();

    /// @notice Live universe owner lookup via the UniverseManager ERC-721.
    /// @dev REVENUE-01 follow-up: `universeCreators` stored at registration
    ///      time becomes stale when the Universe NFT is transferred. All
    ///      authority + revenue-routing reads must use the live owner so
    ///      a sale / DAO handoff immediately reassigns control. The stored
    ///      mapping is retained only as a "has-been-registered" flag.
    function _currentCreator(uint256 universeId) internal view returns (address) {
        address um = universeManager;
        require(um != address(0), "Universe manager not set");
        return IERC721(um).ownerOf(universeId);
    }

    /// @notice Deactivate a subscription tier
    function deactivateTier(uint256 universeId, SubscriptionTier tier) external {
        if (msg.sender != _currentCreator(universeId) && msg.sender != platform) {
            revert NotAuthorized();
        }
        tierConfigs[universeId][tier].active = false;
        emit TierDeactivated(universeId, tier);
    }

    /// @notice Configure a subscription tier for a universe
    function configureTier(
        uint256 universeId,
        SubscriptionTier tier,
        uint256 pricePerMonth,
        bool earlyAccess,
        bool votingBoost,
        bool premiumContent,
        bool behindTheScenes,
        uint16 creditBonus
    ) external {
        // Must be universe creator or platform
        if (msg.sender != _currentCreator(universeId) && msg.sender != platform) {
            revert NotAuthorized();
        }
        // SUB-02: Price cap to prevent abusive pricing
        require(pricePerMonth <= 100 ether, "Price too high");
        // SUB-05: Keep FREE <= BASIC <= PREMIUM <= VIP so an upgrade cannot
        // multiply remaining time via `remaining * oldPrice / newPrice`.
        _assertMonotonicPrice(universeId, tier, pricePerMonth);

        tierConfigs[universeId][tier] = TierConfig({
            pricePerMonth: pricePerMonth,
            earlyAccess: earlyAccess,
            votingBoost: votingBoost,
            premiumContent: premiumContent,
            behindTheScenes: behindTheScenes,
            creditBonus: creditBonus,
            active: true
        });

        emit TierConfigured(universeId, tier, pricePerMonth);
    }

    event UniverseRegistered(uint256 indexed universeId, address creator);

    /// @notice Set the UniverseManager contract address (owner only)
    function setUniverseManager(address _universeManager) external onlyOwner {
        if (_universeManager == address(0)) revert ZeroAddress();
        universeManager = _universeManager;
    }

    /// @notice Register a universe creator — looks up owner on-chain
    /// @dev REVENUE-01 FIX: Creator is now looked up on-chain via UniverseManager.ownerOf()
    ///      instead of trusting platform-supplied address.
    function registerUniverse(uint256 universeId) external onlyPlatform {
        require(universeManager != address(0), "Universe manager not set");
        // REVENUE-01: Read creator from on-chain source of truth
        address creator = IERC721(universeManager).ownerOf(universeId);
        if (creator == address(0)) revert ZeroAddress();
        universeCreators[universeId] = creator;
        emit UniverseRegistered(universeId, creator);
    }

    /// @notice Subscribe to a universe tier
    function subscribe(uint256 universeId, SubscriptionTier tier, uint256 months)
        external
        payable
        nonReentrant
        whenNotPaused
    {
        if (months == 0 || months > 120) revert MonthsTooHigh(); // max 10 years
        TierConfig storage config = tierConfigs[universeId][tier];
        if (!config.active) revert TierNotActive();
        uint256 pricePerMonth = config.pricePerMonth;

        // Require registration (prevents accidental routing to an unowned
        // universe), but route revenue to the CURRENT on-chain owner rather
        // than the stale value stored at registration.
        if (universeCreators[universeId] == address(0)) revert CreatorNotRegistered();
        address creator = _currentCreator(universeId);
        if (creator == address(0)) revert ZeroAddress();

        uint256 totalPrice = pricePerMonth * months;
        if (msg.value < totalPrice) revert InsufficientPayment();

        Subscription storage sub = subscriptions[msg.sender][universeId];

        // SUB-01: Block tier downgrades on active subscriptions to prevent loss of paid time
        if (sub.expiresAt > block.timestamp && uint8(tier) < uint8(sub.tier)) {
            revert TierDowngradeNotAllowed();
        }

        uint256 startTime = block.timestamp;
        uint256 snapshotPrice = pricePerMonth;
        if (sub.expiresAt > block.timestamp) {
            // Extend existing subscription — still active
            if (sub.tier == tier) {
                // Same tier renewal — append to end. Blend the remaining
                // prepaid price with the live price of the newly purchased months
                // so a later upgrade still prorates from what was actually paid.
                startTime = sub.expiresAt;
                uint256 remainingSecs = sub.expiresAt - block.timestamp;
                uint256 oldPaid = _snapshotOrLivePrice(sub, universeId);
                uint256 newSecs = months * 30 days;
                snapshotPrice =
                    (remainingSecs * oldPaid + newSecs * pricePerMonth) / (remainingSecs + newSecs);
            } else {
                // SUB-04: Tier upgrade — prorate remaining old-tier value into
                // equivalent seconds at the new tier's price. Prevents gifting
                // free premium time (e.g. 25 days BASIC + 30 days paid PREMIUM
                // previously yielded ~55 days PREMIUM for one month's price).
                // SUB-05: use the snapshotted paid price, not the live old-tier
                // price, so raising BASIC after subscribe cannot inflate credit.
                uint256 oldPaid = _snapshotOrLivePrice(sub, universeId);
                if (pricePerMonth < oldPaid) revert UpgradePriceNotHigher();
                uint256 remainingSecs = sub.expiresAt - block.timestamp;
                if (pricePerMonth > 0) {
                    startTime = block.timestamp + (remainingSecs * oldPaid) / pricePerMonth;
                }
                // If new tier is free-priced (shouldn't happen given downgrade
                // guard), the upgrade simply begins at block.timestamp.

                if (subscriberCount[universeId][sub.tier] > 0) {
                    subscriberCount[universeId][sub.tier]--;
                }
                subscriberCount[universeId][tier]++;
            }
        } else if (sub.expiresAt > 0) {
            // Previous subscription expired — safe decrement (guard underflow)
            if (subscriberCount[universeId][sub.tier] > 0) {
                subscriberCount[universeId][sub.tier]--;
            }
            subscriberCount[universeId][tier]++;
        } else {
            // Brand new subscriber
            subscriberCount[universeId][tier]++;
        }

        uint256 expiry = startTime + (months * 30 days);

        // Read startedAt before overwriting — sub is a storage ref to the same slot
        uint256 preservedStartedAt = sub.startedAt;

        subscriptions[msg.sender][universeId] = Subscription({
            universeId: universeId,
            tier: tier,
            startedAt: preservedStartedAt == 0 ? block.timestamp : preservedStartedAt,
            expiresAt: expiry,
            autoRenew: true,
            paidPricePerMonth: snapshotPrice == 0 ? PAID_ZERO : snapshotPrice
        });

        // Route only totalPrice through PaymentRouter (not full msg.value)
        if (totalPrice > 0) {
            paymentRouter.route{value: totalPrice}(creator, platformFeeBps);
        }

        // Refund overpayment
        uint256 overpaid = msg.value - totalPrice;
        if (overpaid > 0) {
            (bool ok,) = msg.sender.call{value: overpaid}("");
            if (!ok) revert RefundFailed();
        }

        emit Subscribed(msg.sender, universeId, tier, expiry);
    }

    /// @notice Cancel auto-renewal
    function cancelSubscription(uint256 universeId) external {
        Subscription storage sub = subscriptions[msg.sender][universeId];
        if (sub.expiresAt == 0) revert NoActiveSubscription();
        sub.autoRenew = false;
        emit SubscriptionCancelled(msg.sender, universeId);
    }

    /// @notice Check if user has active subscription at or above a tier
    function hasAccess(address user, uint256 universeId, SubscriptionTier minTier)
        external
        view
        returns (bool)
    {
        Subscription storage sub = subscriptions[user][universeId];
        return sub.expiresAt > block.timestamp && uint8(sub.tier) >= uint8(minTier);
    }

    /// @notice Get subscription details
    function getSubscription(address user, uint256 universeId)
        external
        view
        returns (SubscriptionTier tier, uint256 expiresAt, bool active, bool autoRenew)
    {
        Subscription storage sub = subscriptions[user][universeId];
        return (sub.tier, sub.expiresAt, sub.expiresAt > block.timestamp, sub.autoRenew);
    }

    function _tierIsConfigured(uint256 universeId, SubscriptionTier tier)
        internal
        view
        returns (bool)
    {
        TierConfig storage cfg = tierConfigs[universeId][tier];
        return cfg.active || cfg.pricePerMonth > 0;
    }

    function _assertMonotonicPrice(uint256 universeId, SubscriptionTier tier, uint256 pricePerMonth)
        internal
        view
    {
        uint8 t = uint8(tier);
        for (uint8 i = 0; i < t; i++) {
            SubscriptionTier lower = SubscriptionTier(i);
            if (
                _tierIsConfigured(universeId, lower)
                    && tierConfigs[universeId][lower].pricePerMonth > pricePerMonth
            ) {
                revert NonMonotonicTierPrice();
            }
        }
        for (uint8 i = t + 1; i <= uint8(SubscriptionTier.VIP); i++) {
            SubscriptionTier higher = SubscriptionTier(i);
            if (
                _tierIsConfigured(universeId, higher)
                    && tierConfigs[universeId][higher].pricePerMonth < pricePerMonth
            ) {
                revert NonMonotonicTierPrice();
            }
        }
    }

    /// @dev Prefer the paid-price snapshot. Legacy subscriptions written before
    ///      the snapshot field existed read as 0 and fall back to the live price.
    function _snapshotOrLivePrice(Subscription storage sub, uint256 universeId)
        internal
        view
        returns (uint256)
    {
        if (sub.paidPricePerMonth == PAID_ZERO) return 0;
        if (sub.paidPricePerMonth > 0) return sub.paidPricePerMonth;
        return tierConfigs[universeId][sub.tier].pricePerMonth;
    }

    /// @dev Reserved storage gap for future upgrades (M4)
    uint256[50] private __gap;
}
