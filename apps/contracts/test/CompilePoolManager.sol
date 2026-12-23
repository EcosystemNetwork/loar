// SPDX-License-Identifier: MIT
// Forces Foundry to compile Uniswap v4 PoolManager (pragma =0.8.26) so tests
// pinned to =0.8.30 can deploy it via vm.deployCode without importing it.
pragma solidity =0.8.26;

import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
