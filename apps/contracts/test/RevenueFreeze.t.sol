// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/proxy/ERC1967/ERC1967Proxy.sol";
import {EntityEditionNFT} from "../src/revenue/EntityEditionNFT.sol";
import {EpisodeEditionCollection} from "../src/revenue/EpisodeEditionCollection.sol";
import {EpisodeNFT} from "../src/revenue/EpisodeNFT.sol";
import {IRightsRegistry} from "../src/interfaces/IRightsRegistry.sol";
import {MockRightsRegistry} from "./mocks/MockRightsRegistry.sol";
import {MockPaymentRouter} from "./mocks/MockPaymentRouter.sol";

/// @notice W2: content frozen in RightsRegistry after it was listed must not
///         keep selling. Each case lists while monetizable, freezes, then
///         expects the sale to revert.
contract RevenueFreezeTest is Test {
    MockRightsRegistry rights;
    MockPaymentRouter router;

    address platform = makeAddr("platform");
    address creator = makeAddr("creator");
    address buyer = makeAddr("buyer");

    bytes32 constant HASH = keccak256("w2-freeze-content");
    uint256 constant PRICE = 0.1 ether;

    function setUp() public {
        rights = new MockRightsRegistry();
        router = new MockPaymentRouter(makeAddr("treasury"));
        rights.setRights(HASH, IRightsRegistry.RightsType.ORIGINAL);
        rights.setContentCreator(HASH, creator);
        vm.deal(buyer, 10 ether);
    }

    function _freeze() internal {
        rights.setRights(HASH, IRightsRegistry.RightsType.FROZEN);
    }

    function test_entityEdition_freezeAfterListing_blocksMint() public {
        EntityEditionNFT impl = new EntityEditionNFT();
        EntityEditionNFT nft = EntityEditionNFT(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        EntityEditionNFT.initialize,
                        (1, platform, address(router), address(rights), 500, 500)
                    )
                )
            )
        );
        vm.prank(creator);
        uint256 id = nft.createEdition(
            1, EntityEditionNFT.EntityKind.THING, "x", HASH, PRICE, 0, "ipfs://x"
        );

        vm.prank(buyer);
        nft.mint{value: PRICE}(id, 1);

        _freeze();
        vm.prank(buyer);
        vm.expectRevert(EntityEditionNFT.ContentNotMonetizable.selector);
        nft.mint{value: PRICE}(id, 1);
    }

    function test_episodeEdition_freezeAfterListing_blocksMint() public {
        EpisodeEditionCollection impl = new EpisodeEditionCollection();
        EpisodeEditionCollection nft = EpisodeEditionCollection(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        EpisodeEditionCollection.initialize,
                        (1, platform, address(rights), address(router), 500, 500)
                    )
                )
            )
        );
        vm.prank(creator);
        uint256 id = nft.createEdition(1, HASH, PRICE, 0, "ipfs://x");

        vm.prank(buyer);
        nft.mint{value: PRICE}(id, 1);

        _freeze();
        vm.prank(buyer);
        vm.expectRevert(EpisodeEditionCollection.ContentNotMonetizable.selector);
        nft.mint{value: PRICE}(id, 1);
    }

    function test_episodeNFT_freezeAfterListing_blocksMint() public {
        EpisodeNFT impl = new EpisodeNFT();
        EpisodeNFT nft = EpisodeNFT(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        EpisodeNFT.initialize,
                        (platform, address(rights), address(router), 500, 500)
                    )
                )
            )
        );
        vm.prank(creator);
        uint256 id = nft.createEpisode(1, 1, HASH, PRICE, 0, "ipfs://x");

        vm.prank(buyer);
        nft.mint{value: PRICE}(id, "ipfs://t1");

        _freeze();
        vm.prank(buyer);
        vm.expectRevert(EpisodeNFT.ContentNotMonetizable.selector);
        nft.mint{value: PRICE}(id, "ipfs://t2");
    }
}
