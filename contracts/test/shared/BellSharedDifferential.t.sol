// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture, SToken} from "./SharedFixture.sol";
import {BellHook} from "../../src/BellHook.sol";
import {BellPolicyOracle} from "../../src/BellPolicyOracle.sol";
import {PoolConfig, PolicyView, PoolState} from "../../src/types/ProtocolTypes.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LiquidityAmounts} from "../../lib/v4-periphery/src/libraries/LiquidityAmounts.sol";

/// @notice The same scenario on the existing per-pool BellHook and on BellSharedHook, same PoolManager, oracle, evaluator,
/// registries and seed: every swap result, revert reason, fee, cap, remaining budget, mode and state must be equal.
/// The only inputs set differently are the ones that must differ: token and asset ids, hook addresses, pause targets.
contract BellSharedDifferentialTest is SharedFixture {
    BellHook internal oldHook;
    PoolKey internal oldKey;
    SToken internal oldStock;
    bytes32 internal oldAsset = keccak256("diff-old");
    PoolRef internal nw;
    uint256 internal compared;
    uint256 internal filled;
    uint256 internal rejected;
    mapping(bytes4 => bool) internal seenReason;
    uint256 internal distinctReasons;

    function setUp() external {
        _baseSetup(false);
        nw = _newPool("diff-new", 1000e6, 1000e6);
        (uint128[2] memory t, uint128[2] memory w, uint128[2] memory c) = hook.derivedCaps(nw.id);
        _setupOld(t, w, c);
        vm.warp(block.timestamp + 400);
        _sync(PHASE_REGULAR);
        hook.refreshState(nw.id);
        oldHook.refreshState();
        _compareAll("after opening");
    }

    function _setupOld(uint128[2] memory t, uint128[2] memory w, uint128[2] memory c) internal {
        oldStock = new SToken(18);
        assets.set(_descriptor(oldAsset, address(oldStock), true, 0x1e));
        _setSession(oldAsset, PHASE_REGULAR);
        oldStock.mint(address(this), 1e30);
        oldStock.approve(address(pm), type(uint256).max);
        oldStock.approve(address(router), type(uint256).max);
        bool usdgIs0 = address(usdg) < address(oldStock);
        (address t0, address t1) = usdgIs0 ? (address(usdg), address(oldStock)) : (address(oldStock), address(usdg));
        (bytes32 a0, bytes32 a1) = usdgIs0 ? (usdgId, oldAsset) : (oldAsset, usdgId);
        PoolConfig memory cfg;
        cfg.token0 = t0; cfg.token1 = t1; cfg.asset0 = a0; cfg.asset1 = a1;
        cfg.poolManager = address(manager); cfg.positionManager = address(pm); cfg.factory = address(this);
        cfg.assetRegistry = address(assets); cfg.calendarRegistry = address(calendar); cfg.safetyController = address(safety);
        cfg.poolClass = 1; cfg.liquidityMode = 0; cfg.referenceMode = 0; cfg.tickSpacing = 60;
        cfg.tradeCap = t; cfg.windowCap = w; cfg.closureCap = c; // the caps the shared hook derived for the twin pool
        cfg.policyId = keccak256("diff");
        PoolKey memory k = PoolKey(Currency.wrap(t0), Currency.wrap(t1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(0)));
        uint64 nonce = vm.getNonce(address(this));
        while (uint160(vm.computeCreateAddress(address(this), nonce)) & HOOK_FLAG_MASK != EXPECTED_HOOK_FLAGS) ++nonce;
        vm.setNonce(address(this), nonce);
        oldHook = new BellHook(cfg, k, keccak256("diff-template"), address(sessions), BellPolicyOracle(address(oracle)), evaluator);
        uint160 sqrtP = TickMath.getSqrtPriceAtTick(0);
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(sqrtP, TickMath.getSqrtPriceAtTick(-6000), TickMath.getSqrtPriceAtTick(6000), 1000e6, 1000e6);
        bytes32 salt = bytes32(uint256(78));
        bytes32 rh = keccak256("diff-old-request");
        oldHook.beginSeed(rh, -6000, 6000, salt, liquidity);
        oldKey = PoolKey(Currency.wrap(t0), Currency.wrap(t1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(oldHook)));
        manager.initialize(oldKey, sqrtP);
        pm.modify(oldKey, ModifyLiquidityParams(-6000, 6000, int256(uint256(liquidity)), salt), address(this), "");
        oldHook.activatePool(rh, 1);
        // the twin pool must have been seeded with the same principal for the caps to be the same caps
        uint128[2] memory p = hook.seedPrincipal(nw.id);
        require(p[0] > 0 && p[1] > 0, "twin seed");
    }

    // ------------------------------------------------------------ scenarios

    function test_sameSwapsSameFeesSameBudgets() external {
        bool zNew = _usdgIsToken0(nw);
        bool zOld = address(usdg) < address(oldStock);
        (uint128[2] memory t,,) = hook.derivedCaps(nw.id);
        uint256 usdgCap = zNew ? t[0] : t[1];
        uint256[8] memory amounts = [uint256(1e6), 25e6, usdgCap / 2, usdgCap, usdgCap + 1, 3e6, usdgCap / 3, 7e6];
        for (uint256 i; i < amounts.length; ++i) {
            _bothSwap(zNew, zOld, amounts[i], i);
            _compareAll("after swap");
            if (i % 3 == 2) {
                vm.warp(block.timestamp + 200);
                _sync(PHASE_REGULAR);
                _refreshBoth();
                _compareAll("after time");
            }
        }
        // the other direction
        _bothSwap(!zNew, !zOld, 4e6, 99);
        _compareAll("reverse swap");
        require(compared > 10, "compared too little");
        require(filled >= 5 && rejected >= 1, "the scenario must contain both fills and rejections");
    }

    function test_sameSessionFeesAndCapsInEveryPhase() external {
        bool zNew = _usdgIsToken0(nw);
        bool zOld = address(usdg) < address(oldStock);
        uint8[5] memory phases = [uint8(1), 3, 4, 5, 2]; // PRE, POST, OVERNIGHT, CLOSED, REGULAR
        for (uint256 i; i < phases.length; ++i) {
            vm.warp(block.timestamp + 700);
            _sync(phases[i]);
            _refreshBoth();
            _compareAll("phase checkpoint");
            _bothSwap(zNew, zOld, 2e6, 100 + i);
            _compareAll("phase swap");
            // oversize in this phase: the same rejection
            (uint128[2] memory t,,) = hook.derivedCaps(nw.id);
            _bothSwap(zNew, zOld, (zNew ? t[0] : t[1]) + 1, 200 + i);
            _compareAll("phase oversize");
        }
        require(filled >= 3 && rejected >= 3, "every phase must show a fill and a rejection");
    }

    function test_samePauseHaltAndRecovery() external {
        bool zNew = _usdgIsToken0(nw);
        bool zOld = address(usdg) < address(oldStock);
        // pool pause: each hook's own pause target
        safety.setPause(keccak256(abi.encode(uint8(1), address(oldHook))), true);
        safety.setPause(keccak256(abi.encode(uint8(1), hook.pauseTarget(nw.id))), true);
        _compareAll("paused");
        _bothSwap(zNew, zOld, 1e6, 300);
        safety.setPause(keccak256(abi.encode(uint8(1), address(oldHook))), false);
        safety.setPause(keccak256(abi.encode(uint8(1), hook.pauseTarget(nw.id))), false);
        _compareAll("resumed");

        // halt on the stock of each, then the 60 s recovery
        halt.setHalt(oldAsset, uint64(block.timestamp + 500));
        halt.setHalt(nw.assetId, uint64(block.timestamp + 500));
        _refreshBoth();
        _compareAll("halted");
        _bothSwap(zNew, zOld, 1e6, 301);
        _compareAll("swap while halted");
        vm.warp(block.timestamp + 501);
        _sync(PHASE_REGULAR);
        for (uint256 i; i < 5; ++i) {
            _refreshBoth();
            _compareAll("recovering");
            vm.warp(block.timestamp + 61);
            _sync(PHASE_REGULAR);
        }
        _bothSwap(zNew, zOld, 1e6, 302);
        _compareAll("recovered");
        // asset pause on the stock token of each
        safety.setPause(keccak256(abi.encode(uint8(2), address(oldStock))), true);
        safety.setPause(keccak256(abi.encode(uint8(2), address(nw.stock))), true);
        _compareAll("asset paused");
        require(rejected >= 1 && distinctReasons >= 1, "the pause and halt steps must produce rejections");
    }

    // ------------------------------------------------------------ comparison

    function _sync(uint8 phase) internal {
        _setSession(oldAsset, phase);
        _setSession(nw.assetId, phase);
    }

    function _refreshBoth() internal {
        try oldHook.refreshState() {} catch {}
        try hook.refreshState(nw.id) {} catch {}
    }

    function _bothSwap(bool zNew, bool zOld, uint256 amount, uint256 tag) internal {
        (bool okOld, bytes4 rOld, int128 inOld, int128 outOld) = _try(oldKey, zOld, amount);
        (bool okNew, bytes4 rNew, int128 inNew, int128 outNew) = _try(nw.key, zNew, amount);
        _req(okOld == okNew, "swap success", _d(tag));
        _req(rOld == rNew, "swap revert reason", _d(tag));
        _req(inOld == inNew && outOld == outNew, "swap amounts", _d(tag));
        if (okNew) ++filled;
        else {
            ++rejected;
            if (!seenReason[rNew]) { seenReason[rNew] = true; ++distinctReasons; }
        }
        ++compared;
    }

    /// @dev Result of a swap through the generic router: success, the inner revert selector, the input and output deltas.
    function _try(PoolKey memory key, bool z, uint256 amount) internal returns (bool ok, bytes4 reason, int128 a, int128 b) {
        try router.swap(key, z, -int256(amount), "") returns (BalanceDelta d) {
            return (true, bytes4(0), z ? d.amount0() : d.amount1(), z ? d.amount1() : d.amount0());
        } catch (bytes memory err) {
            return (false, _inner(err), 0, 0);
        }
    }

    /// @dev PoolManager wraps hook reverts as WrappedError(address,bytes4,bytes,bytes); compare the hook's own selector.
    function _inner(bytes memory err) internal pure returns (bytes4 sel) {
        if (err.length < 4) return bytes4(0);
        bytes4 outer;
        assembly ("memory-safe") { outer := mload(add(err, 32)) }
        if (outer != 0x90bfb865) return outer; // not a WrappedError: a core error
        // WrappedError(address target, bytes4 selector, bytes reason, bytes details): `reason` is the hook's revert data
        bytes memory body = new bytes(err.length - 4);
        for (uint256 i; i < body.length; ++i) body[i] = err[i + 4];
        (, , bytes memory reasonData,) = abi.decode(body, (address, bytes4, bytes, bytes));
        if (reasonData.length < 4) return bytes4(0);
        assembly ("memory-safe") { sel := mload(add(reasonData, 32)) }
    }

    function _compareAll(string memory where) internal {
        _cmpPolicy(oldHook.getPolicy(), hook.getPolicy(nw.id), where);
        _cmpState(oldHook.state(), hook.state(nw.id), where);
        _req(keccak256(abi.encode(oldHook.buckets())) == keccak256(abi.encode(hook.buckets(nw.id))), "buckets", where);
        for (uint64 k; k < 3; ++k) {
            _req(keccak256(abi.encode(oldHook.episodeGross(k))) == keccak256(abi.encode(hook.episodeGross(nw.id, k))), "episode gross", where);
        }
        ++compared;
    }

    function _cmpPolicy(PolicyView memory o, PolicyView memory n, string memory where) internal pure {
        _req(o.canSwap == n.canSwap, "canSwap", where);
        _req(o.mode == n.mode && o.phase == n.phase && o.flags == n.flags, "mode/phase/flags", where);
        _req(o.reasonBits == n.reasonBits, "reasonBits", where);
        _req(o.lpFeeUnits == n.lpFeeUnits && o.bandBps == n.bandBps, "fee", where);
        _req(_eq2(o.effectiveTradeCap, n.effectiveTradeCap) && _eq2(o.effectiveWindowCap, n.effectiveWindowCap), "effective caps", where);
        _req(_eq2(o.rollingRemaining, n.rollingRemaining) && _eq2(o.closureRemaining, n.closureRemaining), "remaining budgets", where);
        _req(_eq2(o.referencePrice18, n.referencePrice18), "reference price", where);
        _req(o.validUntil == n.validUntil && o.closureNonce == n.closureNonce, "validity/nonce", where);
    }

    function _cmpState(PoolState memory so, PoolState memory sn, string memory where) internal pure {
        _req(so.lifecycle == sn.lifecycle && so.mode == sn.mode && so.closedLatched == sn.closedLatched, "state", where);
        _req(so.closureNonce == sn.closureNonce && so.reopenCandidateAt == sn.reopenCandidateAt && so.oldValidUntil == sn.oldValidUntil, "state times", where);
        _req(so.bellStart == sn.bellStart && so.corporateUntil == sn.corporateUntil && so.pauseNonce == sn.pauseNonce, "state start/pause", where);
        _req(_eq2u64(so.reopenBaseObservations, sn.reopenBaseObservations) && _eq2u64(so.lastOpenObservations, sn.lastOpenObservations), "observations", where);
    }

    function _req(bool ok, string memory what, string memory where) internal pure {
        if (!ok) revert(string.concat("differs: ", what, " @ ", where));
    }

    function _eq2(uint128[2] memory a, uint128[2] memory b) internal pure returns (bool) {
        return a[0] == b[0] && a[1] == b[1];
    }

    function _eq2u64(uint64[2] memory a, uint64[2] memory b) internal pure returns (bool) {
        return a[0] == b[0] && a[1] == b[1];
    }

    function _d(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        uint256 n;
        for (uint256 t = v; t != 0; t /= 10) ++n;
        bytes memory out = new bytes(n);
        while (v != 0) { out[--n] = bytes1(uint8(48 + v % 10)); v /= 10; }
        return string(out);
    }
}
