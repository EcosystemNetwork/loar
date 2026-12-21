// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/proxy/ERC1967/ERC1967Proxy.sol";
import {TalentAgentRegistry} from "../src/revenue/TalentAgentRegistry.sol";
import {ERC20} from "@openzeppelin/token/ERC20/ERC20.sol";

contract MockERC20 is ERC20 {
    constructor() ERC20("Mock", "MOCK") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract RevertingReceiver {
    receive() external payable {
        revert("no eth");
    }
}

contract TalentAgentRegistryTest is Test {
    TalentAgentRegistry registry;
    MockERC20 token;

    address owner = makeAddr("owner");
    address platform = makeAddr("platform");
    address treasury = makeAddr("treasury");
    address agent = makeAddr("agent");
    address creator = makeAddr("creator");

    bytes32 constant AGREEMENT = keccak256("agreement");

    function setUp() public {
        vm.startPrank(owner);
        TalentAgentRegistry impl = new TalentAgentRegistry();
        registry = TalentAgentRegistry(
            address(
                new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(
                        TalentAgentRegistry.initialize, (platform, treasury, uint16(1000))
                    )
                )
            )
        );
        vm.stopPrank();

        token = new MockERC20();
        vm.deal(platform, 100 ether);
        token.mint(platform, 1_000e18);
        vm.prank(platform);
        token.approve(address(registry), type(uint256).max);
    }

    function _register(uint16 commissionBps) internal {
        vm.prank(platform);
        registry.registerAgreement(AGREEMENT, agent, creator, commissionBps);
    }

    function test_raisingPlatformFeeCannotZeroCreator() public {
        _register(4000); // 40% agent + 10% platform = 50%

        vm.prank(owner);
        registry.setPlatformFeeBps(5000); // would have been 40+50=90% before the clamp

        vm.prank(platform);
        registry.routeCommissionETH{value: 1 ether}(AGREEMENT, 1 ether, "test", bytes32(0));

        assertEq(agent.balance, 0.4 ether);
        assertEq(treasury.balance, 0.1 ether); // clamped to 10% so combined stays 50%
        assertEq(creator.balance, 0.5 ether);
    }

    function test_routeERC20_clampsCombinedFees() public {
        _register(4000);
        vm.prank(owner);
        registry.setPlatformFeeBps(5000);

        vm.prank(platform);
        registry.routeCommissionERC20(AGREEMENT, address(token), 100e18, "test", bytes32(0));

        assertEq(token.balanceOf(agent), 40e18);
        assertEq(token.balanceOf(treasury), 10e18);
        assertEq(token.balanceOf(creator), 50e18);
    }

    function test_revertingAgentDoesNotDosPayouts() public {
        RevertingReceiver badAgent = new RevertingReceiver();
        vm.prank(platform);
        registry.registerAgreement(AGREEMENT, address(badAgent), creator, 2000);

        vm.prank(platform);
        registry.routeCommissionETH{value: 1 ether}(AGREEMENT, 1 ether, "test", bytes32(0));

        assertEq(creator.balance, 0.7 ether);
        assertEq(treasury.balance, 0.1 ether);
        assertEq(registry.pendingETH(address(badAgent)), 0.2 ether);
        assertEq(address(badAgent).balance, 0);
    }

    function test_deferredETHCanBeClaimedToAnotherAddress() public {
        RevertingReceiver badAgent = new RevertingReceiver();
        vm.prank(platform);
        registry.registerAgreement(AGREEMENT, address(badAgent), creator, 2000);
        vm.prank(platform);
        registry.routeCommissionETH{value: 1 ether}(AGREEMENT, 1 ether, "test", bytes32(0));

        address payout = makeAddr("payout");
        vm.startPrank(address(badAgent));
        vm.expectRevert(TalentAgentRegistry.TransferFailed.selector);
        registry.claimPendingETH();
        vm.expectRevert(TalentAgentRegistry.ZeroAddress.selector);
        registry.claimPendingETHTo(address(0));

        registry.claimPendingETHTo(payout);
        assertEq(payout.balance, 0.2 ether);
        assertEq(registry.pendingETH(address(badAgent)), 0);

        vm.expectRevert(TalentAgentRegistry.NothingToClaim.selector);
        registry.claimPendingETHTo(payout);
        vm.stopPrank();
    }

    function test_claimPendingETH_onlyPaysTheCallersOwnBalance() public {
        RevertingReceiver badAgent = new RevertingReceiver();
        vm.prank(platform);
        registry.registerAgreement(AGREEMENT, address(badAgent), creator, 2000);
        vm.prank(platform);
        registry.routeCommissionETH{value: 1 ether}(AGREEMENT, 1 ether, "test", bytes32(0));

        vm.prank(creator);
        vm.expectRevert(TalentAgentRegistry.NothingToClaim.selector);
        registry.claimPendingETHTo(creator);
    }
}
