// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture, SToken} from "./SharedFixture.sol";
import {BellHook} from "../../src/BellHook.sol";
import {BellPolicyOracle} from "../../src/BellPolicyOracle.sol";
import {PoolConfig, PolicyView} from "../../src/types/ProtocolTypes.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LiquidityAmounts} from "../../lib/v4-periphery/src/libraries/LiquidityAmounts.sol";

interface VmGas {
    function cool(address target) external;
}

/// @notice Gas per swap: the existing per-pool BellHook (immutables, storage snapshot) against BellSharedHook
/// (per-pool storage, transient snapshot), same scenario, same PoolManager, same oracle and evaluator code.
contract BellSharedGasTest is SharedFixture {
    event log_named_uint(string key, uint256 val);

    VmGas private constant vmg = VmGas(address(uint160(uint256(keccak256("hevm cheat code")))));

    BellHook internal oldHook;
    PoolKey internal oldKey;
    PoolRef internal sharedPool;
    SToken internal oldStock;
    bytes32 internal oldAsset = keccak256("gas-old");

    function setUp() external {
        _baseSetup(false);
        sharedPool = _newPool("gas-new", 1000e6, 1000e18);
        _setupOld();
        vm.warp(block.timestamp + 400);
        _setSession(sharedPool.assetId, PHASE_REGULAR);
        _setSession(oldAsset, PHASE_REGULAR);
        hook.refreshState(sharedPool.id);
        oldHook.refreshState();
    }

    function _setupOld() internal {
        oldStock = new SToken(18);
        assets.set(_descriptor(oldAsset, address(oldStock), true, 0x1e));
        _setSession(oldAsset, PHASE_REGULAR);
        oldStock.mint(address(this), 1e30);
        oldStock.approve(address(pm), type(uint256).max);
        oldStock.approve(address(router), type(uint256).max);
        bool usdgIs0 = address(usdg) < address(oldStock);
        (address t0, address t1) = usdgIs0 ? (address(usdg), address(oldStock)) : (address(oldStock), address(usdg));
        (bytes32 a0, bytes32 a1) = usdgIs0 ? (usdgId, oldAsset) : (oldAsset, usdgId);
        uint128 amt0 = 1000e6; // at 1:1 raw price both sides need about the same raw amount; caps come from it
        uint128 amt1 = 1000e6;
        uint160 sqrtP = TickMath.getSqrtPriceAtTick(0);
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(sqrtP, TickMath.getSqrtPriceAtTick(-6000), TickMath.getSqrtPriceAtTick(6000), amt0, amt1);
        PoolConfig memory c;
        c.token0 = t0; c.token1 = t1; c.asset0 = a0; c.asset1 = a1;
        c.poolManager = address(manager); c.positionManager = address(pm); c.factory = address(this);
        c.assetRegistry = address(assets); c.calendarRegistry = address(calendar); c.safetyController = address(safety);
        c.poolClass = 1; c.liquidityMode = 0; c.referenceMode = 0; c.tickSpacing = 60;
        c.tradeCap = [amt0 / 10, amt1 / 10];
        c.windowCap = [amt0 * 40 / 100, amt1 * 40 / 100];
        c.closureCap = [amt0 * 5 / 100, amt1 * 5 / 100];
        c.policyId = keccak256("gas");
        PoolKey memory k = PoolKey(Currency.wrap(t0), Currency.wrap(t1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(0)));
        uint64 nonce = vm.getNonce(address(this));
        while (uint160(vm.computeCreateAddress(address(this), nonce)) & HOOK_FLAG_MASK != EXPECTED_HOOK_FLAGS) ++nonce;
        vm.setNonce(address(this), nonce);
        oldHook = new BellHook(c, k, keccak256("gas-template"), address(sessions), BellPolicyOracle(address(oracle)), evaluator);
        bytes32 salt = bytes32(uint256(77));
        bytes32 rh = keccak256("gas-old-request");
        oldHook.beginSeed(rh, -6000, 6000, salt, liquidity);
        oldKey = PoolKey(Currency.wrap(t0), Currency.wrap(t1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(oldHook)));
        manager.initialize(oldKey, sqrtP);
        pm.modify(oldKey, ModifyLiquidityParams(-6000, 6000, int256(uint256(liquidity)), salt), address(this), "");
        oldHook.activatePool(rh, 1);
    }

    function _coolAll(address h) internal {
        address[9] memory a = [address(manager), h, address(oracle), address(evaluator), address(safety), address(assets), address(calendar), address(halt), address(usdg)];
        for (uint256 i; i < a.length; ++i) vmg.cool(a[i]);
        vmg.cool(address(sharedPool.stock));
        vmg.cool(address(oldStock));
    }

    function _gasOfSwap(PoolKey memory key, bool cold, address h) internal returns (uint256) {
        if (cold) _coolAll(h);
        uint256 g = gasleft();
        router.swap(key, key.currency0.toId() == Currency.wrap(address(usdg)).toId(), -int256(1e6), "");
        return g - gasleft();
    }

    function test_swapGasSharedAgainstPerPoolHook() external {
        uint256 oldCold = _gasOfSwap(oldKey, true, address(oldHook));
        uint256 oldWarm = _gasOfSwap(oldKey, false, address(oldHook));
        uint256 newCold = _gasOfSwap(sharedPool.key, true, address(hook));
        uint256 newWarm = _gasOfSwap(sharedPool.key, false, address(hook));
        emit log_named_uint("per-pool BellHook swap gas, cold", oldCold);
        emit log_named_uint("per-pool BellHook swap gas, warm", oldWarm);
        emit log_named_uint("BellSharedHook swap gas, cold", newCold);
        emit log_named_uint("BellSharedHook swap gas, warm", newWarm);
        require(newCold < oldCold + 60_000, "shared swap costs more than 60k over the per-pool hook");
    }
}
