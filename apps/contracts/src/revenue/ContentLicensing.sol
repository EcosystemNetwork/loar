// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Initializable} from "@openzeppelin-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin-upgradeable/access/OwnableUpgradeable.sol";
import {
    ReentrancyGuardUpgradeable
} from "@openzeppelin-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin-upgradeable/utils/PausableUpgradeable.sol";
import {ISplitRouter} from "../interfaces/ISplitRouter.sol";
import {IPaymentRouter} from "../interfaces/IPaymentRouter.sol";
import {IRightsRegistry} from "../interfaces/IRightsRegistry.sol";

/// @title ContentLicensing
/// @notice Manages individual content piece licensing: buy (permanent), rent (time-bound),
///         or license (usage rights with royalties). Revenue is routed through SplitRouter
///         so universe creators and content generators both earn.
contract ContentLicensing is
    Initializable,
    UUPSUpgradeable,
    OwnableUpgradeable,
    ReentrancyGuardUpgradeable,
    PausableUpgradeable
{
    enum DealType {
        BUY,
        RENT,
        LICENSE
    }
    enum DealStatus {
        ACTIVE,
        EXPIRED,
        REVOKED
    }

    struct ContentRegistration {
        bytes32 contentHash;
        address creator;
        uint256 universeId;
        bytes32 splitEntityHash; // entityHash in SplitRouter for revenue splits
        uint256 buyPrice; // 0 = not for sale
        uint256 rentPricePerDay; // 0 = not for rent
        uint256 licenseFee; // 0 = not licensable
        uint16 licenseRoyaltyBps; // ongoing royalty BPS for LICENSE deals
        bool active;
    }

    struct Deal {
        uint256 id;
        bytes32 contentHash;
        bytes32 splitEntityHash; // stored so royalty routing works without reverse lookup
        DealType dealType;
        DealStatus status;
        address buyer;
        uint256 pricePaid;
        uint256 startTime;
        uint256 endTime; // 0 for BUY (permanent)
    }

    ISplitRouter public splitRouter;
    IPaymentRouter public paymentRouter;
    IRightsRegistry public rightsRegistry;
    address public platform;
    uint16 public platformFeeBps;

    mapping(bytes32 => ContentRegistration) public registrations;
    mapping(uint256 => Deal) public deals;
    uint256 public nextDealId;

    // contentHash => deal IDs
    mapping(bytes32 => uint256[]) internal _contentDeals;

    /// @notice Maximum deals per content piece to prevent unbounded array growth DoS
    uint256 public constant MAX_DEALS_PER_CONTENT = 1000;

    // contentHash => buyer => latest active dealId (O(1) access check)
    mapping(bytes32 => mapping(address => uint256)) internal _buyerLatestDeal;

    // contentHash => current owner (set on BUY)
    mapping(bytes32 => address) public contentOwner;

    // splitEntityHash => contentHash (reverse lookup for payment routing)
    mapping(bytes32 => bytes32) public splitToContent;

    event ContentRegistered(
        bytes32 indexed contentHash, address creator, uint256 universeId, bytes32 splitEntityHash
    );
    event ContentBought(uint256 indexed dealId, bytes32 contentHash, address buyer, uint256 price);
    event ContentRented(
        uint256 indexed dealId, bytes32 contentHash, address buyer, uint256 price, uint256 endTime
    );
    event ContentLicensed(
        uint256 indexed dealId, bytes32 contentHash, address buyer, uint256 fee, uint256 endTime
    );
    event RoyaltyPaid(uint256 indexed dealId, uint256 amount);
    event ContentDeactivated(bytes32 indexed contentHash);
    event PricingUpdated(bytes32 indexed contentHash);
    /// @notice CONTENT-02: Emitted when a RENT/LICENSE deal's state transitions to EXPIRED.
    event DealExpired(uint256 indexed dealId);

    error NotCreator();
    error ContentNotActive();
    error NotForSale();
    error NotForRent();
    error NotLicensable();
    error InsufficientPayment();
    error InvalidDuration();
    error DealNotActive();
    error AlreadyRegistered();
    error NotRegistered();
    error FeeTooHigh();
    error ZeroAddress();
    error ZeroHash();
    error ContentNotMonetizable();
    error SplitRouterFailed();
    error RefundFailed();
    error MaxDealsReached();
    error DurationTooLong();
    error RentPriceTooHigh();
    error NotContentCreator();
    error AlreadySold();
    error CreatorCannotBuy();

    uint16 public constant MAX_FEE_BPS = 5000;

    /// @notice Maximum rental/license duration in days (M3 fix)
    uint256 public constant MAX_DURATION_DAYS = 365;

    /// @notice Maximum rent price per day to prevent absurd pricing (M3 fix)
    uint256 public constant MAX_RENT_PRICE_PER_DAY = 1000 ether;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address _platform,
        address _splitRouter,
        address _paymentRouter,
        address _rightsRegistry,
        uint16 _platformFeeBps
    ) external initializer {
        __Ownable_init(msg.sender);
        __UUPSUpgradeable_init();
        __ReentrancyGuard_init();
        __Pausable_init();
        if (
            _platform == address(0) || _splitRouter == address(0) || _paymentRouter == address(0)
                || _rightsRegistry == address(0)
        ) revert ZeroAddress();
        if (_platformFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        platform = _platform;
        splitRouter = ISplitRouter(_splitRouter);
        paymentRouter = IPaymentRouter(_paymentRouter);
        rightsRegistry = IRightsRegistry(_rightsRegistry);
        platformFeeBps = _platformFeeBps;
        nextDealId = 1; // Reserve 0 as sentinel for "no deal" in hasAccessFast
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ── Registration ────────────────────────────────────────────────────

    /// @notice Register content for the marketplace. Creator must have splits
    ///         configured in SplitRouter for the splitEntityHash.
    function registerContent(
        bytes32 contentHash,
        uint256 universeId,
        bytes32 splitEntityHash,
        uint256 buyPrice,
        uint256 rentPricePerDay,
        uint256 licenseFee,
        uint16 licenseRoyaltyBps
    ) external whenNotPaused {
        if (contentHash == bytes32(0)) revert ZeroHash();
        // CONTENT-01: Gate on rights registry (matches all other revenue contracts)
        if (!rightsRegistry.isMonetizable(contentHash)) revert ContentNotMonetizable();
        if (msg.sender != rightsRegistry.contentCreator(contentHash)) revert NotContentCreator();
        if (registrations[contentHash].creator != address(0)) revert AlreadyRegistered();
        if (licenseRoyaltyBps > MAX_FEE_BPS) revert FeeTooHigh();

        registrations[contentHash] = ContentRegistration({
            contentHash: contentHash,
            creator: msg.sender,
            universeId: universeId,
            splitEntityHash: splitEntityHash,
            buyPrice: buyPrice,
            rentPricePerDay: rentPricePerDay,
            licenseFee: licenseFee,
            licenseRoyaltyBps: licenseRoyaltyBps,
            active: true
        });

        contentOwner[contentHash] = msg.sender;

        // First writer wins. Overwriting this map let a later registration
        // redirect another creator's split fallback.
        if (splitEntityHash != bytes32(0) && splitToContent[splitEntityHash] == bytes32(0)) {
            splitToContent[splitEntityHash] = contentHash;
        }

        emit ContentRegistered(contentHash, msg.sender, universeId, splitEntityHash);
    }

    // ── Deal Execution ──────────────────────────────────────────────────

    /// @dev Live RightsRegistry check on every execution path. Registration-time
    ///      checks alone let a hash frozen after registration keep selling,
    ///      renting, licensing and collecting royalties.
    function _requireMonetizable(bytes32 contentHash) private view {
        if (!rightsRegistry.isMonetizable(contentHash)) revert ContentNotMonetizable();
    }

    /// @notice Buy content permanently. Payment routed through SplitRouter.
    function buyContent(bytes32 contentHash)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 dealId)
    {
        ContentRegistration storage reg = registrations[contentHash];
        if (reg.creator == address(0)) revert ContentNotActive();
        // BUY is exclusive permanent ownership. A second buyer must not pay full price.
        if (contentOwner[contentHash] != reg.creator) revert AlreadySold();
        if (!reg.active) revert ContentNotActive();
        _requireMonetizable(contentHash);
        uint256 buyPrice = reg.buyPrice;
        bytes32 splitEntityHash = reg.splitEntityHash;
        if (buyPrice == 0) revert NotForSale();
        if (msg.value < buyPrice) revert InsufficientPayment();
        // Creator self-buy would leave contentOwner == creator and reopen a second sale.
        if (msg.sender == reg.creator) revert CreatorCannotBuy();

        dealId = nextDealId++;
        deals[dealId] = Deal({
            id: dealId,
            contentHash: contentHash,
            splitEntityHash: splitEntityHash,
            dealType: DealType.BUY,
            status: DealStatus.ACTIVE,
            buyer: msg.sender,
            pricePaid: msg.value,
            startTime: block.timestamp,
            endTime: 0 // permanent
        });
        if (_contentDeals[contentHash].length >= MAX_DEALS_PER_CONTENT) revert MaxDealsReached();
        _contentDeals[contentHash].push(dealId);
        _buyerLatestDeal[contentHash][msg.sender] = dealId;

        // Transfer ownership. rent/license revert AlreadySold from here on,
        // and listing control passes to the buyer (see _contentManager).
        contentOwner[contentHash] = msg.sender;

        // Route exact price through splits; refund overpayment
        _routePayment(splitEntityHash, buyPrice, reg.creator);
        _refundExcess(msg.value, buyPrice);

        emit ContentBought(dealId, contentHash, msg.sender, buyPrice);
    }

    /// @notice Rent content for a duration. Payment through SplitRouter.
    function rentContent(bytes32 contentHash, uint256 durationDays)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 dealId)
    {
        ContentRegistration storage reg = registrations[contentHash];
        if (!reg.active) revert ContentNotActive();
        _requireMonetizable(contentHash);
        // Exclusive BUY transfers ownership. The original creator must not
        // keep selling time-bound access after the sale.
        if (contentOwner[contentHash] != reg.creator) revert AlreadySold();
        uint256 rentPricePerDay = reg.rentPricePerDay;
        bytes32 splitEntityHash = reg.splitEntityHash;
        if (rentPricePerDay == 0) revert NotForRent();
        if (durationDays == 0) revert InvalidDuration();
        if (durationDays > MAX_DURATION_DAYS) revert DurationTooLong();
        if (rentPricePerDay > MAX_RENT_PRICE_PER_DAY) revert RentPriceTooHigh();

        uint256 totalCost = rentPricePerDay * durationDays;
        if (msg.value < totalCost) revert InsufficientPayment();

        uint256 endTime = block.timestamp + (durationDays * 1 days);

        dealId = nextDealId++;
        deals[dealId] = Deal({
            id: dealId,
            contentHash: contentHash,
            splitEntityHash: splitEntityHash,
            dealType: DealType.RENT,
            status: DealStatus.ACTIVE,
            buyer: msg.sender,
            pricePaid: msg.value,
            startTime: block.timestamp,
            endTime: endTime
        });
        if (_contentDeals[contentHash].length >= MAX_DEALS_PER_CONTENT) revert MaxDealsReached();
        _contentDeals[contentHash].push(dealId);
        // Don't overwrite _buyerLatestDeal if user already has a permanent BUY deal —
        // hasAccessFast relies on latest deal to determine access, and a BUY is always valid.
        _updateLatestDealIfSafe(contentHash, msg.sender, dealId);

        _routePayment(splitEntityHash, totalCost, reg.creator);
        _refundExcess(msg.value, totalCost);

        emit ContentRented(dealId, contentHash, msg.sender, totalCost, endTime);
    }

    /// @notice License content for usage rights with potential ongoing royalties.
    function licenseContent(bytes32 contentHash, uint256 durationDays)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 dealId)
    {
        ContentRegistration storage reg = registrations[contentHash];
        if (!reg.active) revert ContentNotActive();
        _requireMonetizable(contentHash);
        if (contentOwner[contentHash] != reg.creator) revert AlreadySold();
        uint256 licenseFee = reg.licenseFee;
        bytes32 splitEntityHash = reg.splitEntityHash;
        if (licenseFee == 0) revert NotLicensable();
        if (durationDays == 0) revert InvalidDuration();
        if (durationDays > MAX_DURATION_DAYS) revert DurationTooLong();
        if (msg.value < licenseFee) revert InsufficientPayment();

        uint256 endTime = block.timestamp + (durationDays * 1 days);

        dealId = nextDealId++;
        deals[dealId] = Deal({
            id: dealId,
            contentHash: contentHash,
            splitEntityHash: splitEntityHash,
            dealType: DealType.LICENSE,
            status: DealStatus.ACTIVE,
            buyer: msg.sender,
            pricePaid: msg.value,
            startTime: block.timestamp,
            endTime: endTime
        });
        if (_contentDeals[contentHash].length >= MAX_DEALS_PER_CONTENT) revert MaxDealsReached();
        _contentDeals[contentHash].push(dealId);
        // Don't overwrite _buyerLatestDeal if user already has a permanent BUY deal
        _updateLatestDealIfSafe(contentHash, msg.sender, dealId);

        _routePayment(splitEntityHash, licenseFee, reg.creator);
        _refundExcess(msg.value, licenseFee);

        emit ContentLicensed(dealId, contentHash, msg.sender, licenseFee, endTime);
    }

    /// @notice Pay ongoing royalty for a LICENSE deal.
    /// @dev Enforces endTime — auto-expires the deal if past deadline.
    function payRoyalty(uint256 dealId) external payable nonReentrant whenNotPaused {
        Deal storage deal = deals[dealId];
        if (deal.dealType != DealType.LICENSE) revert DealNotActive();
        if (deal.status != DealStatus.ACTIVE) revert DealNotActive();

        // Enforce expiry — reject payments on expired deals
        if (deal.endTime > 0 && block.timestamp >= deal.endTime) {
            revert DealNotActive();
        }

        _requireMonetizable(deal.contentHash);
        ContentRegistration storage reg = registrations[deal.contentHash];
        address owner = contentOwner[deal.contentHash];
        // After an exclusive BUY, remaining license royalties belong to the buyer.
        if (owner != address(0) && owner != reg.creator) {
            _routePayment(bytes32(0), msg.value, owner);
        } else {
            _routePayment(reg.splitEntityHash, msg.value, reg.creator);
        }

        emit RoyaltyPaid(dealId, msg.value);
    }

    /// @notice O(1) access check using the buyer's latest deal mapping.
    /// Preferred over hasAccess() for gas efficiency on content with many deals.
    /// @dev CONTENT-02: This is a view-only optimistic check — it does NOT transition
    ///      DealStatus.EXPIRED. For state-changing access checks that auto-expire deals,
    ///      use checkAccess() instead. hasAccessFast may return true for a brief window
    ///      after endTime if the deal has not been explicitly expired via checkAccess().
    function hasAccessFast(bytes32 contentHash, address user) external view returns (bool) {
        // Check if user is the content owner (permanent BUY)
        if (contentOwner[contentHash] == user) return true;

        uint256 dealId = _buyerLatestDeal[contentHash][user];
        if (dealId == 0) return false;
        Deal storage deal = deals[dealId];
        if (deal.buyer != user) return false;
        if (deal.status != DealStatus.ACTIVE) return false;
        if (deal.dealType == DealType.BUY) return true;
        // CONTENT-02: Use <= to include deals valid through their endTime
        return deal.endTime == 0 || block.timestamp <= deal.endTime;
    }

    /// @notice Check if a user has active access (view-only, does not auto-expire)
    /// @dev Iterates backward through deals — use hasAccessFast() for gas-efficient checks.
    function hasAccess(bytes32 contentHash, address user) external view returns (bool) {
        uint256[] storage dealIds = _contentDeals[contentHash];
        for (uint256 i = dealIds.length; i > 0; i--) {
            Deal storage deal = deals[dealIds[i - 1]];
            if (deal.buyer != user) continue;
            if (deal.status != DealStatus.ACTIVE) continue;
            if (deal.dealType == DealType.BUY) return true;
            // CONTENT-02: Use <= to include deals valid through their endTime
            if (deal.endTime == 0 || block.timestamp <= deal.endTime) return true;
        }
        return false;
    }

    /// @notice Check if a user has active access to rented/licensed content
    /// @dev Auto-expires deals past their endTime (state-changing)
    function checkAccess(bytes32 contentHash, address user) external returns (bool result) {
        uint256[] storage dealIds = _contentDeals[contentHash];
        for (uint256 i = dealIds.length; i > 0; i--) {
            Deal storage deal = deals[dealIds[i - 1]];
            if (deal.buyer != user) continue;
            if (deal.status != DealStatus.ACTIVE) continue;

            // BUY deals never expire
            if (deal.dealType == DealType.BUY) return true;

            // RENT/LICENSE — check expiry, auto-expire if past
            if (deal.endTime > 0 && block.timestamp > deal.endTime) {
                deal.status = DealStatus.EXPIRED;
                emit DealExpired(dealIds[i - 1]);
                continue;
            }
            return true;
        }
        return false;
    }

    /// @notice CONTENT-02: Permissionless expiry transition — anyone can push an out-of-time
    ///         deal from ACTIVE into EXPIRED state. Keeps on-chain state consistent with
    ///         real-world expiry so `hasAccessFast` cannot return a stale true value.
    /// @param dealId The deal to expire.
    function expireDeal(uint256 dealId) external {
        Deal storage deal = deals[dealId];
        if (deal.status != DealStatus.ACTIVE) revert DealNotActive();
        if (deal.dealType == DealType.BUY) revert DealNotActive(); // BUYs never expire
        if (deal.endTime == 0) revert DealNotActive(); // no expiry set
        if (block.timestamp <= deal.endTime) revert DealNotActive(); // not yet past deadline
        deal.status = DealStatus.EXPIRED;
        emit DealExpired(dealId);
    }

    /// @notice CONTENT-02: Batch expire — helper for keepers to cheaply sweep stale deals.
    function expireDeals(uint256[] calldata dealIds) external {
        for (uint256 i = 0; i < dealIds.length; i++) {
            Deal storage deal = deals[dealIds[i]];
            if (deal.status != DealStatus.ACTIVE) continue;
            if (deal.dealType == DealType.BUY) continue;
            if (deal.endTime == 0) continue;
            if (block.timestamp <= deal.endTime) continue;
            deal.status = DealStatus.EXPIRED;
            emit DealExpired(dealIds[i]);
        }
    }

    // ── Management ──────────────────────────────────────────────────────

    /// @notice Update pricing. Before an exclusive BUY this is the registering
    ///         creator; after the sale it is the current `contentOwner`.
    function updatePricing(
        bytes32 contentHash,
        uint256 buyPrice,
        uint256 rentPricePerDay,
        uint256 licenseFee,
        uint16 licenseRoyaltyBps
    ) external whenNotPaused {
        ContentRegistration storage reg = registrations[contentHash];
        if (msg.sender != _contentManager(contentHash, reg)) revert NotCreator();
        if (licenseRoyaltyBps > MAX_FEE_BPS) revert FeeTooHigh();

        reg.buyPrice = buyPrice;
        reg.rentPricePerDay = rentPricePerDay;
        reg.licenseFee = licenseFee;
        reg.licenseRoyaltyBps = licenseRoyaltyBps;

        emit PricingUpdated(contentHash);
    }

    /// @notice Deactivate content from marketplace
    function deactivateContent(bytes32 contentHash) external whenNotPaused {
        ContentRegistration storage reg = registrations[contentHash];
        if (msg.sender != _contentManager(contentHash, reg) && msg.sender != platform) {
            revert NotCreator();
        }
        reg.active = false;
        emit ContentDeactivated(contentHash);
    }

    /// @dev Before an exclusive BUY, `contentOwner` is the registering creator.
    ///      After the sale it is the buyer, who then controls pricing and deactivation.
    function _contentManager(bytes32 contentHash, ContentRegistration storage reg)
        internal
        view
        returns (address)
    {
        address owner_ = contentOwner[contentHash];
        return owner_ == address(0) ? reg.creator : owner_;
    }

    // ── Views ───────────────────────────────────────────────────────────

    /// @notice Check if a deal is currently active (not expired/revoked)
    function isDealActive(uint256 dealId) external view returns (bool) {
        Deal storage deal = deals[dealId];
        if (deal.status != DealStatus.ACTIVE) return false;
        if (deal.dealType == DealType.BUY) return true; // permanent
        return block.timestamp < deal.endTime;
    }

    function getContentDeals(bytes32 contentHash) external view returns (uint256[] memory) {
        return _contentDeals[contentHash];
    }

    /// @notice Paginated deal query for a content piece
    function getContentDealsPaginated(bytes32 contentHash, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, uint256 total)
    {
        uint256[] storage all = _contentDeals[contentHash];
        total = all.length;
        if (offset >= total) return (new uint256[](0), total);
        uint256 end = offset + limit;
        if (end > total) end = total;
        ids = new uint256[](end - offset);
        for (uint256 i = offset; i < end; i++) {
            ids[i - offset] = all[i];
        }
    }

    function getRegistration(bytes32 contentHash)
        external
        view
        returns (ContentRegistration memory)
    {
        return registrations[contentHash];
    }

    // ── Admin ───────────────────────────────────────────────────────────

    function setPlatformFee(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        platformFeeBps = newFeeBps;
    }

    // ── Internal ────────────────────────────────────────────────────────

    /// @dev Reserved storage gap for future upgrades
    uint256[38] private __gap;

    /// @dev Only update _buyerLatestDeal if the existing entry is NOT an active permanent BUY.
    ///      Prevents RENT/LICENSE from overwriting a BUY, which would break hasAccessFast().
    function _updateLatestDealIfSafe(bytes32 contentHash, address buyer, uint256 newDealId)
        internal
    {
        uint256 existingDealId = _buyerLatestDeal[contentHash][buyer];
        if (existingDealId != 0) {
            Deal storage existing = deals[existingDealId];
            if (existing.dealType == DealType.BUY && existing.status == DealStatus.ACTIVE) {
                return; // preserve permanent BUY reference
            }
        }
        _buyerLatestDeal[contentHash][buyer] = newDealId;
    }

    /// @dev Refund any overpayment to the buyer
    function _refundExcess(uint256 paid, uint256 price) internal {
        if (paid > price) {
            (bool ok,) = msg.sender.call{value: paid - price}("");
            if (!ok) revert RefundFailed();
        }
    }

    /// @dev Route payment through SplitRouter if splits are configured,
    ///      otherwise fall back to PaymentRouter direct routing.
    function _routePayment(bytes32 splitEntityHash, uint256 amount, address fallbackCreator)
        internal
    {
        if (amount == 0) return;

        // Try SplitRouter first (handles multi-recipient splits)
        if (splitEntityHash != bytes32(0)) {
            try splitRouter.getSplits(splitEntityHash) returns (
                ISplitRouter.Split[] memory splits
            ) {
                if (splits.length > 0) {
                    splitRouter.routeWithSplits{value: amount}(splitEntityHash, platformFeeBps);
                    return;
                }
            } catch (bytes memory reason) {
                // Only swallow "no splits configured" — revert on real failures
                // Empty reason = function reverted without data (e.g. not found)
                if (reason.length > 0) revert SplitRouterFailed();
            }
        }

        // Pay the creator of the content being purchased. Do not follow
        // splitToContent — that reverse map can point at a different registration.
        if (fallbackCreator != address(0)) {
            paymentRouter.route{value: amount}(fallbackCreator, platformFeeBps);
        } else {
            paymentRouter.routeToTreasury{value: amount}();
        }
    }
}
