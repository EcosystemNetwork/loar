// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/proxy/ERC1967/ERC1967Proxy.sol";
import {CanonMarketplace} from "../src/revenue/CanonMarketplace.sol";
import {MockRightsRegistry} from "./mocks/MockRightsRegistry.sol";
import {MockPaymentRouter} from "./mocks/MockPaymentRouter.sol";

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

contract MockUniverseManager {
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

contract CanonMarketplaceSecurityTest is Test {
    CanonMarketplace public canon;
    MockRightsRegistry public rights;
    MockPaymentRouter public router;
    MockVotesToken public votesToken;
    MockUniverseManager public universeManager;

    address deployer = makeAddr("deployer");
    address platform = makeAddr("platform");
    address creator = makeAddr("creator");
    address voter1 = makeAddr("voter1");
    address licensee = makeAddr("licensee");

    uint256 constant MIN_FEE = 0.001 ether;
    uint256 constant LICENSE_FEE = 0.01 ether;
    uint256 constant VOTE_DURATION = 7 days;
    uint256 constant UNIVERSE_ID = 1;

    function setUp() public {
        vm.startPrank(deployer);
        rights = new MockRightsRegistry();
        router = new MockPaymentRouter(platform);
        votesToken = new MockVotesToken();
        universeManager = new MockUniverseManager();

        CanonMarketplace impl = new CanonMarketplace();
        canon = CanonMarketplace(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        CanonMarketplace.initialize,
                        (
                            platform,
                            address(rights),
                            address(router),
                            uint16(500),
                            uint16(300),
                            MIN_FEE,
                            VOTE_DURATION
                        )
                    )
                )
            )
        );
        canon.setUniverseManager(address(universeManager));
        universeManager.setUniverseToken(UNIVERSE_ID, address(votesToken));
        vm.stopPrank();

        votesToken.mint(voter1, 100_000e18);
        vm.deal(creator, 10 ether);
        vm.deal(licensee, 10 ether);
        vm.roll(20);
    }

    function _acceptSubmission() internal returns (uint256 subId) {
        bytes32 contentHash = keccak256("license-sec");
        rights.setContentCreator(contentHash, creator);
        vm.prank(creator);
        subId = canon.submit{value: MIN_FEE}(
            UNIVERSE_ID,
            address(votesToken),
            CanonMarketplace.SubmissionType.CHARACTER,
            contentHash,
            "ipfs://license"
        );
        vm.prank(voter1);
        canon.vote(subId, true);
        vm.warp(block.timestamp + VOTE_DURATION + 1);
        canon.finalize(subId);
    }

    function test_licenseCanon_revertsWhenFeeUnconfigured() public {
        uint256 subId = _acceptSubmission();
        vm.prank(licensee);
        vm.expectRevert(CanonMarketplace.LicenseFeeNotConfigured.selector);
        canon.licenseCanon{value: 0}(subId);
    }

    function test_licenseCanon_revertsOnZeroValueWhenMinFeeSet() public {
        uint256 subId = _acceptSubmission();
        vm.prank(deployer);
        canon.setMinLicenseFee(LICENSE_FEE);

        vm.prank(licensee);
        vm.expectRevert(CanonMarketplace.InsufficientFee.selector);
        canon.licenseCanon{value: 0}(subId);
    }

    function test_licenseCanon_chargesConfiguredFeeAndRefundsExcess() public {
        uint256 subId = _acceptSubmission();
        vm.prank(deployer);
        canon.setMinLicenseFee(LICENSE_FEE);

        uint256 before = licensee.balance;
        vm.prank(licensee);
        uint256 licenseId = canon.licenseCanon{value: LICENSE_FEE + 0.05 ether}(subId);

        (uint256 submissionId, address who, uint256 fee,) = canon.licenses(licenseId);
        assertEq(submissionId, subId);
        assertEq(who, licensee);
        assertEq(fee, LICENSE_FEE);
        assertEq(licensee.balance, before - LICENSE_FEE);
        uint256 submissionCreatorCut = MIN_FEE - ((MIN_FEE * 500) / 10_000);
        uint256 licenseCreatorCut = (LICENSE_FEE * 9700) / 10_000;
        assertEq(router.claimable(creator), submissionCreatorCut + licenseCreatorCut);
    }

    function test_licenseCanon_usesPerSubmissionFeeWhenHigher() public {
        uint256 subId = _acceptSubmission();
        vm.prank(deployer);
        canon.setMinLicenseFee(LICENSE_FEE);

        vm.prank(creator);
        canon.setSubmissionLicenseFee(subId, 0.03 ether);

        vm.prank(licensee);
        vm.expectRevert(CanonMarketplace.InsufficientFee.selector);
        canon.licenseCanon{value: LICENSE_FEE}(subId);

        vm.prank(licensee);
        uint256 licenseId = canon.licenseCanon{value: 0.03 ether}(subId);
        (,, uint256 fee,) = canon.licenses(licenseId);
        assertEq(fee, 0.03 ether);
    }
}
