// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

library NestTypes {
    uint8 internal constant CADENCE_WEEKLY = 1;
    uint8 internal constant CADENCE_DAILY = 2;

    uint8 internal constant MAX_ASSETS = 5;
    uint16 internal constant BPS_DENOM = 10_000;
    uint16 internal constant MAX_DRIFT_BPS = 5_000;

    uint8 internal constant REASON_LOW_BALANCE = 1;
    uint8 internal constant REASON_FALLBACK_CLOSE = 2;
    uint8 internal constant REASON_HALTED_CLOSE = 3;
    uint8 internal constant REASON_NO_CLOSE = 4;
    uint8 internal constant REASON_BELOW_MIN_ORDER = 5;
    uint8 internal constant REASON_NO_CLOSE_PRICE = 6;
    uint8 internal constant REASON_UNFILLED = 7;

    struct Plan {
        uint256 contributionUsdg;
        uint8 cadence;
        address[] assets;
        uint16[] weightsBps;
        uint16 driftBps;
    }

    /// @notice Converts a YYYYMMDD trading day into a Monday-aligned week index.
    /// @dev Uses Howard Hinnant's civil-from-days algorithm; 1970-01-01 was Thursday (day 0),
    ///      so (days + 3) / 7 increments strictly every Monday.
    function weekKey(uint32 yyyymmdd) internal pure returns (uint32) {
        int256 y = int256(uint256(yyyymmdd / 10000));
        int256 m = int256(uint256((yyyymmdd / 100) % 100));
        int256 d = int256(uint256(yyyymmdd % 100));
        if (m <= 2) y -= 1;
        int256 era = (y >= 0 ? y : y - 399) / 400;
        int256 yoe = y - era * 400;
        int256 doy = (153 * (m + (m > 2 ? int256(-3) : int256(9))) + 2) / 5 + d - 1;
        int256 doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        int256 daysSinceEpoch = era * 146097 + doe - 719468;
        require(daysSinceEpoch >= 0, "day");
        return uint32(uint256((daysSinceEpoch + 3) / 7));
    }
}
