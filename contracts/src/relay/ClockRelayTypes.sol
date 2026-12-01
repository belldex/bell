// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {CalendarLeaf} from "../types/ProtocolTypes.sol";

/// What Robinhood Chain says about one asset's clock at `sourceBlock`. Encoded with abi.encode and sent as the LayerZero payload.
struct ClockState {
    uint8 version; // 1
    bytes32 assetId; // BELL asset id, the key CalendarRegistry and HaltRegistry both use
    uint8 session; // PolicyConstants: 0 UNKNOWN, 1 PRE, 2 REGULAR, 3 POST, 4 OVERNIGHT, 5 CLOSED
    uint8 haltPhase; // HaltRegistry.Phase: 0 NORMAL, 1 HALTED, 2 RESUME_AUCTION
    uint64 validUntil; // earlier of the interval end and the halt end, Robinhood time
    bytes32 intervalHash; // CalendarProof.hashLeaf of the interval the session was read from
    uint64 sourceBlock; // Robinhood block the state was read at
}

struct MessagingParams {
    uint32 dstEid;
    bytes32 receiver;
    bytes message;
    bytes options;
    bool payInLzToken;
}

struct MessagingFee {
    uint256 nativeFee;
    uint256 lzTokenFee;
}

struct MessagingReceipt {
    bytes32 guid;
    uint64 nonce;
    MessagingFee fee;
}

struct Origin {
    uint32 srcEid;
    bytes32 sender;
    uint64 nonce;
}

interface ILzEndpoint {
    function eid() external view returns (uint32);
    function quote(MessagingParams calldata params, address sender) external view returns (MessagingFee memory);
    function send(MessagingParams calldata params, address refundAddress) external payable returns (MessagingReceipt memory);
    function setDelegate(address delegate) external;
}

interface IClockCalendar {
    function currentInterval(bytes32 assetId) external view returns (CalendarLeaf memory);
}

interface IClockHalts {
    function phase(bytes32 assetId) external view returns (uint8);
    function haltedUntil(bytes32 assetId) external view returns (uint64);
}
