// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {LoarSpecifiedFee} from "../src/hooks/LoarSpecifiedFee.sol";

contract FeeCaller {
    function quote(int256 amount, uint128 scaled, bool negate) external pure returns (int128) {
        return LoarSpecifiedFee.quote(amount, scaled, negate);
    }
}

contract LoarSpecifiedFeeTest is Test {
    FeeCaller caller = new FeeCaller();

    function test_normalExactInputFeeFitsInt128() public view {
        // pFee = 2000 → scaled = 2000e18 / 1_002_000
        uint128 scaled = uint128((uint256(2000) * 1e18) / (1_000_000 + 2000));
        int256 amount = -100 ether;
        int128 fee = caller.quote(amount, scaled, true);
        assertGt(fee, 0);
        assertEq(uint256(int256(fee)), (uint256(100 ether) * scaled) / 1e18);
    }

    function test_truncatingSpecifiedAmountReverts() public {
        // Q = amount * scaled / 1e18 == 2^128 truncates to 0 under an int128 cast.
        uint128 scaled = uint128((uint256(2000) * 1e18) / (1_000_000 + 2000));
        int256 amount = -int256(((uint256(1) << 128) * 1e18) / uint256(scaled));
        vm.expectRevert(LoarSpecifiedFee.FeeOverflow.selector);
        caller.quote(amount, scaled, true);
    }

    function test_negativeFeeReverts() public {
        uint128 scaled = 1e15;
        vm.expectRevert(LoarSpecifiedFee.NegativeFee.selector);
        caller.quote(int256(1 ether), scaled, true);
    }
}
