// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {ERC721Upgradeable} from "@openzeppelin-upgradeable/token/ERC721/ERC721Upgradeable.sol";
import {
    ERC721EnumerableUpgradeable
} from "@openzeppelin-upgradeable/token/ERC721/extensions/ERC721EnumerableUpgradeable.sol";
import {
    ERC721URIStorageUpgradeable
} from "@openzeppelin-upgradeable/token/ERC721/extensions/ERC721URIStorageUpgradeable.sol";
import {ERC2981Upgradeable} from "@openzeppelin-upgradeable/token/common/ERC2981Upgradeable.sol";
import {Initializable} from "@openzeppelin-upgradeable/proxy/utils/Initializable.sol";
import {
    ReentrancyGuardUpgradeable
} from "@openzeppelin-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin-upgradeable/utils/PausableUpgradeable.sol";
import {IRightsRegistry} from "../interfaces/IRightsRegistry.sol";
import {IPaymentRouter} from "../interfaces/IPaymentRouter.sol";

/// @title EpisodeNFT
/// @notice Mints AI-generated episodes as NFTs with ERC2981 royalties.
///         Each episode is tied to a universe node and earns royalties on resale.
contract EpisodeNFT is
    Initializable,
    ERC721EnumerableUpgradeable,
    ERC721URIStorageUpgradeable,
    ERC2981Upgradeable,
    ReentrancyGuardUpgradeable,
    PausableUpgradeable
{
    struct Episode {
        uint256 universeId;
        uint256 nodeId;
        bytes32 contentHash;
        address creator;
        uint256 mintPrice;
        uint256 maxSupply; // 0 = unlimited
        uint256 minted;
        bool active;
    }

    uint256 public nextEpisodeId;
    uint256 public nextTokenId;

    // episodeId => Episode
    mapping(uint256 => Episode) public episodes;
    // tokenId => episodeId
    mapping(uint256 => uint256) public tokenEpisode;

    address public platform;
    IRightsRegistry public rightsRegistry;
    IPaymentRouter public paymentRouter;
    uint16 public platformFeeBps; // basis points on primary sales
    uint16 public defaultRoyaltyBps; // secondary sale royalty

    // Universe governance token => whether it's recognized
    mapping(address => bool) public recognizedTokens;

    event EpisodeCreated(
        uint256 indexed episodeId,
        uint256 universeId,
        uint256 nodeId,
        address creator,
        uint256 mintPrice,
        uint256 maxSupply
    );
    event EpisodeMinted(
        uint256 indexed tokenId, uint256 indexed episodeId, address buyer, uint256 price
    );
    event EpisodeDeactivated(uint256 indexed episodeId);

    error NotCreator();
    error EpisodeNotActive();
    error MaxSupplyReached();
    error InsufficientPayment();
    error TransferFailed();
    error FeeTooHigh();
    error ContentNotMonetizable();
    error NotContentCreator();

    uint16 public constant MAX_FEE_BPS = 5000;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address _platform,
        address _rightsRegistry,
        address _paymentRouter,
        uint16 _platformFeeBps,
        uint16 _defaultRoyaltyBps
    ) external initializer {
        __ERC721_init("LOAR Episodes", "EPISODE");
        __ERC721Enumerable_init();
        __ERC721URIStorage_init();
        __ERC2981_init();
        __ReentrancyGuard_init();
        __Pausable_init();
        if (_platformFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        platform = _platform;
        rightsRegistry = IRightsRegistry(_rightsRegistry);
        paymentRouter = IPaymentRouter(_paymentRouter);
        platformFeeBps = _platformFeeBps;
        defaultRoyaltyBps = _defaultRoyaltyBps;
    }

    function pause() external {
        require(msg.sender == platform, "Not platform");
        _pause();
    }

    function unpause() external {
        require(msg.sender == platform, "Not platform");
        _unpause();
    }

    /// @notice Create a new episode listing from a universe node
    function createEpisode(
        uint256 universeId,
        uint256 nodeId,
        bytes32 contentHash,
        uint256 mintPrice,
        uint256 maxSupply,
        string calldata /* metadataURI */
    ) external whenNotPaused returns (uint256 episodeId) {
        if (!rightsRegistry.isMonetizable(contentHash)) revert ContentNotMonetizable();
        if (msg.sender != rightsRegistry.contentCreator(contentHash)) revert NotContentCreator();
        episodeId = nextEpisodeId++;

        episodes[episodeId] = Episode({
            universeId: universeId,
            nodeId: nodeId,
            contentHash: contentHash,
            creator: msg.sender,
            mintPrice: mintPrice,
            maxSupply: maxSupply,
            minted: 0,
            active: true
        });

        emit EpisodeCreated(episodeId, universeId, nodeId, msg.sender, mintPrice, maxSupply);
    }

    /// @notice Mint an episode NFT
    function mint(uint256 episodeId, string calldata tokenURI_)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 tokenId)
    {
        Episode storage ep = episodes[episodeId];
        if (!ep.active) revert EpisodeNotActive();
        // Live RightsRegistry check: a freeze after listing must stop sales.
        if (!rightsRegistry.isMonetizable(ep.contentHash)) revert ContentNotMonetizable();
        if (ep.maxSupply > 0 && ep.minted >= ep.maxSupply) revert MaxSupplyReached();
        uint256 mintPrice = ep.mintPrice;
        address creator = ep.creator;
        if (msg.value < mintPrice) revert InsufficientPayment();

        tokenId = nextTokenId++;
        ep.minted++;
        tokenEpisode[tokenId] = episodeId;

        _safeMint(msg.sender, tokenId);
        _setTokenURI(tokenId, tokenURI_);
        _setTokenRoyalty(tokenId, creator, defaultRoyaltyBps);

        // Route exact mint price through PaymentRouter; refund excess
        if (mintPrice > 0) {
            paymentRouter.route{value: mintPrice}(creator, platformFeeBps);
        }
        uint256 excess = msg.value - mintPrice;
        if (excess > 0) {
            (bool refunded,) = msg.sender.call{value: excess}("");
            if (!refunded) revert TransferFailed();
        }

        emit EpisodeMinted(tokenId, episodeId, msg.sender, mintPrice);
    }

    /// @notice Deactivate episode listing
    function deactivateEpisode(uint256 episodeId) external {
        if (episodes[episodeId].creator != msg.sender) revert NotCreator();
        episodes[episodeId].active = false;
        emit EpisodeDeactivated(episodeId);
    }

    /// @notice Update platform fee (only platform admin)
    function setPlatformFee(uint16 newFeeBps) external {
        require(msg.sender == platform, "Not platform");
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        platformFeeBps = newFeeBps;
    }

    // ---- Overrides ----

    function tokenURI(uint256 tokenId)
        public
        view
        override(ERC721Upgradeable, ERC721URIStorageUpgradeable)
        returns (string memory)
    {
        return super.tokenURI(tokenId);
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721EnumerableUpgradeable, ERC721URIStorageUpgradeable, ERC2981Upgradeable)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }

    function _update(address to, uint256 tokenId, address auth)
        internal
        override(ERC721Upgradeable, ERC721EnumerableUpgradeable)
        returns (address)
    {
        return super._update(to, tokenId, auth);
    }

    function _increaseBalance(address account, uint128 value)
        internal
        override(ERC721Upgradeable, ERC721EnumerableUpgradeable)
    {
        super._increaseBalance(account, value);
    }

    // ---- Storage gap ----

    uint256[50] private __gap;
}
