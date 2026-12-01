// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ClockRelaySender} from "../../src/relay/ClockRelaySender.sol";
import {ClockState, MessagingParams, MessagingFee, ILzEndpoint} from "../../src/relay/ClockRelayTypes.sol";

interface VmFork {
    function envOr(string calldata, string calldata) external returns (string memory);
    function createSelectFork(string calldata) external returns (uint256);
    function deal(address, uint256) external;
    function prank(address) external;
    function expectRevert() external;
}

struct SetConfigParam {
    uint32 eid;
    uint32 configType;
    bytes config;
}

struct UlnConfig {
    uint64 confirmations;
    uint8 requiredDVNCount;
    uint8 optionalDVNCount;
    uint8 optionalDVNThreshold;
    address[] requiredDVNs;
    address[] optionalDVNs;
}

interface ILzConfigEndpoint {
    function setConfig(address oapp, address lib, SetConfigParam[] calldata params) external;
    function getConfig(address oapp, address lib, uint32 eid, uint32 configType) external view returns (bytes memory);
    function delegates(address oapp) external view returns (address);
}

/// Runs against the real Robinhood Chain mainnet endpoint, calendar and halt registry. Skipped unless RH_FORK_RPC is set.
/// RH_FORK_RPC=<rpc> forge test --match-path test/relay/ClockRelayFork.t.sol -vv
contract ClockRelayForkTest {
    VmFork constant vm = VmFork(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant ENDPOINT = 0x6F475642a6e85809B1c36Fa62763669b1b48DD5B;
    address constant SEND_LIB = 0xC39161c743D0307EB9BCc9FEF03eeb9Dc4802de7;
    address constant CALENDAR = 0x77813F7A761bfa5722DC5ee1a6E5b4B849D49003;
    address constant HALTS = 0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B;
    bytes32 constant ANT = 0x20c51040b2883238f3a070778b4fafe3f42bf072e07d762511ffe4380643ecea;
    bytes32 constant NVDA = 0x9d718288c84e1620400de986e2d65853512a357734ffcfb2565e15de427f8fe7;
    uint32 constant BASE_EID = 30184;
    address constant LZ_LABS = 0xd01ae6905d48315f7bE10C7330aeCF8360Ef5b12;
    address constant PAXOS = 0x2832b240200c13d02250ec39bD0c20c199757891;

    bool live;

    function setUp() public {
        string memory rpc = vm.envOr("RH_FORK_RPC", "");
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        live = true;
    }

    function _deploy() internal returns (ClockRelaySender s) {
        s = new ClockRelaySender(ENDPOINT, CALENDAR, HALTS, BASE_EID, bytes32(uint256(uint160(address(0xBA5E)))), 300_000, address(this));
    }

    function testRealStateAndUnconfiguredSenderCannotQuote() public {
        if (!live) return;
        ClockRelaySender s = _deploy();
        (ClockState memory st,) = s.readState(ANT);
        require(st.version == 1 && st.assetId == ANT && st.session >= 1 && st.session <= 5, "ant state");
        require(st.validUntil > block.timestamp, "ant interval live");
        (ClockState memory nv,) = s.readState(NVDA);
        require(nv.session == st.session, "same calendar");
        // Robinhood's default send config is the dead DVN, so an unconfigured sender cannot even quote.
        vm.expectRevert();
        s.quote(ANT);
    }

    function testDelegateSetsTwoDvnConfigThenRenounces() public {
        if (!live) return;
        ClockRelaySender s = _deploy();
        require(ILzConfigEndpoint(ENDPOINT).delegates(address(s)) == address(this), "delegate set");
        address[] memory req = new address[](2);
        (req[0], req[1]) = LZ_LABS < PAXOS ? (LZ_LABS, PAXOS) : (PAXOS, LZ_LABS);
        SetConfigParam[] memory p = new SetConfigParam[](1);
        p[0] = SetConfigParam(BASE_EID, 2, abi.encode(UlnConfig(15, 2, 0, 0, req, new address[](0))));
        ILzConfigEndpoint(ENDPOINT).setConfig(address(s), SEND_LIB, p);
        UlnConfig memory got = abi.decode(ILzConfigEndpoint(ENDPOINT).getConfig(address(s), SEND_LIB, BASE_EID, 2), (UlnConfig));
        require(got.requiredDVNCount == 2 && got.requiredDVNs[0] == req[0] && got.requiredDVNs[1] == req[1] && got.confirmations == 15, "config stored");
        s.renounceDelegate();
        require(ILzConfigEndpoint(ENDPOINT).delegates(address(s)) == address(0), "delegate cleared");
        vm.expectRevert();
        ILzConfigEndpoint(ENDPOINT).setConfig(address(s), SEND_LIB, p);
    }

    function testRelayWithConfigReachesTheEndpoint() public {
        if (!live) return;
        ClockRelaySender s = _deploy();
        address[] memory req = new address[](2);
        (req[0], req[1]) = LZ_LABS < PAXOS ? (LZ_LABS, PAXOS) : (PAXOS, LZ_LABS);
        SetConfigParam[] memory p = new SetConfigParam[](1);
        p[0] = SetConfigParam(BASE_EID, 2, abi.encode(UlnConfig(15, 2, 0, 0, req, new address[](0))));
        ILzConfigEndpoint(ENDPOINT).setConfig(address(s), SEND_LIB, p);
        uint256 fee = s.quote(ANT);
        require(fee > 0 && fee < 0.01 ether, "real fee");
        vm.deal(address(this), 1 ether);
        bytes32 guid = s.relay{value: fee}(ANT);
        require(guid != bytes32(0), "guid");
    }

    receive() external payable {}
}
