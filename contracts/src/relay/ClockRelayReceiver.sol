// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ClockState, Origin, ILzEndpoint} from "./ClockRelayTypes.sol";

/// Keeps the newest clock state per asset, relayed from one sender on Robinhood Chain, and reports it fail-closed.
/// It only reports the clock. What a destination does with it is the destination's rule.
/// No owner, no proxy. The only privileged address is `configDelegate` until it calls `renounceDelegate`.
contract ClockRelayReceiver {
    uint8 public constant SESSION_UNKNOWN = 0;
    uint8 public constant SESSION_PRE = 1;
    uint8 public constant SESSION_REGULAR = 2;
    uint8 public constant SESSION_POST = 3;
    uint8 public constant SESSION_OVERNIGHT = 4;
    uint8 public constant SESSION_CLOSED = 5;
    uint8 public constant HALT_NORMAL = 0;
    uint8 public constant HALT_HALTED = 1;

    struct Clock {
        uint8 session; // CLOSED when stale
        uint8 haltPhase;
        bool stale;
        uint64 validUntil;
        uint64 sourceBlock;
        uint64 receivedAt;
        uint256 age; // seconds since the message landed here
        bytes32 intervalHash;
    }

    ILzEndpoint public immutable endpoint;
    uint32 public immutable srcEid;
    bytes32 public immutable sender;
    uint64 public immutable maxAge; // seconds, applied to sessions that are not CLOSED
    address public configDelegate;

    mapping(bytes32 assetId => ClockState) private _state;
    mapping(bytes32 assetId => uint64) private _receivedAt;

    event ClockReceived(bytes32 indexed assetId, uint8 session, uint8 haltPhase, uint64 validUntil, bytes32 intervalHash, uint64 sourceBlock, bytes32 guid);
    event DelegateRenounced();

    error NotEndpoint();
    error NotDelegate();
    error BadPeer();
    error BadVersion();
    error StaleSource(uint64 got, uint64 stored);
    error BadConfig();

    constructor(address endpoint_, uint32 srcEid_, bytes32 sender_, uint64 maxAge_, address delegate_) {
        if (endpoint_.code.length == 0 || srcEid_ == 0 || sender_ == bytes32(0) || maxAge_ == 0 || delegate_ == address(0)) revert BadConfig();
        endpoint = ILzEndpoint(endpoint_);
        srcEid = srcEid_;
        sender = sender_;
        maxAge = maxAge_;
        configDelegate = delegate_;
        ILzEndpoint(endpoint_).setDelegate(delegate_);
    }

    // ------------------------------------------------------------ LayerZero receiver surface

    function allowInitializePath(Origin calldata origin) external view returns (bool) {
        return origin.srcEid == srcEid && origin.sender == sender;
    }

    /// 0 means unordered delivery: an old or stuck message never blocks a newer one, and the sourceBlock rule rejects old content.
    function nextNonce(uint32, bytes32) external pure returns (uint64) {
        return 0;
    }

    function lzReceive(Origin calldata origin, bytes32 guid, bytes calldata message, address, bytes calldata) external payable {
        if (msg.sender != address(endpoint)) revert NotEndpoint();
        if (origin.srcEid != srcEid || origin.sender != sender) revert BadPeer();
        ClockState memory s = abi.decode(message, (ClockState));
        if (s.version != 1) revert BadVersion();
        ClockState storage old = _state[s.assetId];
        if (old.version != 0 && s.sourceBlock < old.sourceBlock) revert StaleSource(s.sourceBlock, old.sourceBlock);
        _state[s.assetId] = s;
        _receivedAt[s.assetId] = uint64(block.timestamp);
        emit ClockReceived(s.assetId, s.session, s.haltPhase, s.validUntil, s.intervalHash, s.sourceBlock, guid);
    }

    // ------------------------------------------------------------ reads

    /// The stored state plus its age. Stale means the state expired or, for a session that is not CLOSED, is older than `maxAge`.
    /// A stale or unknown clock reads as CLOSED, so a consumer that follows it can never treat an expired state as open.
    function getClock(bytes32 assetId) public view returns (Clock memory c) {
        ClockState storage s = _state[assetId];
        if (s.version == 0) {
            c.session = SESSION_CLOSED;
            c.stale = true;
            return c;
        }
        c.haltPhase = s.haltPhase;
        c.validUntil = s.validUntil;
        c.sourceBlock = s.sourceBlock;
        c.receivedAt = _receivedAt[assetId];
        c.age = block.timestamp - c.receivedAt;
        c.intervalHash = s.intervalHash;
        bool open = s.session >= SESSION_PRE && s.session <= SESSION_OVERNIGHT;
        c.stale = block.timestamp > s.validUntil || (open && c.age > maxAge);
        c.session = c.stale ? SESSION_CLOSED : s.session;
    }

    /// True only in the REGULAR session with a fresh state and no halt.
    function isOpen(bytes32 assetId) external view returns (bool) {
        Clock memory c = getClock(assetId);
        return !c.stale && c.session == SESSION_REGULAR && c.haltPhase == HALT_NORMAL;
    }

    /// True while a fresh state says the asset is halted. A stale state does not say halted: read `getClock` for staleness.
    function isHalted(bytes32 assetId) external view returns (bool) {
        Clock memory c = getClock(assetId);
        return !c.stale && c.haltPhase == HALT_HALTED;
    }

    /// BELL policy v1 base fee for the session, in pips (500 is 0.05%). A reference only: pools can differ.
    function feeHint(bytes32 assetId) external view returns (uint24) {
        uint8 session = getClock(assetId).session;
        if (session == SESSION_REGULAR) return 500;
        if (session == SESSION_PRE || session == SESSION_POST) return 3000;
        if (session == SESSION_OVERNIGHT) return 5000;
        return 10000;
    }

    function renounceDelegate() external {
        if (msg.sender != configDelegate) revert NotDelegate();
        configDelegate = address(0);
        endpoint.setDelegate(address(0));
        emit DelegateRenounced();
    }
}
