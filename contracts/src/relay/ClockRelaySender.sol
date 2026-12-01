// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {CalendarLeaf} from "../types/ProtocolTypes.sol";
import {CalendarProof} from "../libraries/CalendarProof.sol";
import {ClockState, MessagingParams, MessagingFee, MessagingReceipt, ILzEndpoint, IClockCalendar, IClockHalts} from "./ClockRelayTypes.sol";

/// Sends one asset's clock from Robinhood Chain to one destination chain. Anyone can call `relay` and pays the LayerZero fee.
/// The state is read from CalendarRegistry and HaltRegistry in the same call, so the sender holds no signing key and takes no input.
/// No owner, no proxy. The only privileged address is `configDelegate`, which can set DVN and library config on the endpoint
/// until it calls `renounceDelegate`.
contract ClockRelaySender {
    ILzEndpoint public immutable endpoint;
    IClockCalendar public immutable calendar;
    IClockHalts public immutable halts;
    uint32 public immutable dstEid;
    bytes32 public immutable receiver;
    uint128 public immutable receiveGas;
    address public configDelegate;

    event Relayed(bytes32 indexed assetId, bytes32 guid, uint64 nonce, uint8 session, uint8 haltPhase, uint64 validUntil, bytes32 intervalHash, uint64 sourceBlock);
    event DelegateRenounced();

    error NoClock();
    error NotDelegate();
    error BadConfig();
    error FeeTooLow(uint256 sent, uint256 needed);

    constructor(address endpoint_, address calendar_, address halts_, uint32 dstEid_, bytes32 receiver_, uint128 receiveGas_, address delegate_) {
        if (endpoint_.code.length == 0 || calendar_.code.length == 0 || halts_.code.length == 0 || receiver_ == bytes32(0) || dstEid_ == 0
            || receiveGas_ == 0 || delegate_ == address(0)) revert BadConfig();
        endpoint = ILzEndpoint(endpoint_);
        calendar = IClockCalendar(calendar_);
        halts = IClockHalts(halts_);
        dstEid = dstEid_;
        receiver = receiver_;
        receiveGas = receiveGas_;
        configDelegate = delegate_;
        ILzEndpoint(endpoint_).setDelegate(delegate_);
    }

    /// The state that `relay` would send now. Reverts with NoClock when the calendar has no active interval for the asset.
    function readState(bytes32 assetId) public view returns (ClockState memory s, CalendarLeaf memory leaf) {
        leaf = calendar.currentInterval(assetId);
        if (leaf.assetId == bytes32(0)) revert NoClock();
        uint8 phase = halts.phase(assetId);
        uint64 until = leaf.end;
        if (phase != 0) {
            uint64 haltEnd = halts.haltedUntil(assetId);
            if (haltEnd != 0 && haltEnd < until) until = haltEnd;
        }
        s = ClockState({
            version: 1,
            assetId: assetId,
            session: leaf.phase,
            haltPhase: phase,
            validUntil: until,
            intervalHash: CalendarProof.hashLeaf(block.chainid, address(calendar), leaf),
            sourceBlock: _sourceBlock()
        });
    }

    /// The block the state was read at. On Robinhood Chain (an Arbitrum Orbit chain) `block.number` is an L1 block number, so the real chain block comes
    /// from the ArbSys precompile. Anywhere ArbSys does not answer, `block.number` is used.
    function _sourceBlock() private view returns (uint64) {
        (bool ok, bytes memory d) = address(100).staticcall(abi.encodeWithSelector(0xa3b1b31d)); // ArbSys.arbBlockNumber()
        if (ok && d.length == 32) return uint64(abi.decode(d, (uint256)));
        return uint64(block.number);
    }

    function _params(bytes32 assetId) private view returns (MessagingParams memory p, ClockState memory s) {
        (s,) = readState(assetId);
        p = MessagingParams({
            dstEid: dstEid,
            receiver: receiver,
            message: abi.encode(s),
            options: abi.encodePacked(uint16(3), uint8(1), uint16(17), uint8(1), receiveGas),
            payInLzToken: false
        });
    }

    /// The native fee `relay` needs right now.
    function quote(bytes32 assetId) external view returns (uint256) {
        (MessagingParams memory p,) = _params(assetId);
        return endpoint.quote(p, address(this)).nativeFee;
    }

    /// Sends the current clock. The fee is paid from msg.value and any excess goes back to the caller.
    function relay(bytes32 assetId) external payable returns (bytes32 guid) {
        (MessagingParams memory p, ClockState memory s) = _params(assetId);
        MessagingReceipt memory r = endpoint.send{value: msg.value}(p, msg.sender);
        guid = r.guid;
        emit Relayed(assetId, r.guid, r.nonce, s.session, s.haltPhase, s.validUntil, s.intervalHash, s.sourceBlock);
    }

    /// Gives up the right to change DVN and library config. After this the configuration is final.
    function renounceDelegate() external {
        if (msg.sender != configDelegate) revert NotDelegate();
        configDelegate = address(0);
        endpoint.setDelegate(address(0));
        emit DelegateRenounced();
    }
}
