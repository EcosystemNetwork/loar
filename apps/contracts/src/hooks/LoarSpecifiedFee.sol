// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

/// @title LoarSpecifiedFee
/// @notice Protocol fee taken from a swap's specified amount, without truncating int256 to int128.
/// @dev An explicit int128 cast keeps only the low 128 bits. A specified amount chosen so the
///      fee equals 2^128 truncates to 0 and the swap pays no protocol fee. Values that do not
///      fit in int128 revert instead.
library LoarSpecifiedFee {
    error NegativeFee();
    error FeeOverflow();

    /// @param negateSpecified True for the exact-input buy path, which multiplies a negative
    ///        amountSpecified by a negated fee rate so the fee itself is positive.
    function quote(int256 amountSpecified, uint128 scaledProtocolFee, bool negateSpecified)
        internal
        pure
        returns (int128)
    {
        int256 scaled = int256(uint256(scaledProtocolFee));
        int256 signed = negateSpecified ? -scaled : scaled;
        int256 raw = (amountSpecified * signed) / 1e18;
        if (raw < 0) revert NegativeFee();
        if (raw > int256(type(int128).max)) revert FeeOverflow();
        return int128(raw);
    }
}
