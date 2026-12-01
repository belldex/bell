// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IClockRelayReceiver {
    struct Clock {
        uint8 session;
        uint8 haltPhase;
        bool stale;
        uint64 validUntil;
        uint64 sourceBlock;
        uint64 receivedAt;
        uint256 age;
        bytes32 intervalHash;
    }

    function getClock(bytes32 assetId) external view returns (Clock memory);
}

/// The smallest possible consumer of Clock Relay: `execute` only goes through while the relayed clock says the asset is in a trading session,
/// is not halted, and is fresh. It exists to show a destination contract changing its behaviour from the relayed clock. The rule is this
/// contract's own; Clock Relay only reports the clock.
contract ClockGatedCounter {
    IClockRelayReceiver public immutable clock;
    mapping(bytes32 assetId => uint256) public executed;

    event Executed(bytes32 indexed assetId, address indexed caller, uint8 session, uint64 sourceBlock);

    error NotTradable(uint8 session, uint8 haltPhase, bool stale);

    constructor(address clock_) {
        clock = IClockRelayReceiver(clock_);
    }

    function execute(bytes32 assetId) external {
        IClockRelayReceiver.Clock memory c = clock.getClock(assetId);
        // session 0 UNKNOWN and 5 CLOSED are not trading sessions; a stale clock already reads as CLOSED
        if (c.stale || c.haltPhase != 0 || c.session == 0 || c.session == 5) revert NotTradable(c.session, c.haltPhase, c.stale);
        executed[assetId]++;
        emit Executed(assetId, msg.sender, c.session, c.sourceBlock);
    }
}
