// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ISiliquaOracle} from "../ISiliquaOracle.sol";

/// @notice Testnet stand-in for SiliquaOracle: one feeder copies mainnet prints. It keeps the real
/// oracle's rules on timing and immutability. Not for mainnet.
contract MockSiliquaOracle is ISiliquaOracle {
    error NotFeeder();
    error BadSlot();

    struct Slot {
        uint256 value;
        uint8 sources;
        uint8 kept;
        uint64 finalizedAt;
    }

    address public immutable feeder;
    mapping(bytes32 => mapping(uint64 => Slot)) private _slots;
    mapping(bytes32 => uint64) private _latest;

    event SlotFinalized(bytes32 indexed indexId, uint64 timestamp, uint256 value);

    constructor(address feeder_) {
        feeder = feeder_;
    }

    function publish(bytes32 indexId, uint64 timestamp, uint256 value, uint8 sources, uint8 kept) external {
        if (msg.sender != feeder) revert NotFeeder();
        uint256 opens = uint256(timestamp) + 600;
        if (timestamp % 600 != 0 || value == 0 || block.timestamp < opens || block.timestamp > opens + 10 minutes) {
            revert BadSlot();
        }
        if (_slots[indexId][timestamp].finalizedAt != 0) revert BadSlot();
        _slots[indexId][timestamp] = Slot(value, sources, kept, uint64(block.timestamp));
        if (timestamp > _latest[indexId]) _latest[indexId] = timestamp;
        emit SlotFinalized(indexId, timestamp, value);
    }

    function getSlot(bytes32 indexId, uint64 timestamp)
        external
        view
        returns (bool, uint256, uint8, uint32, uint64, uint8)
    {
        Slot memory s = _slots[indexId][timestamp];
        return (s.finalizedAt != 0, s.value, s.sources, 10_000, s.finalizedAt, s.kept);
    }

    function latest(bytes32 indexId) external view returns (uint64 timestamp, uint256 value) {
        timestamp = _latest[indexId];
        value = _slots[indexId][timestamp].value;
    }
}
