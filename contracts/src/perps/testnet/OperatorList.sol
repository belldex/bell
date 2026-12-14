// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Testnet stand-in for Siliqua's operator set, which lives on mainnet.
contract OperatorList {
    mapping(address => bool) public isOperator;

    constructor(address[] memory operators) {
        for (uint256 i; i < operators.length; ++i) {
            isOperator[operators[i]] = true;
        }
    }
}
