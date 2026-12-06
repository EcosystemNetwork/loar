// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/token/ERC20/extensions/ERC20Permit.sol";
import {ERC20Votes} from "@openzeppelin/token/ERC20/extensions/ERC20Votes.sol";
import {Nonces} from "@openzeppelin/utils/Nonces.sol";
import {TimelockController} from "@openzeppelin/governance/TimelockController.sol";
import {IGovernor} from "@openzeppelin/governance/IGovernor.sol";
import {UniverseGovernor} from "../src/UniverseGovernor.sol";

contract QuorumVotesToken is ERC20, ERC20Permit, ERC20Votes {
    constructor() ERC20("TestVotes", "TVOTE") ERC20Permit("TestVotes") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override(ERC20, ERC20Votes) {
        super._update(from, to, value);
    }

    function nonces(address owner) public view override(ERC20Permit, Nonces) returns (uint256) {
        return super.nonces(owner);
    }
}

contract QuorumTarget {
    function ping() external {}
}

/// @notice A proposal that misses the early-life 20% quorum must stay Defeated
///         after the window ends. Quorum is a function of the proposal timepoint.
contract UniverseGovernorQuorumTest is Test {
    QuorumVotesToken internal token;
    TimelockController internal timelock;
    UniverseGovernor internal governor;

    uint256 internal constant TOTAL_SUPPLY = 1_000_000_000e18;
    uint256 internal constant VOTER_BALANCE = 120_000_000e18; // 12%
    uint256 internal constant EARLY_LIFE_BLOCKS = 1_296_000;

    address internal voter = address(0xBEEF);

    function setUp() public {
        vm.warp(1_700_000_000);
        token = new QuorumVotesToken();
        token.mint(voter, VOTER_BALANCE);
        token.mint(address(0xCAFE), TOTAL_SUPPLY - VOTER_BALANCE);

        address[] memory proposers = new address[](1);
        proposers[0] = address(this);
        address[] memory executors = new address[](1);
        executors[0] = address(0);
        timelock = new TimelockController(0, proposers, executors, address(this));
        governor = new UniverseGovernor(token, timelock, EARLY_LIFE_BLOCKS);
        timelock.grantRole(timelock.PROPOSER_ROLE(), address(governor));
        timelock.revokeRole(timelock.PROPOSER_ROLE(), address(this));

        vm.prank(voter);
        token.delegate(voter);
        vm.roll(block.number + 1);
    }

    function test_defeatedEarlyLifeProposalDoesNotResurrect() public {
        uint256 deployedAt = governor.deployedAtBlock();
        vm.roll(deployedAt + 864_000);

        vm.startPrank(voter);
        address[] memory targets = new address[](1);
        targets[0] = address(new QuorumTarget());
        uint256[] memory values = new uint256[](1);
        bytes[] memory calldatas = new bytes[](1);
        calldatas[0] = abi.encodeCall(QuorumTarget.ping, ());
        uint256 proposalId = governor.propose(targets, values, calldatas, "ping");
        vm.stopPrank();

        uint256 snapshot = governor.proposalSnapshot(proposalId);
        uint256 deadline = governor.proposalDeadline(proposalId);

        vm.roll(snapshot + 1);
        vm.prank(voter);
        governor.castVote(proposalId, 1);

        vm.roll(deadline + 1);
        assertEq(governor.quorum(snapshot), 200_000_000e18);
        assertEq(uint256(governor.state(proposalId)), uint256(IGovernor.ProposalState.Defeated));

        vm.roll(deployedAt + EARLY_LIFE_BLOCKS + 1);
        assertEq(governor.quorum(snapshot), 200_000_000e18);
        assertEq(uint256(governor.state(proposalId)), uint256(IGovernor.ProposalState.Defeated));

        vm.expectRevert();
        governor.queue(targets, values, calldatas, keccak256(bytes("ping")));
    }
}
