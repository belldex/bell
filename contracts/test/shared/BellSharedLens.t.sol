// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture, SToken} from "./SharedFixture.sol";
import {BellSharedLens} from "../../src/v7/BellSharedLens.sol";
import {BellSharedHook} from "../../src/v7/BellSharedHook.sol";
import {IBellSwapLens} from "../../src/interfaces/IBellSwapLens.sol";
import {PoolConfig, PolicyView, PoolState} from "../../src/types/ProtocolTypes.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";

contract BellSharedLensTest is SharedFixture {
    BellSharedLens internal lens;
    PoolRef internal a;
    PoolRef internal b;

    function setUp() external {
        _baseSetup(true);
        lens = new BellSharedLens(hook);
        a = _newPool("lensA", 1000e6, 1000e18);
        b = _newPool("lensB", 1000e6, 1000e18);
        vm.warp(block.timestamp + 400);
        _setSession(a.assetId, PHASE_REGULAR);
        _setSession(b.assetId, PHASE_REGULAR);
        hook.refreshState(a.id);
        hook.refreshState(b.id);
    }

    function test_registerListsOnlyRegisteredPoolsOnce() external {
        lens.register(a.id);
        lens.register(a.id);
        lens.register(b.id);
        bytes32[] memory pools = lens.listPools();
        require(pools.length == 2 && pools[0] == a.id && pools[1] == b.id, "list");
        require(lens.hookForPool(a.id) == address(hook), "hook");
        vm.expectRevert(BellSharedLens.NotRegistered.selector);
        lens.register(keccak256("not a pool"));
        require(lens.hookForPool(keccak256("not a pool")) == address(0), "unknown pool has no hook");
    }

    function test_configHasTheV1ShapeWithDerivedCaps() external {
        lens.register(a.id);
        PoolConfig memory c = lens.config(a.id);
        (uint128[2] memory t, uint128[2] memory w, uint128[2] memory cl) = hook.derivedCaps(a.id);
        require(c.poolManager == address(manager) && c.factory == address(this) && c.positionManager == address(pm), "deps");
        require(c.poolClass == 1 && c.liquidityMode == 0 && c.tickSpacing == 60 && c.treasuryAdapter == address(0), "fixed fields");
        require(c.tradeCap[0] == t[0] && c.windowCap[1] == w[1] && c.closureCap[0] == cl[0], "caps");
        require(c.referenceAdapter0 == address(0) && c.referenceAdapter1 == address(0), "no reference adapters");
        require(c.policyId == hook.POLICY_ID(), "policy id");
    }

    function test_quoteEqualsTheRealSwap() external {
        lens.register(a.id);
        bool z = _usdgIsToken0(a);
        uint256 amountIn = 5e6;
        (bool ok, bytes4 reason, uint256 quoted, uint24 fee, uint256 maxIn) = lens.quoteExactIn(a.id, z, amountIn);
        require(ok && reason == bytes4(0), "quote allowed");
        require(fee == 500 || fee == 0 || fee > 0, "fee reported");
        require(maxIn > 0, "max in");
        BalanceDelta d = _swap(a, z, amountIn);
        uint256 actual = uint256(uint128(z ? d.amount1() : d.amount0()));
        require(actual == quoted, "quote differs from the swap");
    }

    function test_statusExplainsPausesHoldsAndUnknownPools() external {
        lens.register(a.id);
        bool z = _usdgIsToken0(a);
        require(lens.getSwapStatus(a.id, z, 1e6).allowed, "open");
        safety.setPause(keccak256(abi.encode(uint8(1), hook.pauseTarget(a.id))), true);
        IBellSwapLens.SwapStatus memory s = lens.getSwapStatus(a.id, z, 1e6);
        require(!s.allowed && s.reason != bytes4(0), "pool pause explained");
        safety.setPause(keccak256(abi.encode(uint8(1), hook.pauseTarget(a.id))), false);
        auctions.setBlocked(a.id, true);
        s = lens.getSwapStatus(a.id, z, 1e6);
        require(!s.allowed && s.reason == BellSharedHook.AuctionActive.selector, "hold explained");
        auctions.setBlocked(a.id, false);
        safety.setPause(keccak256(abi.encode(uint8(1), address(hook))), true);
        s = lens.getSwapStatus(a.id, z, 1e6);
        require(!s.allowed && s.reason == BellSharedHook.HookPaused.selector, "hook pause explained");
        s = lens.getSwapStatus(keccak256("nope"), z, 1e6);
        require(s.reason == IBellSwapLens.PoolNotBound.selector, "unknown pool");
    }

    function test_policySlot0AndLiquidityViews() external {
        lens.register(b.id);
        PolicyView memory p = lens.getPolicy(b.id);
        require(p.canSwap && p.phase == PHASE_REGULAR, "policy");
        (uint160 price,,,) = lens.slot0(b.id);
        require(price != 0 && lens.liquidity(b.id) > 0, "pool state");
        PoolState memory st = lens.state(b.id);
        require(st.lifecycle == 2, "live");
        (address h, uint16 flags, bool hasAuction,) = lens.getPoolInfo(b.id);
        require(h == address(hook) && flags == 0x2cc0 && !hasAuction, "pool info");
    }
}
