// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {ILoarLpLocker} from "./ILoarLpLocker.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

/// @title ILoarLpLockerMultiple
/// @notice Extended LP locker interface supporting multiple tick-range positions and admin-managed reward recipients.
interface ILoarLpLockerMultiple is ILoarLpLocker {
    error Unauthorized();
    error MismatchedRewardArrays();
    error InvalidRewardBps();
    error ZeroRewardAddress();
    error ZeroRewardAmount();
    error TooManyRewardParticipants();
    error NoRewardRecipients();
    error TokenAlreadyHasRewards();
    error TicksBackwards();
    error TicksOutOfTickBounds();
    error TicksNotMultipleOfTickSpacing();
    error TickRangeLowerThanStartingTick();
    /// @notice Two-sided liquidity must strictly contain the starting tick.
    ///         A range that only touches the price deposits one token and strands the other.
    error TickRangeMustStraddlePrice();
    error InvalidPositionBps();
    error MismatchedPositionInfos();
    error NoPositions();
    error TooManyPositions();
    error RewardChangeNotRequested();
    error RewardChangeDelayNotMet();

    event Received(address indexed from, uint256 positionId);
    event RewardRecipientUpdated(
        address indexed token,
        uint256 indexed rewardIndex,
        address oldRecipient,
        address newRecipient
    );
    event RewardAdminUpdated(
        address indexed token, uint256 indexed rewardIndex, address oldAdmin, address newAdmin
    );
    event RewardRecipientChangeRequested(
        address indexed token,
        uint256 indexed rewardIndex,
        address newRecipient,
        uint256 effectiveAt
    );
    event RewardAdminChangeRequested(
        address indexed token, uint256 indexed rewardIndex, address newAdmin, uint256 effectiveAt
    );

    function requestRewardAdminChange(address token, uint256 rewardIndex, address newAdmin) external;

    function executeRewardAdminChange(address token, uint256 rewardIndex) external;

    function requestRewardRecipientChange(address token, uint256 rewardIndex, address newRecipient)
        external;

    function executeRewardRecipientChange(address token, uint256 rewardIndex) external;
}
