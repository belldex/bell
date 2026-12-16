// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture, SToken} from "./SharedFixture.sol";
import {PolicyView, PoolState, Buckets} from "../../src/types/ProtocolTypes.sol";
import {PoolCfg} from "../../src/v7/BellSharedHook.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

/// @dev Drives random actions on three pools and, after each action aimed at one pool, checks that
///  (I1) every storage slot the hook wrote lies inside that pool's slot range, and
///  (I2) the stored state of every other pool is byte-for-byte unchanged, and
///  (I3) the policy view of every other pool whose asset was not touched is unchanged.
contract IsolationHandler is SharedFixture {
    uint256 internal constant POOL_SLOTS = 21; // Pool struct size, from `forge inspect BellSharedHook storageLayout` (19 + 2 DepthState)
    uint256 internal constant EPISODE_OFFSET = 18;

    PoolRef[3] internal pools;
    bytes32[3] internal cfgAtCreation;
    uint256 public actionCount;
    uint256 public swapsFilled;
    bool public violation;
    string public reason;

    constructor() {
        _baseSetup(false);
        pools[0] = _newPool("iso0", 1000e6, 1000e18);
        pools[1] = _newPool("iso1", 1000e6, 1000e18);
        pools[2] = _newPool("iso2", 1000e6, 1000e18);
        for (uint256 i; i < 3; ++i) cfgAtCreation[i] = keccak256(abi.encode(hook.poolCfg(pools[i].id)));
        vm.warp(block.timestamp + 400);
        _resetCalendars(PHASE_REGULAR);
        for (uint256 i; i < 3; ++i) hook.refreshState(pools[i].id);
    }

    // ---- views for the invariants ----
    function poolId(uint256 i) external view returns (bytes32) {
        return pools[i].id;
    }

    function cfgUnchanged(uint256 i) external view returns (bool) {
        return keccak256(abi.encode(hook.poolCfg(pools[i].id))) == cfgAtCreation[i];
    }

    function hookTokenBalance() external view returns (uint256 total) {
        total = usdg.balanceOf(address(hook));
        for (uint256 i; i < 3; ++i) total += pools[i].stock.balanceOf(address(hook));
    }

    function hookAddr() external view returns (address) {
        return address(hook);
    }

    function hookRef() external view returns (address) {
        return address(hook);
    }

    // ---- actions ----
    function swap(uint256 pi, bool dir, uint256 amt) external {
        pi %= 3;
        amt = 1 + amt % 3e8;
        (bytes32[3] memory fp, bytes32[3] memory pv) = _snap();
        vm.record();
        try router.swap(pools[pi].key, dir, -int256(amt), "") { ++swapsFilled; } catch {}
        _check(pi, fp, pv, true);
    }

    function refresh(uint256 pi) external {
        pi %= 3;
        (bytes32[3] memory fp, bytes32[3] memory pv) = _snap();
        vm.record();
        try hook.refreshState(pools[pi].id) {} catch {}
        _check(pi, fp, pv, true);
    }

    function addLiquidity(uint256 pi, uint128 liq) external {
        pi %= 3;
        liq = 1e9 + (liq % 1e12);
        (bytes32[3] memory fp, bytes32[3] memory pv) = _snap();
        vm.record();
        try pm.modify(pools[pi].key, ModifyLiquidityParams(-120, 120, int256(uint256(liq)), bytes32(uint256(actionCount + 1000))), address(this), "") {} catch {}
        _check(pi, fp, pv, true);
    }

    function pausePool(uint256 pi, bool on) external {
        pi %= 3;
        (bytes32[3] memory fp, bytes32[3] memory pv) = _snap();
        vm.record();
        safety.setPause(keccak256(abi.encode(uint8(1), hook.pauseTarget(pools[pi].id))), on);
        _check(pi, fp, pv, true);
    }

    function haltAsset(uint256 pi, uint64 seconds_) external {
        pi %= 3;
        (bytes32[3] memory fp, bytes32[3] memory pv) = _snap();
        vm.record();
        halt.setHalt(pools[pi].assetId, uint64(block.timestamp) + uint64(seconds_ % 2000));
        _check(pi, fp, pv, true);
    }

    function setPhase(uint256 pi, uint8 phase) external {
        pi %= 3;
        phase = 1 + phase % 5;
        (bytes32[3] memory fp, bytes32[3] memory pv) = _snap();
        vm.record();
        _setSession(pools[pi].assetId, phase);
        _check(pi, fp, pv, true);
    }

    function syncDepth(uint256 pi) external {
        pi %= 3;
        (bytes32[3] memory fp, bytes32[3] memory pv) = _snap();
        vm.record();
        try hook.syncDepth(pools[pi].id) {} catch {}
        _check(pi, fp, pv, true);
    }

    function passTime(uint256 s) external {
        vm.warp(block.timestamp + 1 + s % 4000);
        vm.roll(block.number + 1);
        _resetCalendars(PHASE_REGULAR);
        ++actionCount;
    }

    // ---- checks ----
    function _resetCalendars(uint8 phase) internal {
        for (uint256 i; i < 3; ++i) _setSession(pools[i].assetId, phase);
    }

    function _snap() internal view returns (bytes32[3] memory fp, bytes32[3] memory pv) {
        for (uint256 i; i < 3; ++i) {
            bytes32 id = pools[i].id;
            fp[i] = keccak256(
                abi.encode(
                    hook.state(id), hook.buckets(id), hook.episodeGross(id, 0), hook.episodeGross(id, 1), hook.episodeGross(id, 2),
                    hook.seedPrincipal(id), hook.poolCfg(id), hook.depthState(id)
                )
            );
            pv[i] = keccak256(abi.encode(hook.getPolicy(id)));
        }
    }

    function _check(uint256 pi, bytes32[3] memory fp, bytes32[3] memory pv, bool policyViewToo) internal {
        ++actionCount;
        (, bytes32[] memory writes) = vm.accesses(address(hook));
        bytes32 base = keccak256(abi.encode(pools[pi].id, uint256(0)));
        for (uint256 w; w < writes.length; ++w) {
            if (!_inPoolSpace(base, writes[w])) _fail("write outside the pool's slot range");
        }
        (bytes32[3] memory fpAfter, bytes32[3] memory pvAfter) = _snap();
        for (uint256 j; j < 3; ++j) {
            if (j == pi) continue;
            if (fpAfter[j] != fp[j]) _fail("another pool's stored state changed");
            if (policyViewToo && pvAfter[j] != pv[j]) _fail("another pool's policy view changed");
        }
    }

    function _inPoolSpace(bytes32 base, bytes32 slot) internal pure returns (bool) {
        uint256 b = uint256(base);
        uint256 s = uint256(slot);
        if (s >= b && s < b + POOL_SLOTS) return true;
        // episodeGross[nonce] lives at keccak256(nonce . (base + EPISODE_OFFSET)), and uint128[2] fits one slot.
        for (uint64 n; n < 16; ++n) {
            if (s == uint256(keccak256(abi.encode(uint256(n), bytes32(b + EPISODE_OFFSET))))) return true;
        }
        return false;
    }

    function _fail(string memory why) internal {
        violation = true;
        reason = why;
    }
}

/// @dev Not a fuzz target: a handler variant that deliberately writes into another pool, to prove the checker works.
contract CorruptingHandler is IsolationHandler {
    /// @dev Self-test of the checker: write directly into another pool's storage and confirm it is flagged.
    function selfTestCorruptOtherPool() external {
        (bytes32[3] memory fp, bytes32[3] memory pv) = _snap();
        vm.record();
        // pretend an action on pool 0 wrote into pool 1's PoolState slot (cfg is 4 slots, state starts at +4)
        bytes32 slot = bytes32(uint256(keccak256(abi.encode(pools[1].id, uint256(0)))) + 4);
        vm.store(address(hook), slot, bytes32(uint256(0xdead)));
        _check(0, fp, pv, true);
    }
}

contract BellSharedIsolationTest {
    IsolationHandler internal handler;

    function setUp() external {
        handler = new IsolationHandler();
    }

    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    /// @dev The checker must have teeth: a deliberate cross-pool write is detected.
    function test_checkerFlagsACrossPoolWrite() external {
        CorruptingHandler h = new CorruptingHandler();
        require(!h.violation(), "clean start");
        h.selfTestCorruptOtherPool();
        require(h.violation(), "corruption not detected");
    }

    /// @dev Swaps in the handler really fill (the invariants are not vacuous), and the footprint stays clean.
    function test_handlerSwapsFill() external {
        IsolationHandler h = new IsolationHandler();
        h.swap(0, true, 5e6);
        h.swap(1, false, 5e6);
        h.swap(2, true, 5e6);
        require(h.swapsFilled() >= 2, "swaps did not fill");
        require(!h.violation(), "violation");
    }

    function invariant_noActionTouchesAnotherPool() external view {
        require(!handler.violation(), handler.reason());
    }

    function invariant_poolConfigNeverChanges() external view {
        for (uint256 i; i < 3; ++i) require(handler.cfgUnchanged(i), "cfg changed");
    }

    function invariant_hookNeverHoldsTokens() external view {
        require(handler.hookTokenBalance() == 0, "hook holds tokens");
    }
}
