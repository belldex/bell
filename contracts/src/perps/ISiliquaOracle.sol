// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Read surface of Siliqua's GRI oracle used by BELL Perps.
interface ISiliquaOracle {
    function getSlot(bytes32 indexId, uint64 timestamp)
        external
        view
        returns (
            bool finalized,
            uint256 value,
            uint8 sources,
            uint32 methodologyVersion,
            uint64 finalizedAt,
            uint8 keptCount
        );

    function latest(bytes32 indexId) external view returns (uint64 timestamp, uint256 value);
}
