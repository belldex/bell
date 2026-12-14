// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ISiliquaOracle} from "./ISiliquaOracle.sol";

/// @title SiliquaAdapter
/// @notice Turns ten minute GRI slots into the few questions BELL Perps asks. Holds no state.
/// A slot is usable only when it is finalized with at least 2 kept operator values and at least
/// 5 price sources. `timestamp` is the start of the ten minutes the value was observed in.
contract SiliquaAdapter {
    enum Found {
        FOUND,
        PENDING,
        NONE
    }

    uint64 public constant SLOT = 600;
    /// @dev The oracle accepts reports until this long after a slot ends.
    uint64 public constant LATE_WINDOW = 600;
    uint256 public constant SCAN_SLOTS = 24;
    uint8 public constant MIN_SOURCES = 5;
    uint8 public constant MIN_KEPT = 2;

    ISiliquaOracle public immutable oracle;

    constructor(ISiliquaOracle oracle_) {
        oracle = oracle_;
    }

    function read(bytes32 indexId, uint64 slot) public view returns (bool usable, bool finalized, uint256 value) {
        uint8 sources;
        uint8 kept;
        (finalized, value, sources,,, kept) = oracle.getSlot(indexId, slot);
        usable = finalized && value != 0 && sources >= MIN_SOURCES && kept >= MIN_KEPT;
    }

    /// @notice The first usable print at or after `from`. The answer never changes once it is FOUND:
    /// every slot skipped on the way can no longer become usable.
    function priceFrom(bytes32 indexId, uint64 from) external view returns (Found, uint256 price, uint64 slot) {
        for (uint256 i; i < SCAN_SLOTS; ++i) {
            slot = from + uint64(i) * SLOT;
            if (block.timestamp < slot + SLOT) return (Found.PENDING, 0, slot);
            (bool usable, bool finalized, uint256 value) = read(indexId, slot);
            if (usable) return (Found.FOUND, value, slot);
            // Not final yet and the oracle would still accept it.
            if (!finalized && block.timestamp <= slot + SLOT + LATE_WINDOW) return (Found.PENDING, 0, slot);
        }
        return (Found.NONE, 0, slot);
    }

    /// @notice The newest usable print. `ok` is false when there is none within the scan range.
    function latest(bytes32 indexId) public view returns (bool ok, uint256 price, uint64 slot) {
        (uint64 newest,) = oracle.latest(indexId);
        if (newest == 0) return (false, 0, 0);
        (ok, price, slot) = _usableAtOrBefore(indexId, newest);
    }

    /// @notice True when two consecutive usable prints differ by more than `thresholdBps`, looking at
    /// the print at `slot` and `pairs` prints before it.
    function jumped(bytes32 indexId, uint64 slot, uint256 thresholdBps, uint256 pairs) external view returns (bool) {
        (bool ok, uint256 newer, uint64 at) = _usableAtOrBefore(indexId, slot);
        for (uint256 i; ok && i < pairs; ++i) {
            (bool found, uint256 older, uint64 olderAt) = _usableAtOrBefore(indexId, at - SLOT);
            if (!found) return false;
            uint256 distance = newer > older ? newer - older : older - newer;
            if (distance * 10_000 > older * thresholdBps) return true;
            (newer, at) = (older, olderAt);
        }
        return false;
    }

    function _usableAtOrBefore(bytes32 indexId, uint64 from)
        private
        view
        returns (bool ok, uint256 price, uint64 slot)
    {
        slot = from;
        for (uint256 i; i < SCAN_SLOTS; ++i) {
            (bool usable,, uint256 value) = read(indexId, slot);
            if (usable) return (true, value, slot);
            if (slot < SLOT) break;
            slot -= SLOT;
        }
        return (false, 0, 0);
    }
}
