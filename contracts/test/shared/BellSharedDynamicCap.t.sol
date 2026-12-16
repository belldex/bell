// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture} from "./SharedFixture.sol";
import {BellSharedHook, DepthState} from "../../src/v7/BellSharedHook.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// @notice TDD & security regression suite for BELL v7.1 dynamic depth-scaled caps.
/// Proves: (1) caps start at seed principal (10/40/5%), (2) flash-LP in the same block cannot raise caps,
/// (3) sustained liquidity over >= 24h with >= 4 spaced observations (>= 4h apart) automatically scales caps
/// to match 1% price-move depth, (4) 1-wei add griefing during an epoch cannot reset the timer,
/// (5) withdrawing liquidity immediately drops caps back down on the very next swap/view, and
/// (6) dynamic depth state is strictly isolated per poolId.
contract BellSharedDynamicCapTest is SharedFixture {
    PoolRef internal a;
    PoolRef internal b;
    uint256 internal curBlk = 1;

    function setUp() external {
        _baseSetup(false);
        a = _newPool("dcapA", 21e6, 21e6);
        b = _newPool("dcapB", 21e6, 21e6);
        vm.warp(block.timestamp + 400);
        _setSession(a.assetId, PHASE_REGULAR);
        _setSession(b.assetId, PHASE_REGULAR);
        hook.refreshState(a.id);
        hook.refreshState(b.id);
    }

    function _addDeep(PoolRef memory r, uint128 liqDelta, bytes32 salt) internal {
        pm.modify(r.key, ModifyLiquidityParams(-480, 480, int256(uint256(liqDelta)), salt), address(this), "");
    }

    function _removeDeep(PoolRef memory r, uint128 liqDelta, bytes32 salt) internal {
        pm.modify(r.key, ModifyLiquidityParams(-480, 480, -int256(uint256(liqDelta)), salt), address(this), "");
    }

    function _stepTime(uint64 delta) internal {
        vm.warp(block.timestamp + delta);
        vm.roll(++curBlk);
        _setSession(a.assetId, PHASE_REGULAR);
        _setSession(b.assetId, PHASE_REGULAR);
    }

    function test_initialCapsEqualSeedPrincipalBeforeSeasoning() external view {
        (uint128[2] memory t, uint128[2] memory w, uint128[2] memory c) = hook.derivedCaps(a.id);
        uint128[2] memory sp = hook.seedPrincipal(a.id);
        require(t[0] == sp[0] * 10 / 100 && w[0] == sp[0] * 40 / 100 && c[0] == sp[0] * 5 / 100, "initial caps = seed");
        DepthState memory ds = hook.depthState(a.id);
        require(ds.settledLiquidity == 0, "no settled liquidity at creation");
    }

    function test_flashLpSameBlockCannotRaiseCap() external {
        (uint128[2] memory tBefore,,) = hook.derivedCaps(a.id);
        bytes32 salt = bytes32(uint256(777));
        // Add huge liquidity and immediately try syncDepth + large swap in the SAME block
        _addDeep(a, 50_000e6, salt);
        hook.syncDepth(a.id);
        DepthState memory ds = hook.depthState(a.id);
        require(ds.settledLiquidity == 0 && ds.candidateLiquidity == 0, "same-block add cannot start candidate");
        (uint128[2] memory tAfter,,) = hook.derivedCaps(a.id);
        require(tAfter[0] == tBefore[0], "cap unchanged in same block");
        // Large swap above initial 10% cap must still revert
        vm.expectRevert();
        router.swap(a.key, _usdgIsToken0(a), -int256(uint256(tBefore[0]) + 1000), "");
        // Flash-LP withdraws in same tx
        _removeDeep(a, 50_000e6, salt);
    }

    function test_addingDepthRaisesCapAfter24hAndFourSpacedSamples() external {
        (uint128[2] memory tInit,,) = hook.derivedCaps(a.id);
        uint128 bigL = 50_000e6; // ~250 USDG per 1% move at price 1:1
        _addDeep(a, bigL, bytes32(uint256(101)));

        // Next block: starts 24h seasoning window (sample 1)
        _stepTime(12);
        hook.syncDepth(a.id);
        DepthState memory ds = hook.depthState(a.id);
        require(ds.candidateLiquidity >= bigL && ds.samples == 1 && ds.settledLiquidity == 0, "epoch started");

        // Rapid calls within 4h do not increment sample count
        _stepTime(60);
        hook.syncDepth(a.id);
        require(hook.depthState(a.id).samples == 1, "samples require 4h spacing");

        // 3 more spaced samples at +4h, +8h, +12h -> still < 24h, cap must NOT rise yet
        for (uint256 i; i < 3; ++i) {
            _stepTime(4 hours);
            hook.syncDepth(a.id);
        }
        require(hook.depthState(a.id).samples == 4, "4 samples recorded");
        require(hook.depthState(a.id).settledLiquidity == 0, "not yet 24h");
        (uint128[2] memory tMid,,) = hook.derivedCaps(a.id);
        require(tMid[0] == tInit[0], "cap still at seed before 24h");

        // Cross 24h boundary (+12h more) -> promotes settledLiquidity and scales cap up!
        _stepTime(12 hours);
        hook.syncDepth(a.id);
        ds = hook.depthState(a.id);
        require(ds.settledLiquidity >= bigL, "settled liquidity promoted");
        (uint128[2] memory tScaled,,) = hook.derivedCaps(a.id);
        require(tScaled[0] > tInit[0] * 10, "tradeCap scaled >10x with deeper liquidity");

        // A swap far larger than the initial seed cap now succeeds!
        hook.refreshState(a.id);
        _swap(a, _usdgIsToken0(a), tInit[0] * 5);
    }

    function test_griefingAddDuringEpochDoesNotResetTimer() external {
        uint128 bigL = 50_000e6;
        _addDeep(a, bigL, bytes32(uint256(201)));
        _stepTime(12);
        hook.syncDepth(a.id);
        uint64 startTs = hook.depthState(a.id).epochStart;

        // 3 spaced samples over 12h
        for (uint256 i; i < 3; ++i) {
            _stepTime(4 hours);
            hook.syncDepth(a.id);
        }
        // Hour 23: attacker tries to grief by adding 1 unit of liquidity
        _stepTime(11 hours);
        _addDeep(a, 1000, bytes32(uint256(202)));
        require(hook.depthState(a.id).epochStart == startTs, "griefing add did not reset epochStart");

        // Hour 24 (+1h + 1 block): promotes cleanly despite griefing add
        _stepTime(1 hours);
        hook.syncDepth(a.id);
        require(hook.depthState(a.id).settledLiquidity >= bigL, "promoted on schedule");
    }

    function test_withdrawingLiquidityDropsCapImmediately() external {
        uint128 bigL = 50_000e6;
        bytes32 salt = bytes32(uint256(301));
        _addDeep(a, bigL, salt);
        _stepTime(12);
        hook.syncDepth(a.id);
        for (uint256 i; i < 4; ++i) {
            _stepTime(6 hours);
            hook.syncDepth(a.id);
        }
        (uint128[2] memory tHigh,,) = hook.derivedCaps(a.id);
        uint128[2] memory sp = hook.seedPrincipal(a.id);
        uint128 seedTrade = sp[0] * 10 / 100;
        require(tHigh[0] > seedTrade * 10, "cap was raised");

        // LP removes the extra liquidity — even WITHOUT calling syncDepth, cap drops IMMEDIATELY!
        _removeDeep(a, bigL, salt);
        (uint128[2] memory tDropped,,) = hook.derivedCaps(a.id);
        require(tDropped[0] == seedTrade, "cap snapped back to seed immediately on withdrawal");

        // Large swap now reverts immediately!
        vm.expectRevert();
        router.swap(a.key, _usdgIsToken0(a), -int256(uint256(seedTrade) * 2), "");
    }

    function test_dynamicCapIsIsolatedPerPool() external {
        (uint128[2] memory bBefore,,) = hook.derivedCaps(b.id);
        _addDeep(a, 50_000e6, bytes32(uint256(401)));
        _stepTime(12);
        hook.syncDepth(a.id);
        for (uint256 i; i < 4; ++i) {
            _stepTime(6 hours);
            hook.syncDepth(a.id);
        }
        require(hook.depthState(a.id).settledLiquidity > 0, "pool A settled");
        require(hook.depthState(b.id).settledLiquidity == 0, "pool B untouched");
        (uint128[2] memory bAfter,,) = hook.derivedCaps(b.id);
        require(bAfter[0] == bBefore[0] && bAfter[1] == bBefore[1], "pool B caps untouched");
    }
}
