// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {IERC721} from "@openzeppelin/interfaces/IERC721.sol";
import {IERC1155} from "@openzeppelin/interfaces/IERC1155.sol";
import {IERC165} from "@openzeppelin/interfaces/IERC165.sol";
import {IERC2981} from "@openzeppelin/interfaces/IERC2981.sol";
import {ReentrancyGuard} from "@openzeppelin/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/access/Ownable.sol";
import {IPaymentRouter} from "../interfaces/IPaymentRouter.sol";
import {IRightsRegistry} from "../interfaces/IRightsRegistry.sol";

/// @title SlopMarket
/// @notice Direct peer-to-peer marketplace for all LOAR entity tokens.
///         No governance vote, no curation — list any ERC-721 or ERC-1155
///         token from the LOAR ecosystem (or any compliant contract) for sale.
///
///         Supported token contracts:
///           ERC-721  — CharacterNFT, EntityNFT, StructuralDeed, EpisodeNFT
///           ERC-1155 — EntityEditionNFT, EpisodeEditionCollection
///
///         Payment flows through PaymentRouter:
///           seller receives (1 - platformFeeBps) of sale price
///           platform treasury receives platformFeeBps cut
///
///         Sellers must approve this contract (setApprovalForAll or approve)
///         before listing. Tokens are transferred at point of sale, not on list.
contract SlopMarket is ReentrancyGuard, Ownable {
    enum TokenStandard {
        ERC721,
        ERC1155
    }

    struct Listing {
        address seller;
        address tokenContract;
        uint256 tokenId;
        TokenStandard standard;
        uint256 amount; // always 1 for ERC721; remaining stock for ERC1155
        uint256 pricePerUnit; // ETH per 1 token unit
        bool active;
    }

    bytes4 private constant ERC721_IFACE = 0x80ac58cd;
    bytes4 private constant ERC1155_IFACE = 0xd9b67a26;

    uint256 public nextListingId;
    mapping(uint256 => Listing) public listings;

    // seller => listingIds
    mapping(address => uint256[]) private _sellerListings;

    // tokenContract => tokenId => active listingId + 1 (0 = none)
    // Prevents double-listing the same ERC721 token
    mapping(address => mapping(uint256 => uint256)) public activeERC721Listing;

    address public immutable platform;
    IPaymentRouter public paymentRouter;
    IRightsRegistry public immutable rightsRegistry;
    uint16 public platformFeeBps;

    event Listed(
        uint256 indexed listingId,
        address indexed seller,
        address indexed tokenContract,
        uint256 tokenId,
        TokenStandard standard,
        uint256 amount,
        uint256 pricePerUnit
    );
    event Sale(uint256 indexed listingId, address indexed buyer, uint256 amount, uint256 totalPaid);
    event Delisted(uint256 indexed listingId);
    event PlatformFeeUpdated(uint16 newFeeBps);

    error NotSeller();
    error ListingNotActive();
    error InsufficientPayment();
    error UnsupportedTokenStandard();
    error InvalidAmount();
    error NotEnoughStock();
    error AlreadyListed();
    error NotTokenOwner();
    error NotApproved();
    error RefundFailed();
    error FeeTooHigh();
    error ContentNotMonetizable();
    error ContentHashUnbound();
    /// @notice A malicious ERC-2981 returned a royalty > totalPrice. SC-4.
    error RoyaltyExceedsPrice();
    error TokenContractNotAllowed();
    error RoyaltyTooHigh();

    uint16 public constant MAX_FEE_BPS = 5000;
    /// @notice Cap on ERC-2981 royalties so a token cannot consume the sale
    ///         and skip `platformFeeBps`. Matches LOAR NFT `MAX_FEE_BPS`.
    uint16 public constant MAX_ROYALTY_BPS = 5000;

    /// @notice Owner-managed allowlist of ERC-721 / ERC-1155 contracts that
    ///         may be listed. Untrusted tokens can spoof `contentHashOf` and
    ///         `royaltyInfo`.
    mapping(address => bool) public allowedTokenContracts;

    event TokenContractAllowlistUpdated(address indexed tokenContract, bool allowed);

    constructor(
        address _platform,
        address _paymentRouter,
        address _rightsRegistry,
        uint16 _platformFeeBps
    ) Ownable(msg.sender) {
        if (_platformFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        platform = _platform;
        paymentRouter = IPaymentRouter(_paymentRouter);
        rightsRegistry = IRightsRegistry(_rightsRegistry);
        platformFeeBps = _platformFeeBps;
    }

    // ---- Listing ----

    /// @notice List an ERC-721 or ERC-1155 token for sale at a fixed price
    /// @param tokenContract Address of the NFT contract
    /// @param tokenId       Token ID to sell
    /// @param amount        Units to sell (must be 1 for ERC-721)
    /// @param pricePerUnit  ETH price per single unit
    /// @param contentHash   Content hash for rights check (required if pricePerUnit > 0)
    function list(
        address tokenContract,
        uint256 tokenId,
        uint256 amount,
        uint256 pricePerUnit,
        bytes32 contentHash
    ) external returns (uint256 listingId) {
        if (amount == 0) revert InvalidAmount();
        if (!allowedTokenContracts[tokenContract]) revert TokenContractNotAllowed();
        TokenStandard std = _detectStandard(tokenContract);

        // Paid listings use the hash the token itself reports. A caller-supplied
        // hash let frozen or FUN tokens pass by naming some other monetizable hash.
        if (pricePerUnit > 0) {
            bytes32 bound = _contentHashOf(tokenContract, tokenId);
            if (contentHash != bound) revert ContentHashUnbound();
            if (!rightsRegistry.isMonetizable(bound)) revert ContentNotMonetizable();
        }

        if (std == TokenStandard.ERC721) {
            if (amount != 1) revert InvalidAmount();
            if (IERC721(tokenContract).ownerOf(tokenId) != msg.sender) revert NotTokenOwner();
            if (
                !IERC721(tokenContract).isApprovedForAll(msg.sender, address(this))
                    && IERC721(tokenContract).getApproved(tokenId) != address(this)
            ) revert NotApproved();
            // Prevent the same ERC721 token being listed twice
            if (activeERC721Listing[tokenContract][tokenId] != 0) revert AlreadyListed();
        } else {
            if (IERC1155(tokenContract).balanceOf(msg.sender, tokenId) < amount) {
                revert NotEnoughStock();
            }
            if (!IERC1155(tokenContract).isApprovedForAll(msg.sender, address(this))) {
                revert NotApproved();
            }
        }

        listingId = nextListingId++;

        listings[listingId] = Listing({
            seller: msg.sender,
            tokenContract: tokenContract,
            tokenId: tokenId,
            standard: std,
            amount: amount,
            pricePerUnit: pricePerUnit,
            active: true
        });

        _sellerListings[msg.sender].push(listingId);

        if (std == TokenStandard.ERC721) {
            activeERC721Listing[tokenContract][tokenId] = listingId + 1;
        }

        emit Listed(listingId, msg.sender, tokenContract, tokenId, std, amount, pricePerUnit);
    }

    // ---- Buying ----

    /// @notice Buy `amount` units from an active listing
    /// @param listingId Listing to purchase from
    /// @param amount    Number of units to buy (must be 1 for ERC-721 listings)
    function buy(uint256 listingId, uint256 amount) external payable nonReentrant {
        Listing storage l = listings[listingId];
        if (!l.active) revert ListingNotActive();
        if (amount == 0 || amount > l.amount) revert NotEnoughStock();
        // Live RightsRegistry check: a token frozen after it was listed must not sell.
        if (l.pricePerUnit > 0) {
            if (!rightsRegistry.isMonetizable(_contentHashOf(l.tokenContract, l.tokenId))) {
                revert ContentNotMonetizable();
            }
        }

        uint256 totalPrice = l.pricePerUnit * amount;
        if (msg.value < totalPrice) revert InsufficientPayment();

        // Update state before transfers (checks-effects-interactions)
        if (l.standard == TokenStandard.ERC721) {
            l.active = false;
            activeERC721Listing[l.tokenContract][l.tokenId] = 0;
        } else {
            l.amount -= amount;
            if (l.amount == 0) l.active = false;
        }

        // Transfer tokens
        if (l.standard == TokenStandard.ERC721) {
            IERC721(l.tokenContract).safeTransferFrom(l.seller, msg.sender, l.tokenId);
        } else {
            IERC1155(l.tokenContract).safeTransferFrom(l.seller, msg.sender, l.tokenId, amount, "");
        }

        // MARKET-01: Honor ERC2981 creator royalties
        (address royaltyReceiver, uint256 royaltyAmount) = (address(0), 0);
        try IERC2981(l.tokenContract).royaltyInfo(l.tokenId, totalPrice) returns (
            address receiver, uint256 royaltyAmt
        ) {
            royaltyReceiver = receiver;
            royaltyAmount = royaltyAmt;
        } catch {}

        // SC-4: previously, when `royaltyReceiver == l.seller`, the entire
        // branch collapsed into the `else` and the seller was routed the full
        // `totalPrice` — the ERC-2981 "royalty" was paid implicitly on top of
        // the seller payout, double-counting when listed through a malicious
        // token that returns an inflated royaltyAmount. Two defenses:
        //   1. Clamp royalty to <= totalPrice (otherwise it reverts under
        //      solidity 0.8 on the subtraction, but we want a clean error).
        //   2. When `royaltyReceiver == seller`, still subtract royaltyAmount
        //      from the seller payout so the net payout never exceeds
        //      totalPrice, then pay the royalty leg directly (same seller).
        if (royaltyAmount > totalPrice) revert RoyaltyExceedsPrice();
        uint256 maxRoyalty = (totalPrice * uint256(MAX_ROYALTY_BPS)) / 10_000;
        if (royaltyAmount > maxRoyalty) revert RoyaltyTooHigh();
        if (royaltyAmount > 0 && royaltyReceiver != address(0)) {
            uint256 sellerAmount = totalPrice - royaltyAmount;
            // Seller remainder is always > 0 under MAX_ROYALTY_BPS < 100%, so
            // platformFeeBps is applied to a non-zero seller leg.
            if (sellerAmount > 0) {
                // slither-disable-next-line arbitrary-send-eth
                paymentRouter.route{value: sellerAmount}(l.seller, platformFeeBps);
            }
            // Royalty leg does NOT take platform fee (matches prior semantics).
            // slither-disable-next-line arbitrary-send-eth
            paymentRouter.route{value: royaltyAmount}(royaltyReceiver, 0);
        } else {
            // slither-disable-next-line arbitrary-send-eth
            paymentRouter.route{value: totalPrice}(l.seller, platformFeeBps);
        }

        // Refund overpayment
        uint256 overpaid = msg.value - totalPrice;
        if (overpaid > 0) {
            (bool ok,) = msg.sender.call{value: overpaid}("");
            if (!ok) revert RefundFailed();
        }

        emit Sale(listingId, msg.sender, amount, totalPrice);
    }

    // ---- Delisting ----

    /// @notice Seller cancels their listing
    function delist(uint256 listingId) external {
        Listing storage l = listings[listingId];
        if (l.seller != msg.sender) revert NotSeller();
        if (!l.active) revert ListingNotActive();

        l.active = false;

        if (l.standard == TokenStandard.ERC721) {
            activeERC721Listing[l.tokenContract][l.tokenId] = 0;
        }

        emit Delisted(listingId);
    }

    // ---- Views ----

    function getSellerListings(address seller) external view returns (uint256[] memory) {
        return _sellerListings[seller];
    }

    /// @notice Returns all active listing IDs for a seller (filtered client-side via active flag)
    function getListing(uint256 listingId) external view returns (Listing memory) {
        return listings[listingId];
    }

    // ---- Admin ----

    function setPlatformFee(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        platformFeeBps = newFeeBps;
        emit PlatformFeeUpdated(newFeeBps);
    }

    /// @notice Allow or revoke an NFT contract for listing.
    function setAllowedTokenContract(address tokenContract, bool allowed) external onlyOwner {
        if (tokenContract == address(0)) revert ZeroAddress();
        allowedTokenContracts[tokenContract] = allowed;
        emit TokenContractAllowlistUpdated(tokenContract, allowed);
    }

    error ZeroAddress();

    function _contentHashOf(address tokenContract, uint256 tokenId)
        internal
        view
        returns (bytes32)
    {
        (bool ok, bytes memory data) = tokenContract.staticcall(
            abi.encodeWithSignature("contentHashOf(uint256)", tokenId)
        );
        if (!ok || data.length < 32) revert ContentHashUnbound();
        bytes32 hash = abi.decode(data, (bytes32));
        if (hash == bytes32(0)) revert ContentHashUnbound();
        return hash;
    }

    function setPaymentRouter(address newRouter) external onlyOwner {
        if (newRouter == address(0)) revert ZeroAddress();
        paymentRouter = IPaymentRouter(newRouter);
    }

    // ---- Internals ----

    function _detectStandard(address tokenContract) internal view returns (TokenStandard) {
        try IERC165(tokenContract).supportsInterface(ERC721_IFACE) returns (bool yes) {
            if (yes) return TokenStandard.ERC721;
        } catch {}
        try IERC165(tokenContract).supportsInterface(ERC1155_IFACE) returns (bool yes) {
            if (yes) return TokenStandard.ERC1155;
        } catch {}
        revert UnsupportedTokenStandard();
    }
}
