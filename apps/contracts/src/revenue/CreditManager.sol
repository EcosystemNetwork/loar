// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Initializable} from "@openzeppelin-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin-upgradeable/access/OwnableUpgradeable.sol";
import {
    ReentrancyGuardUpgradeable
} from "@openzeppelin-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin-upgradeable/utils/PausableUpgradeable.sol";
import {IERC20} from "@openzeppelin/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/token/ERC20/utils/SafeERC20.sol";
import {IPaymentRouter} from "../interfaces/IPaymentRouter.sol";
import {IVotes} from "@openzeppelin/governance/utils/IVotes.sol";

/// @title CreditManager
/// @notice Manages AI generation credits with dual-margin pricing:
///         - Credit card / ETH / other crypto: 35% margin
///         - $LOAR token payments: 25% margin (incentivizes token use)
///
///         Credits are the internal unit for all generation actions.
///         1 credit = 1 unit of generation capacity (costs vary by action type).
contract CreditManager is
    Initializable,
    UUPSUpgradeable,
    OwnableUpgradeable,
    ReentrancyGuardUpgradeable,
    PausableUpgradeable
{
    using SafeERC20 for IERC20;

    // ── Structs ──────────────────────────────────────────────────

    struct CreditPackage {
        uint256 id;
        string name;
        uint256 credits;
        uint256 priceWei; // ETH price (35% margin baked in)
        uint256 priceLoar; // $LOAR price (25% margin baked in)
        uint256 bonusCredits; // extra credits as purchase incentive
        bool active;
    }

    struct UserCredits {
        uint256 balance;
        uint256 totalPurchased;
        uint256 totalSpent;
        uint256 totalBonusReceived;
    }

    // ── State ────────────────────────────────────────────────────

    IERC20 public loarToken;
    address public platform;
    address public treasury;
    IPaymentRouter public paymentRouter;

    uint256 public nextPackageId;
    mapping(uint256 => CreditPackage) public packages;
    mapping(address => UserCredits) public userCredits;

    // Holder discount: universe token address => discount in basis points
    // Applied when holder of a universe token purchases credits
    mapping(address => uint16) public holderDiscountBps;

    // Generation costs per type (in credits)
    mapping(bytes32 => uint256) public generationCosts;

    // Rate limiting for grantCredits (CREDIT-01)
    // NOTE: Defaults set in initialize(), not here — inline initializers don't execute in proxy context
    uint256 public dailyGrantLimit;
    uint256 public grantedToday;
    uint256 public currentGrantDay;
    uint256 public maxGrantPerUser;

    /// @notice CREDIT-06: Cumulative grants per user. Prevents the balance-based
    ///         cap from being reset by spending — previously a user could spend
    ///         credits to drop balance, then receive unlimited follow-on grants.
    mapping(address => uint256) public grantedPerUser;

    /// @notice Prior-block holding snapshot used when `token` has no `getPastVotes`.
    ///         `blockNumber` is the block of the snapshot; `balance` is the
    ///         caller's balance observed in that transaction.
    struct HolderDiscountCheckpoint {
        uint64 blockNumber;
        uint192 balance;
    }

    /// @dev Holder discounts for non-IVotes tokens require a snapshot from the
    ///      immediately preceding block. An older snapshot cannot be revived by
    ///      a purchase-time `balanceOf`, which a flash loan can satisfy.
    mapping(address => mapping(address => HolderDiscountCheckpoint)) public holderDiscountCheckpoint;

    // ── Margin constants (informational, actual margins baked into package prices) ──
    uint16 public constant FIAT_MARGIN_BPS = 3500; // 35%
    uint16 public constant LOAR_MARGIN_BPS = 2500; // 25%

    // ── Events ───────────────────────────────────────────────────

    event PackageCreated(
        uint256 indexed packageId, string name, uint256 credits, uint256 priceWei, uint256 priceLoar
    );
    event CreditsPurchasedWithEth(
        address indexed user, uint256 packageId, uint256 credits, uint256 bonus, uint256 paid
    );
    event CreditsPurchasedWithLoar(
        address indexed user, uint256 packageId, uint256 credits, uint256 bonus, uint256 loarPaid
    );
    event CreditsSpent(
        address indexed user, uint256 amount, string generationType, uint256 universeId
    );
    event CreditsGranted(address indexed user, uint256 amount, string reason);
    event GenerationCostUpdated(string genType, uint256 newCost);
    event PlatformUpdated(address indexed oldPlatform, address indexed newPlatform);
    event LoarTokenUpdated(address indexed oldToken, address indexed newToken);

    // ── Errors ───────────────────────────────────────────────────

    error InsufficientCredits();
    error InsufficientPayment();
    error InsufficientLoarBalance();
    error InsufficientLoarAllowance();
    error PackageNotActive();
    error NotPlatform();
    error TransferFailed();
    error ZeroAddress();
    error DailyGrantLimitExceeded();
    error MaxGrantPerUserExceeded();
    error PaymentRouterNotSet();
    error DiscountTooHigh();
    error ZeroAmount();
    error ZeroPrice();
    error BonusTooHigh();
    error UnknownGenerationType();
    error SpendAmountMismatch(uint256 amount, uint256 cost);

    modifier onlyPlatform() {
        _checkPlatform();
        _;
    }

    function _checkPlatform() internal view {
        if (msg.sender != platform) revert NotPlatform();
    }

    // ── Constructor ──────────────────────────────────────────────

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address _loarToken,
        address _platform,
        address _treasury,
        address _paymentRouter
    ) external initializer {
        __Ownable_init(msg.sender);
        __UUPSUpgradeable_init();
        __ReentrancyGuard_init();
        __Pausable_init();
        // loarToken can be address(0) initially — set later via updateLoarToken()
        if (_platform == address(0) || _treasury == address(0)) {
            revert ZeroAddress();
        }

        loarToken = IERC20(_loarToken);
        platform = _platform;
        treasury = _treasury;
        paymentRouter = IPaymentRouter(_paymentRouter);

        // Default generation costs (in credits)
        generationCosts[keccak256("image")] = 3;
        generationCosts[keccak256("video_draft")] = 5;
        generationCosts[keccak256("video_standard")] = 13;
        generationCosts[keccak256("video_premium")] = 35;
        generationCosts[keccak256("story")] = 5;
        generationCosts[keccak256("spinoff")] = 20;
        generationCosts[keccak256("character")] = 8;
        generationCosts[keccak256("scene")] = 15;
        generationCosts[keccak256("voiceover")] = 10;
        generationCosts[keccak256("caption")] = 2;

        // CREDIT-01: Set rate limits in initialize (inline initializers don't run in proxy)
        dailyGrantLimit = 100_000;
        maxGrantPerUser = 10_000;
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ── Package Management ───────────────────────────────────────

    /// @notice Create a credit purchase package with both ETH and $LOAR pricing
    /// @param name Display name (e.g., "Starter Pack")
    /// @param credits Base credits included
    /// @param priceWei ETH price (includes 35% margin)
    /// @param priceLoar $LOAR price (includes 25% margin)
    /// @param bonusCredits Additional bonus credits (loyalty incentive)
    function createPackage(
        string calldata name,
        uint256 credits,
        uint256 priceWei,
        uint256 priceLoar,
        uint256 bonusCredits
    ) external onlyPlatform returns (uint256 packageId) {
        // CREDIT-07: a zero-price package is a free mint that bypasses
        // grantCredits daily / per-user caps. Bonus is capped at 100% of
        // base credits so a 1-wei pack cannot dump unbounded credits.
        if (credits == 0) revert ZeroAmount();
        if (priceWei == 0 && priceLoar == 0) revert ZeroPrice();
        if (bonusCredits > credits) revert BonusTooHigh();

        packageId = nextPackageId++;
        packages[packageId] = CreditPackage({
            id: packageId,
            name: name,
            credits: credits,
            priceWei: priceWei,
            priceLoar: priceLoar,
            bonusCredits: bonusCredits,
            active: true
        });
        emit PackageCreated(packageId, name, credits, priceWei, priceLoar);
    }

    // ── Purchase with ETH (35% margin) ───────────────────────────

    /// @notice Buy credits with ETH. 35% platform margin.
    ///         If a holderDiscount is configured for a token and buyer holds that token,
    ///         they receive bonus credits proportional to the discount.
    function purchaseWithEth(uint256 packageId, address discountToken)
        external
        payable
        nonReentrant
        whenNotPaused
    {
        CreditPackage storage pkg = packages[packageId];
        if (!pkg.active) revert PackageNotActive();
        uint256 priceWei = pkg.priceWei;
        if (priceWei == 0) revert ZeroPrice();
        uint256 credits = pkg.credits;
        uint256 bonusCredits = pkg.bonusCredits;
        if (msg.value < priceWei) revert InsufficientPayment();

        uint256 bonusFromDiscount = 0;
        if (discountToken != address(0) && holderDiscountBps[discountToken] > 0) {
            if (_eligibleForHolderDiscount(discountToken, msg.sender)) {
                bonusFromDiscount = (credits * holderDiscountBps[discountToken]) / 10000;
            }
        }

        uint256 totalCredits = credits + bonusCredits + bonusFromDiscount;
        userCredits[msg.sender].balance += totalCredits;
        userCredits[msg.sender].totalPurchased += credits;
        userCredits[msg.sender].totalBonusReceived += bonusCredits + bonusFromDiscount;

        // Route exact price to treasury; refund overpayment
        paymentRouter.routeToTreasury{value: priceWei}();
        uint256 refund = msg.value - priceWei;
        if (refund > 0) {
            (bool sent,) = msg.sender.call{value: refund}("");
            if (!sent) revert TransferFailed();
        }

        emit CreditsPurchasedWithEth(
            msg.sender, packageId, credits, bonusCredits + bonusFromDiscount, priceWei
        );
    }

    /// @notice Buy credits with ETH (no holder discount).
    function purchaseWithEth(uint256 packageId) external payable nonReentrant whenNotPaused {
        CreditPackage storage pkg = packages[packageId];
        if (!pkg.active) revert PackageNotActive();
        uint256 priceWei = pkg.priceWei;
        if (priceWei == 0) revert ZeroPrice();
        uint256 credits = pkg.credits;
        uint256 bonusCredits = pkg.bonusCredits;
        if (msg.value < priceWei) revert InsufficientPayment();

        uint256 totalCredits = credits + bonusCredits;
        userCredits[msg.sender].balance += totalCredits;
        userCredits[msg.sender].totalPurchased += credits;
        userCredits[msg.sender].totalBonusReceived += bonusCredits;

        // Route exact price to treasury; refund overpayment
        paymentRouter.routeToTreasury{value: priceWei}();
        uint256 refund = msg.value - priceWei;
        if (refund > 0) {
            (bool sent,) = msg.sender.call{value: refund}("");
            if (!sent) revert TransferFailed();
        }

        emit CreditsPurchasedWithEth(msg.sender, packageId, credits, bonusCredits, priceWei);
    }

    // ── Purchase with $LOAR (25% margin) ─────────────────────────

    /// @notice Buy credits with $LOAR tokens. 25% platform margin.
    ///         User must approve this contract to spend their $LOAR first.
    function purchaseWithLoar(uint256 packageId) external nonReentrant whenNotPaused {
        CreditPackage storage pkg = packages[packageId];
        if (!pkg.active) revert PackageNotActive();

        uint256 loarAmount = pkg.priceLoar;
        if (loarAmount == 0) revert ZeroPrice();

        // Check balance and allowance
        if (loarToken.balanceOf(msg.sender) < loarAmount) revert InsufficientLoarBalance();
        if (loarToken.allowance(msg.sender, address(this)) < loarAmount) {
            revert InsufficientLoarAllowance();
        }

        // CREDIT-05: Require PaymentRouter — no fallback path that bypasses accounting
        if (address(paymentRouter) == address(0)) revert PaymentRouterNotSet();
        loarToken.safeTransferFrom(msg.sender, address(this), loarAmount);
        loarToken.forceApprove(address(paymentRouter), loarAmount);
        paymentRouter.routeLoarToTreasury(loarAmount);

        // $LOAR buyers get a bonus on top of the package bonus
        uint256 credits = pkg.credits;
        uint256 bonusCredits = pkg.bonusCredits;
        uint256 loarBonus = credits / 10; // Extra 10% credits for $LOAR payments
        uint256 totalCredits = credits + bonusCredits + loarBonus;

        userCredits[msg.sender].balance += totalCredits;
        userCredits[msg.sender].totalPurchased += credits;
        userCredits[msg.sender].totalBonusReceived += bonusCredits + loarBonus;

        emit CreditsPurchasedWithLoar(
            msg.sender, packageId, credits, bonusCredits + loarBonus, loarAmount
        );
    }

    // ── Spend Credits ────────────────────────────────────────────

    /// @notice Spend credits for AI generation (called by platform backend)
    function spendCredits(
        address user,
        uint256 amount,
        string calldata generationType,
        uint256 universeId
    ) external onlyPlatform whenNotPaused {
        // CREDIT-08: bind each debit to the owner-published generation cost
        // so a compromised platform key cannot drain an arbitrary balance
        // in a single call, and cannot invent a free-form spend amount.
        if (amount == 0) revert ZeroAmount();
        uint256 cost = generationCosts[keccak256(abi.encodePacked(generationType))];
        if (cost == 0) revert UnknownGenerationType();
        if (amount != cost) revert SpendAmountMismatch(amount, cost);

        if (userCredits[user].balance < amount) {
            revert InsufficientCredits();
        }

        userCredits[user].balance -= amount;
        userCredits[user].totalSpent += amount;

        emit CreditsSpent(user, amount, generationType, universeId);
    }

    // ── Grant Credits (quests, affiliates, promotions) ───────────

    /// @notice Grant free credits (rate-limited)
    function grantCredits(address user, uint256 amount, string calldata reason)
        external
        onlyPlatform
        whenNotPaused
    {
        // Daily rate limit reset
        uint256 today = block.timestamp / 1 days;
        if (today != currentGrantDay) {
            currentGrantDay = today;
            grantedToday = 0;
        }
        if (grantedToday + amount > dailyGrantLimit) revert DailyGrantLimitExceeded();
        grantedToday += amount;

        // CREDIT-06: Per-user cap on cumulative grants (not live balance) —
        // spending credits must not reset the cap.
        if (grantedPerUser[user] + amount > maxGrantPerUser) revert MaxGrantPerUserExceeded();
        grantedPerUser[user] += amount;

        userCredits[user].balance += amount;
        userCredits[user].totalPurchased += amount;

        emit CreditsGranted(user, amount, reason);
    }

    // ── Admin ────────────────────────────────────────────────────

    /// @dev Owner-only so a compromised platform key cannot raise a
    ///      generation cost to a user's full balance and drain it in one spend.
    function setGenerationCost(string calldata genType, uint256 cost) external onlyOwner {
        if (cost == 0) revert ZeroAmount();
        generationCosts[keccak256(abi.encodePacked(genType))] = cost;
        emit GenerationCostUpdated(genType, cost);
    }

    function setHolderDiscount(address token, uint16 discountBps) external onlyPlatform {
        if (discountBps > 5000) revert DiscountTooHigh();
        holderDiscountBps[token] = discountBps;
    }

    /// @notice Snapshot that the caller currently holds at least 1e18 of `token`.
    ///         The discount is granted only in the next block, and only while
    ///         that snapshot is the immediately preceding block.
    function checkpointHolderDiscount(address token) external {
        if (token == address(0)) revert ZeroAddress();
        uint256 bal = 0;
        try IERC20(token).balanceOf(msg.sender) returns (uint256 b) {
            bal = b;
        } catch {
            revert InsufficientPayment();
        }
        if (bal < 1e18) revert InsufficientPayment();
        uint192 stored = bal > type(uint192).max ? type(uint192).max : uint192(bal);
        holderDiscountCheckpoint[msg.sender][token] =
            HolderDiscountCheckpoint({blockNumber: uint64(block.number), balance: stored});
    }

    function setPlatform(address newPlatform) external onlyOwner {
        if (newPlatform == address(0)) revert ZeroAddress();
        address oldPlatform = platform;
        platform = newPlatform;
        emit PlatformUpdated(oldPlatform, newPlatform);
    }

    function setDailyGrantLimit(uint256 _limit) external onlyOwner {
        dailyGrantLimit = _limit;
    }

    function setMaxGrantPerUser(uint256 _limit) external onlyOwner {
        maxGrantPerUser = _limit;
    }

    function deactivatePackage(uint256 packageId) external onlyPlatform {
        packages[packageId].active = false;
    }

    /// @notice Retarget the $LOAR token used by `purchaseWithLoar`.
    /// @dev Owner-only. The platform key operates day-to-day credit flows
    ///      and must not be able to swap in an attacker-controlled token.
    function updateLoarToken(address newToken) external onlyOwner {
        if (newToken == address(0)) revert ZeroAddress();
        address oldToken = address(loarToken);
        loarToken = IERC20(newToken);
        emit LoarTokenUpdated(oldToken, newToken);
    }

    // ── View ─────────────────────────────────────────────────────

    function getBalance(address user) external view returns (uint256) {
        return userCredits[user].balance;
    }

    function getGenerationCost(string calldata genType) external view returns (uint256) {
        return generationCosts[keccak256(abi.encodePacked(genType))];
    }

    function getUserStats(address user)
        external
        view
        returns (
            uint256 balance,
            uint256 totalPurchased,
            uint256 totalSpent,
            uint256 totalBonusReceived
        )
    {
        UserCredits storage uc = userCredits[user];
        return (uc.balance, uc.totalPurchased, uc.totalSpent, uc.totalBonusReceived);
    }

    /// @dev Previous-block voting power, or a holding snapshot from the
    ///      immediately preceding block. Spot `balanceOf` is flash-loanable
    ///      and cannot qualify a stale snapshot.
    function _eligibleForHolderDiscount(address token, address account)
        internal
        view
        returns (bool)
    {
        if (block.number < 1) return false;
        try IVotes(token).getPastVotes(account, block.number - 1) returns (uint256 votes) {
            if (votes >= 1e18) return true;
        } catch {
            // Token does not implement IVotes — fall through to the checkpoint.
        }
        HolderDiscountCheckpoint memory checkpoint = holderDiscountCheckpoint[account][token];
        if (checkpoint.blockNumber != block.number - 1 || checkpoint.balance < 1e18) return false;
        try IERC20(token).balanceOf(account) returns (uint256 bal) {
            return bal >= 1e18;
        } catch {
            return false;
        }
    }

    /// @dev Reserved storage gap for future upgrades — reduced by 1 slot for
    ///      `grantedPerUser` and 1 slot for `holderDiscountCheckpoint`.
    uint256[47] private __gap;
}
