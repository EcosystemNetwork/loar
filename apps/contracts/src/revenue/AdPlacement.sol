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

/// @title AdPlacement
/// @notice Manages programmatic product placement and sponsorships inside
///         AI-generated episodes. Sponsors bid for placement slots.
contract AdPlacement is
    Initializable,
    UUPSUpgradeable,
    OwnableUpgradeable,
    ReentrancyGuardUpgradeable,
    PausableUpgradeable
{
    enum PlacementType {
        BILLBOARD,
        PRODUCT,
        SPONSORED_CHARACTER,
        AUDIO_MENTION
    }

    struct AdSlot {
        uint256 id;
        uint256 universeId;
        PlacementType placementType;
        uint256 minBid;
        uint256 currentBid;
        address currentBidder;
        string metadata; // placement details/constraints
        uint256 episodesRemaining;
        bool active;
    }

    struct Sponsorship {
        uint256 id;
        uint256 adSlotId;
        address sponsor;
        uint256 totalPaid;
        uint256 impressions;
        uint256 startedAt;
        bool active;
    }

    uint256 public nextSlotId;
    uint256 public nextSponsorshipId;

    mapping(uint256 => AdSlot) public adSlots;
    mapping(uint256 => Sponsorship) public sponsorships;

    // universeId => slot IDs
    mapping(uint256 => uint256[]) public universeSlots;

    address public platform;
    IPaymentRouter public paymentRouter;
    uint16 public platformFeeBps;

    /// @notice On-chain source of truth for universe ownership (ERC-721)
    address public universeManager;

    mapping(uint256 => address) public universeCreators;

    /// @notice Pending withdrawals for outbid bidders (pull pattern)
    mapping(address => uint256) public pendingWithdrawals;

    event AdSlotCreated(
        uint256 indexed slotId, uint256 universeId, PlacementType placementType, uint256 minBid
    );
    event BidPlaced(uint256 indexed slotId, address bidder, uint256 amount);
    event SponsorshipActivated(uint256 indexed sponsorshipId, uint256 slotId, address sponsor);
    event ImpressionRecorded(uint256 indexed sponsorshipId, uint256 totalImpressions);
    event RefundWithdrawn(address indexed bidder, uint256 amount);
    event BidCancelled(uint256 indexed slotId, address bidder, uint256 amount);

    error NotPlatform();
    error NotCreator();
    error BidTooLow();
    error SlotNotActive();
    error NoRevenue();
    error TransferFailed();
    error FeeTooHigh();
    error NoPendingWithdrawal();
    /// @dev AD-02: slot creator must declare a positive impression cap so
    ///      the platform cannot inflate `recordImpression` unbounded.
    error EpisodesMustBePositive();
    /// @dev AD-02: slot creator's `episodes` cap exceeds the safety ceiling.
    error EpisodesAboveMax();
    /// @dev M9: batch impression count for a slot exceeds its remaining budget.
    ///      Fail loud so the off-chain aggregator must reconcile, instead of
    ///      silently clamping and over-promising delivery to the sponsor.
    error BatchImpressionCapExceeded(uint256 sponsorshipId, uint256 requested, uint256 remaining);
    error SlotAlreadySponsored();
    error NoImpressionsRemaining();
    /// @dev W2: a bid older than BID_EXPIRY can no longer be accepted. The
    ///      bidder may cancel it at that same instant, so the two paths
    ///      never overlap.
    error BidExpired();
    /// @dev W2: the sponsorship was created before escrow existed (its
    ///      funds were paid out at acceptance) or has already settled.
    error NoEscrow();
    error NothingToRelease();
    error FulfillmentWindowOpen();
    error SponsorshipNotActive();

    event EscrowReleased(uint256 indexed sponsorshipId, address indexed creator, uint256 amount);
    event SponsorshipRefunded(
        uint256 indexed sponsorshipId, address indexed sponsor, uint256 refund, uint256 earned
    );

    uint256 public constant BID_CANCEL_COOLDOWN = 3 days;
    uint256 public constant BID_EXPIRY = 30 days;

    /// @notice W2: how long a sponsorship has to deliver its impressions.
    ///         After this, anyone can settle it: the creator is paid for the
    ///         impressions delivered and the sponsor gets the rest back.
    uint256 public constant FULFILLMENT_WINDOW = 90 days;

    /// @notice AD-02 defensive ceiling on per-slot impression caps. Slot
    ///         creators set their own `episodes`, but the contract refuses
    ///         values above this to bound the worst-case platform-inflation
    ///         damage if the platform key is compromised. 1,000,000 ≈
    ///         3,000 impressions/day for a year — well above any honest
    ///         placement need.
    uint256 public constant MAX_EPISODES_PER_SLOT = 1_000_000;

    /// @notice Timestamp when the current bid was placed, per slot
    mapping(uint256 => uint256) public bidPlacedAt;

    uint16 public constant MAX_FEE_BPS = 5000;

    modifier onlyPlatform() {
        _checkPlatform();
        _;
    }

    function _checkPlatform() internal view {
        if (msg.sender != platform) revert NotPlatform();
    }

    error ZeroAddress();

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

    event UniverseRegistered(uint256 indexed universeId, address creator);

    /// @notice Set the UniverseManager contract address (owner only)
    function setUniverseManager(address _universeManager) external onlyOwner {
        if (_universeManager == address(0)) revert ZeroAddress();
        universeManager = _universeManager;
    }

    /// @notice Register a universe for ad placements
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

    /// @notice Live universe owner lookup via the UniverseManager ERC-721.
    /// @dev REVENUE-01 follow-up: the stored mapping is only a registration
    ///      flag. Authorization and revenue routing read the current owner
    ///      so a Universe NFT transfer immediately reassigns control.
    function _currentCreator(uint256 universeId) internal view returns (address) {
        address um = universeManager;
        require(um != address(0), "Universe manager not set");
        return IERC721(um).ownerOf(universeId);
    }

    /// @notice Create an ad placement slot
    /// @dev AD-02: `episodes` is now bounded `[1, MAX_EPISODES_PER_SLOT]`.
    ///      The pre-AD-02 code allowed `episodes == 0`, which left
    ///      `recordImpression`'s `episodesRemaining > 0` decrement gate
    ///      permanently false — a compromised platform key could then
    ///      inflate `sp.impressions` unboundedly and skew creator
    ///      revenue/analytics. Forcing a non-zero, capped value gives the
    ///      slot creator a per-sponsorship inflation ceiling without
    ///      requiring an off-chain oracle for v1.
    function createAdSlot(
        uint256 universeId,
        PlacementType placementType,
        uint256 minBid,
        uint256 episodes,
        string calldata metadata
    ) external whenNotPaused returns (uint256 slotId) {
        require(universeCreators[universeId] != address(0), "Universe not registered");
        require(
            msg.sender == _currentCreator(universeId) || msg.sender == platform, "Not authorized"
        );
        if (episodes == 0) revert EpisodesMustBePositive();
        if (episodes > MAX_EPISODES_PER_SLOT) revert EpisodesAboveMax();

        slotId = nextSlotId++;
        adSlots[slotId] = AdSlot({
            id: slotId,
            universeId: universeId,
            placementType: placementType,
            minBid: minBid,
            currentBid: 0,
            currentBidder: address(0),
            metadata: metadata,
            episodesRemaining: episodes,
            active: true
        });

        universeSlots[universeId].push(slotId);
        emit AdSlotCreated(slotId, universeId, placementType, minBid);
    }

    /// @notice Bid on an ad slot. Outbid refunds use pull pattern (withdrawRefund).
    function bid(uint256 slotId) external payable nonReentrant whenNotPaused {
        AdSlot storage slot = adSlots[slotId];
        if (!slot.active) revert SlotNotActive();
        if (msg.value < slot.minBid || msg.value <= slot.currentBid) revert BidTooLow();

        // Credit previous bidder for withdrawal (pull pattern — no external call)
        address previousBidder = slot.currentBidder;
        uint256 previousBid = slot.currentBid;
        if (previousBidder != address(0) && previousBid > 0) {
            pendingWithdrawals[previousBidder] += previousBid;
        }

        slot.currentBid = msg.value;
        slot.currentBidder = msg.sender;
        bidPlacedAt[slotId] = block.timestamp;

        emit BidPlaced(slotId, msg.sender, msg.value);
    }

    /// @notice Withdraw refund from being outbid (pull pattern)
    function withdrawRefund() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NoPendingWithdrawal();

        pendingWithdrawals[msg.sender] = 0;

        (bool sent,) = msg.sender.call{value: amount}("");
        if (!sent) revert TransferFailed();

        emit RefundWithdrawn(msg.sender, amount);
    }

    /// @notice Cancel a bid after cooldown (slot deactivated) or expiry.
    /// @dev AD-01 + AD-03 hardening: while the slot is still `active`, the winning
    ///      bidder must wait the full BID_EXPIRY (30d) before rescinding. Otherwise
    ///      an adversary could park a high bid to lock out competitors and then
    ///      withdraw after only BID_CANCEL_COOLDOWN (3d). Once the creator has
    ///      deactivated the slot, the shorter cooldown applies so locked funds
    ///      aren't trapped for 30 days.
    function cancelBid(uint256 slotId) external nonReentrant {
        AdSlot storage slot = adSlots[slotId];
        require(msg.sender == slot.currentBidder, "Not current bidder");
        uint256 deadline = slot.active
            ? bidPlacedAt[slotId] + BID_EXPIRY
            : bidPlacedAt[slotId] + BID_CANCEL_COOLDOWN;
        require(block.timestamp >= deadline, "Cooldown not elapsed");
        uint256 amount = slot.currentBid;
        slot.currentBid = 0;
        slot.currentBidder = address(0);
        bidPlacedAt[slotId] = 0;
        pendingWithdrawals[msg.sender] += amount;
        emit BidCancelled(slotId, msg.sender, amount);
    }

    /// @notice Accept winning bid and activate sponsorship
    function acceptBid(uint256 slotId)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 sponsorshipId)
    {
        AdSlot storage slot = adSlots[slotId];
        address liveCreator = _currentCreator(slot.universeId);
        require(msg.sender == liveCreator || msg.sender == platform, "Not authorized");
        require(slot.currentBidder != address(0), "No bids");
        if (slot.episodesRemaining == 0) revert NoImpressionsRemaining();
        if (_slotHasActiveSponsorship(slotId)) revert SlotAlreadySponsored();
        // W2: a stale bid cannot be accepted once its bidder may cancel it.
        if (block.timestamp >= bidPlacedAt[slotId] + BID_EXPIRY) revert BidExpired();

        address bidder = slot.currentBidder;
        uint256 bidAmount = slot.currentBid;

        slot.currentBid = 0;
        slot.currentBidder = address(0);
        bidPlacedAt[slotId] = 0;

        sponsorshipId = nextSponsorshipId++;
        sponsorships[sponsorshipId] = Sponsorship({
            id: sponsorshipId,
            adSlotId: slotId,
            sponsor: bidder,
            totalPaid: bidAmount,
            impressions: 0,
            startedAt: block.timestamp,
            active: true
        });
        activeSponsorshipOfSlot[slotId] = sponsorshipId + 1;

        // W2: the bid stays in escrow. The creator is paid as impressions are
        // delivered (releaseEscrow); whatever is undelivered after
        // FULFILLMENT_WINDOW goes back to the sponsor (settleExpired).
        sponsorshipEscrow[sponsorshipId] = SponsorshipEscrow({
            released: 0, episodesAtStart: uint64(slot.episodesRemaining), settled: false
        });

        emit SponsorshipActivated(sponsorshipId, slotId, bidder);
    }

    /// @notice Amount of a sponsorship's escrow the creator has earned so far.
    function earnedOf(uint256 sponsorshipId) public view returns (uint256) {
        SponsorshipEscrow storage e = sponsorshipEscrow[sponsorshipId];
        uint256 eps = e.episodesAtStart;
        if (eps == 0) return 0;
        Sponsorship storage sp = sponsorships[sponsorshipId];
        uint256 delivered = sp.impressions < eps ? sp.impressions : eps;
        return (sp.totalPaid * delivered) / eps;
    }

    /// @notice Pay the creator for impressions delivered so far. Anyone may
    ///         call; funds only ever go to the universe's current owner.
    function releaseEscrow(uint256 sponsorshipId) external nonReentrant whenNotPaused {
        SponsorshipEscrow storage e = sponsorshipEscrow[sponsorshipId];
        if (e.episodesAtStart == 0 || e.settled) revert NoEscrow();
        uint256 owed = earnedOf(sponsorshipId) - e.released;
        if (owed == 0) revert NothingToRelease();
        e.released += uint128(owed);
        if (e.released >= sponsorships[sponsorshipId].totalPaid) e.settled = true;
        _payCreator(sponsorshipId, owed);
    }

    /// @notice Settle a sponsorship that did not deliver within
    ///         FULFILLMENT_WINDOW. Deterministic: the creator is paid for
    ///         delivered impressions, the sponsor is credited the remainder
    ///         (withdrawRefund), and the slot is freed. Anyone may call.
    function settleExpired(uint256 sponsorshipId) external nonReentrant {
        Sponsorship storage sp = sponsorships[sponsorshipId];
        SponsorshipEscrow storage e = sponsorshipEscrow[sponsorshipId];
        if (e.episodesAtStart == 0 || e.settled) revert NoEscrow();
        if (!sp.active) revert SponsorshipNotActive();
        if (block.timestamp < sp.startedAt + FULFILLMENT_WINDOW) revert FulfillmentWindowOpen();

        uint256 earned = earnedOf(sponsorshipId);
        uint256 owed = earned - e.released;
        uint256 refund = sp.totalPaid - earned;

        sp.active = false;
        e.settled = true;
        e.released = uint128(earned);
        uint256 slotId = sp.adSlotId;
        if (activeSponsorshipOfSlot[slotId] == sponsorshipId + 1) {
            activeSponsorshipOfSlot[slotId] = 0;
        }
        if (refund > 0) pendingWithdrawals[sp.sponsor] += refund;

        emit SponsorshipRefunded(sponsorshipId, sp.sponsor, refund, earned);
        if (owed > 0) _payCreator(sponsorshipId, owed);
    }

    function _payCreator(uint256 sponsorshipId, uint256 amount) internal {
        address creator = _currentCreator(adSlots[sponsorships[sponsorshipId].adSlotId].universeId);
        emit EscrowReleased(sponsorshipId, creator, amount);
        paymentRouter.route{value: amount}(creator, platformFeeBps);
    }

    /// @dev The upgrade that added `activeSponsorshipOfSlot` leaves it empty
    ///      for sponsorships that already exist. Those must still block a
    ///      second sale until they finish.
    function _slotHasActiveSponsorship(uint256 slotId) internal view returns (bool) {
        uint256 packed = activeSponsorshipOfSlot[slotId];
        if (packed != 0) return sponsorships[packed - 1].active;
        uint256 n = nextSponsorshipId;
        for (uint256 i = 0; i < n;) {
            Sponsorship storage sp = sponsorships[i];
            if (sp.active && sp.adSlotId == slotId) return true;
            unchecked {
                ++i;
            }
        }
        return false;
    }

    /// @notice Record an ad impression (called by platform per episode)
    /// @dev AD-02: `episodesRemaining` is now guaranteed > 0 at slot
    ///      creation (capped by `MAX_EPISODES_PER_SLOT`), so this function
    ///      can no longer be looped indefinitely against a 0-cap slot.
    ///      Reverts when the slot's impression budget is exhausted instead
    ///      of silently incrementing — gives the sponsor an explicit
    ///      "your campaign hit its cap" signal rather than letting the
    ///      platform overshoot.
    function recordImpression(uint256 sponsorshipId) external onlyPlatform {
        Sponsorship storage sp = sponsorships[sponsorshipId];
        AdSlot storage slot = adSlots[sp.adSlotId];
        if (!sp.active || slot.episodesRemaining == 0) revert SlotNotActive();

        sp.impressions++;
        slot.episodesRemaining--;
        if (slot.episodesRemaining == 0) {
            sp.active = false;
        }

        emit ImpressionRecorded(sponsorshipId, sp.impressions);
    }

    /// @notice Batch impression recording — A5 from prd-ad-placements.md.
    ///         Server cron aggregates the previous hour's impression counts
    ///         per sponsorship and sends one tx instead of per-call. Caps
    ///         each entry at the slot's remaining episode budget so a stale
    ///         off-chain counter can't over-debit the slot.
    function recordImpressionsBatch(uint256[] calldata sponsorshipIds, uint256[] calldata counts)
        external
        onlyPlatform
    {
        if (sponsorshipIds.length != counts.length) revert SlotNotActive();
        for (uint256 i = 0; i < sponsorshipIds.length; i++) {
            uint256 sId = sponsorshipIds[i];
            uint256 add = counts[i];
            if (add == 0) continue;

            Sponsorship storage sp = sponsorships[sId];
            AdSlot storage slot = adSlots[sp.adSlotId];
            if (!sp.active || slot.episodesRemaining == 0) continue;

            if (add > slot.episodesRemaining) {
                revert BatchImpressionCapExceeded(sId, add, slot.episodesRemaining);
            }
            sp.impressions += add;
            slot.episodesRemaining -= add;
            if (slot.episodesRemaining == 0) {
                sp.active = false;
            }
            emit ImpressionRecorded(sId, sp.impressions);
        }
    }

    /// @notice Get ad slots for a universe
    function getUniverseSlots(uint256 universeId) external view returns (uint256[] memory) {
        return universeSlots[universeId];
    }

    /// @notice Paginated ad slot query
    function getUniverseSlotsPaginated(uint256 universeId, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, uint256 total)
    {
        uint256[] storage all = universeSlots[universeId];
        total = all.length;
        if (offset >= total) return (new uint256[](0), total);
        uint256 end = offset + limit;
        if (end > total) end = total;
        ids = new uint256[](end - offset);
        for (uint256 i = offset; i < end; i++) {
            ids[i - offset] = all[i];
        }
    }

    /// @notice Get total slot count for a universe
    function getSlotCount(uint256 universeId) external view returns (uint256) {
        return universeSlots[universeId].length;
    }

    /// @notice Sponsorship currently entitled to this slot's impression budget.
    /// @dev One slot of the upgrade gap. A second active sponsorship was able
    ///      to buy the same episodes the first sponsor had already paid for.
    mapping(uint256 => uint256) public activeSponsorshipOfSlot;

    /// @notice W2 escrow bookkeeping per sponsorship. `episodesAtStart == 0`
    ///         marks a sponsorship from before escrow (already paid out).
    struct SponsorshipEscrow {
        uint128 released;
        uint64 episodesAtStart;
        bool settled;
    }

    /// @dev One more slot of the upgrade gap.
    mapping(uint256 => SponsorshipEscrow) public sponsorshipEscrow;

    /// @dev Reserved storage gap for future upgrades (M4). Reduced by 2.
    uint256[48] private __gap;
}
