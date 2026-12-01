// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {CalendarLeaf} from "../../src/types/ProtocolTypes.sol";
import {ClockRelaySender} from "../../src/relay/ClockRelaySender.sol";
import {ClockRelayReceiver} from "../../src/relay/ClockRelayReceiver.sol";
import {ClockState, MessagingParams, MessagingFee, MessagingReceipt, Origin} from "../../src/relay/ClockRelayTypes.sol";

interface VmRelay {
    function warp(uint256) external;
    function roll(uint256) external;
    function prank(address) external;
    function expectRevert() external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
    function deal(address, uint256) external;
}

contract MockEndpoint {
    uint32 public eid;
    address public delegateOf;
    MessagingParams public lastParams;
    uint256 public sends;
    uint256 public fee = 0.00001 ether;
    address public lastRefund;

    constructor(uint32 eid_) { eid = eid_; }
    function setDelegate(address d) external { delegateOf = d; }
    function quote(MessagingParams calldata, address) external view returns (MessagingFee memory) { return MessagingFee(fee, 0); }
    function send(MessagingParams calldata p, address refund) external payable returns (MessagingReceipt memory r) {
        require(msg.value >= fee, "fee");
        lastParams = p;
        lastRefund = refund;
        sends++;
        r.guid = keccak256(abi.encode(sends, p.message));
        r.nonce = uint64(sends);
        r.fee = MessagingFee(fee, 0);
    }
    function deliver(ClockRelayReceiver rcv, uint32 srcEid, bytes32 from, bytes memory message) external {
        rcv.lzReceive(Origin(srcEid, from, 1), bytes32(uint256(1)), message, address(this), "");
    }
    function message() external view returns (bytes memory) { return lastParams.message; }
}

contract MockCalendar {
    CalendarLeaf public leaf;
    function set(bytes32 id, uint8 phase, uint64 start, uint64 end) external {
        leaf = CalendarLeaf(id, 2026, 1, start, end, phase, keccak256("prov"));
    }
    function currentInterval(bytes32) external view returns (CalendarLeaf memory) { return leaf; }
}

contract MockHalts {
    uint8 public ph;
    uint64 public until;
    function set(uint8 p, uint64 u) external { ph = p; until = u; }
    function phase(bytes32) external view returns (uint8) { return ph; }
    function haltedUntil(bytes32) external view returns (uint64) { return until; }
}

contract ClockRelayTest {
    VmRelay constant vm = VmRelay(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 constant ASSET = keccak256("ASSET");
    uint32 constant SRC = 30416;
    uint32 constant DST = 30184;

    MockEndpoint rhEp;
    MockEndpoint dstEp;
    MockCalendar cal;
    MockHalts halts;
    ClockRelaySender snd;
    ClockRelayReceiver rcv;

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.roll(1000);
        rhEp = new MockEndpoint(SRC);
        dstEp = new MockEndpoint(DST);
        cal = new MockCalendar();
        halts = new MockHalts();
        address rcvAddr = _predict(address(this), vm_nonce() + 1);
        snd = new ClockRelaySender(address(rhEp), address(cal), address(halts), DST, bytes32(uint256(uint160(rcvAddr))), 300_000, address(this));
        rcv = new ClockRelayReceiver(address(dstEp), SRC, bytes32(uint256(uint160(address(snd)))), 900, address(this));
        require(address(rcv) == rcvAddr, "predict");
        cal.set(ASSET, 2, uint64(block.timestamp - 1000), uint64(block.timestamp + 6 hours));
    }

    uint64 private _n = 1;
    function vm_nonce() internal returns (uint64) { return _n + 4; } // mocks deployed: 4 contracts (nonces 1..4 consumed), sender is nonce 5

    function _predict(address deployer, uint64 nonce) internal pure returns (address) {
        // RLP of [deployer, nonce] for nonce < 128
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, bytes1(uint8(nonce)))))));
    }

    function _relay() internal returns (bytes memory m) {
        snd.relay{value: 0.00002 ether}(ASSET);
        m = rhEp.message();
    }

    function _send(bytes memory m) internal { dstEp.deliver(rcv, SRC, bytes32(uint256(uint160(address(snd)))), m); }

    function testRelayedStateMatchesSource() public {
        vm.deal(address(this), 1 ether);
        bytes memory m = _relay();
        ClockState memory s = abi.decode(m, (ClockState));
        require(s.assetId == ASSET && s.session == 2 && s.haltPhase == 0 && s.version == 1, "state");
        require(s.sourceBlock == block.number, "block");
        require(s.validUntil == block.timestamp + 6 hours, "validUntil");
        _send(m);
        ClockRelayReceiver.Clock memory c = rcv.getClock(ASSET);
        require(c.session == 2 && !c.stale && c.sourceBlock == s.sourceBlock && c.intervalHash == s.intervalHash, "clock");
        require(rcv.isOpen(ASSET) && !rcv.isHalted(ASSET) && rcv.feeHint(ASSET) == 500, "helpers");
    }

    function testOlderStateIsRejected() public {
        vm.deal(address(this), 1 ether);
        bytes memory first = _relay();
        vm.roll(block.number + 5);
        bytes memory second = _relay();
        _send(second);
        vm.expectRevert();
        dstEp.deliver(rcv, SRC, bytes32(uint256(uint160(address(snd)))), first);
        require(rcv.getClock(ASSET).sourceBlock == block.number, "kept newest");
    }

    function testReplayOfSameStateIsHarmless() public {
        vm.deal(address(this), 1 ether);
        bytes memory m = _relay();
        _send(m);
        _send(m);
        require(rcv.isOpen(ASSET), "still open");
    }

    function testExpiredStateFailsClosed() public {
        vm.deal(address(this), 1 ether);
        bytes memory m = _relay();
        _send(m);
        vm.warp(block.timestamp + 6 hours + 1);
        ClockRelayReceiver.Clock memory c = rcv.getClock(ASSET);
        require(c.stale && c.session == 5 && !rcv.isOpen(ASSET), "expired is closed");
    }

    function testMaxAgeAppliesToOpenSessionsOnly() public {
        vm.deal(address(this), 1 ether);
        bytes memory m = _relay();
        _send(m);
        vm.warp(block.timestamp + 901);
        require(rcv.getClock(ASSET).stale && rcv.getClock(ASSET).session == 5, "open session too old");
        // a CLOSED interval stays valid until its end even when it is older than maxAge
        cal.set(ASSET, 5, uint64(block.timestamp - 10), uint64(block.timestamp + 20 hours));
        vm.roll(block.number + 1);
        m = _relay();
        _send(m);
        vm.warp(block.timestamp + 5 hours);
        ClockRelayReceiver.Clock memory c = rcv.getClock(ASSET);
        require(!c.stale && c.session == 5, "closed stays");
    }

    function testHaltTravelsAndClears() public {
        vm.deal(address(this), 1 ether);
        halts.set(1, uint64(block.timestamp + 1 hours));
        bytes memory m = _relay();
        _send(m);
        require(rcv.isHalted(ASSET) && !rcv.isOpen(ASSET), "halted");
        ClockState memory s = abi.decode(m, (ClockState));
        require(s.validUntil == block.timestamp + 1 hours, "halt end caps validUntil");
        halts.set(0, 0);
        vm.roll(block.number + 3);
        m = _relay();
        _send(m);
        require(!rcv.isHalted(ASSET) && rcv.isOpen(ASSET), "resumed");
        halts.set(2, uint64(block.timestamp + 5 minutes));
        vm.roll(block.number + 3);
        m = _relay();
        _send(m);
        require(!rcv.isOpen(ASSET) && !rcv.isHalted(ASSET), "resume auction is not open");
    }

    function testUnknownAssetReadsClosed() public view {
        ClockRelayReceiver.Clock memory c = rcv.getClock(keccak256("none"));
        require(c.stale && c.session == 5, "unknown is closed");
    }

    function testSenderRevertsWithoutInterval() public {
        cal.set(bytes32(0), 0, 0, 0);
        vm.expectRevert(ClockRelaySender.NoClock.selector);
        snd.relay(ASSET);
    }

    function testReceiverRejectsForeignCallerAndPeer() public {
        vm.deal(address(this), 1 ether);
        bytes memory m = _relay();
        vm.expectRevert(ClockRelayReceiver.NotEndpoint.selector);
        rcv.lzReceive(Origin(SRC, bytes32(uint256(uint160(address(snd)))), 1), bytes32(0), m, address(0), "");
        vm.expectRevert(ClockRelayReceiver.BadPeer.selector);
        dstEp.deliver(rcv, SRC, bytes32(uint256(1)), m);
        vm.expectRevert(ClockRelayReceiver.BadPeer.selector);
        dstEp.deliver(rcv, 30101, bytes32(uint256(uint160(address(snd)))), m);
        require(!rcv.allowInitializePath(Origin(SRC, bytes32(uint256(2)), 0)), "path");
        require(rcv.allowInitializePath(Origin(SRC, bytes32(uint256(uint160(address(snd)))), 0)), "path ok");
    }

    function testDelegateCanBeRenouncedOnce() public {
        require(rhEp.delegateOf() == address(this) && dstEp.delegateOf() == address(this), "set");
        snd.renounceDelegate();
        rcv.renounceDelegate();
        require(rhEp.delegateOf() == address(0) && dstEp.delegateOf() == address(0), "cleared");
        vm.expectRevert(ClockRelaySender.NotDelegate.selector);
        snd.renounceDelegate();
    }

    function testExcessFeeGoesBackToCaller() public {
        vm.deal(address(this), 1 ether);
        snd.relay{value: 0.00002 ether}(ASSET);
        require(rhEp.lastRefund() == address(this), "refund target");
    }

    receive() external payable {}
}

import {ClockGatedCounter} from "../../src/relay/ClockGatedCounter.sol";

contract ClockGatedCounterTest {
    VmRelay constant vm = VmRelay(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 constant ASSET = keccak256("ASSET");

    function _fixture() internal returns (MockEndpoint ep, MockCalendar cal, MockHalts halts, ClockRelaySender snd, ClockRelayReceiver rcv, ClockGatedCounter gate) {
        vm.warp(1_800_000_000);
        vm.roll(1000);
        ep = new MockEndpoint(30184);
        cal = new MockCalendar();
        halts = new MockHalts();
        // the receiver only checks the sender bytes; deliver as the mock endpoint
        snd = new ClockRelaySender(address(ep), address(cal), address(halts), 30184, bytes32(uint256(1)), 300_000, address(this));
        rcv = new ClockRelayReceiver(address(ep), 30416, bytes32(uint256(uint160(address(snd)))), 900, address(this));
        gate = new ClockGatedCounter(address(rcv));
        cal.set(ASSET, 2, uint64(block.timestamp - 1000), uint64(block.timestamp + 6 hours));
    }

    function _push(MockEndpoint ep, ClockRelaySender snd, ClockRelayReceiver rcv) internal {
        snd.relay{value: 0.00002 ether}(ASSET);
        ep.deliver(rcv, 30416, bytes32(uint256(uint160(address(snd)))), ep.message());
    }

    function testGateOpensOnFreshClockAndClosesOnHaltAndExpiry() public {
        vm.deal(address(this), 1 ether);
        (MockEndpoint ep,, MockHalts halts,, ClockRelayReceiver rcv, ClockGatedCounter gate) = _fixture();
        ClockRelaySender snd = ClockRelaySender(address(uint160(uint256(rcv.sender()))));
        // nothing relayed yet: reads CLOSED and stale, so the gate refuses
        vm.expectRevert();
        gate.execute(ASSET);
        _push(ep, snd, rcv);
        gate.execute(ASSET);
        require(gate.executed(ASSET) == 1, "ran once on a fresh open clock");
        halts.set(1, uint64(block.timestamp + 1 hours));
        vm.roll(block.number + 2);
        _push(ep, snd, rcv);
        vm.expectRevert();
        gate.execute(ASSET);
        halts.set(0, 0);
        vm.roll(block.number + 2);
        _push(ep, snd, rcv);
        gate.execute(ASSET);
        vm.warp(block.timestamp + 901);
        vm.expectRevert();
        gate.execute(ASSET);
        require(gate.executed(ASSET) == 2, "two runs only");
    }

    receive() external payable {}
}
