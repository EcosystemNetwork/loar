// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {IRightsRegistry} from "../../src/interfaces/IRightsRegistry.sol";

contract MockRightsRegistry is IRightsRegistry {
    mapping(bytes32 => RightsType) public _rights;
    mapping(bytes32 => address) public contentCreator;
    bool public defaultMonetizable = true;
    address public defaultCreator;
    mapping(bytes32 => address) public creators;

    function contentCreator(bytes32 contentHash) external view returns (address) {
        address bound = creators[contentHash];
        return bound != address(0) ? bound : defaultCreator;
    }

    function setContentCreator(bytes32 contentHash, address who) external {
        creators[contentHash] = who;
    }

    function setDefaultCreator(address who) external {
        defaultCreator = who;
    }

    function setContentCreator(bytes32 contentHash, address creator) external {
        contentCreator[contentHash] = creator;
    }

    function rights(bytes32 contentHash) external view returns (RightsType) {
        return _rights[contentHash];
    }

    function setRights(bytes32 contentHash, RightsType rightsType) external {
        _rights[contentHash] = rightsType;
    }

    function requestFreeze(bytes32, string calldata) external {}
    function confirmFreeze(bytes32) external {}
    function emergencyFreeze(bytes32, string calldata) external {}
    function unfreeze(bytes32) external {}

    function isMonetizable(bytes32 contentHash) external view returns (bool) {
        RightsType r = _rights[contentHash];
        if (r == RightsType.UNSET) return defaultMonetizable;
        return r == RightsType.ORIGINAL || r == RightsType.LICENSED || r == RightsType.PUBLIC_DOMAIN;
    }

    function setDefaultMonetizable(bool v) external {
        defaultMonetizable = v;
    }
}
