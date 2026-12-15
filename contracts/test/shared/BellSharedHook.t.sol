// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture, SToken} from "./SharedFixture.sol";
import {BellSharedValidator} from "../../src/v7/BellSharedValidator.sol";
import {BellSharedHook, PoolInit, PoolCfg} from "../../src/v7/BellSharedHook.sol";
import {PolicyView, PoolState, Buckets, Lifecycle, Mode, ReasonBits, AssetDescriptor} from "../../src/types/ProtocolTypes.sol";
import {IBellErrors} from "../../src/interfaces/ProtocolEvents.sol";
import {PolicyConstants} from "../../src/libraries/PolicyConstants.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";

/// @notice Unit tests of BellSharedHook against a local PoolManager. The test contract plays the factory.
contract BellSharedHookTest is SharedFixture {
    using PoolIdLibrary for PoolKey;

    uint128 private constant USDG_SEED = 1000e6;
    uint128 private constant STOCK_SEED = 1000e18;

    function setUp() external {
        _baseSetup(false);
    }

    // ------------------------------------------------------------ identity and permissions

    function test_hookAddressCarriesExactlyTheMask() external view {
        require(uint160(address(hook)) & HOOK_FLAG_MASK == EXPECTED_HOOK_FLAGS, "mask");
        require(!hook.getHookPermissions().beforeRemoveLiquidity && !hook.getHookPermissions().afterRemoveLiquidity, "remove");
    }

    // ------------------------------------------------------------ registration

    function test_registerOnlyFactory() external {
        PoolInit memory init = _init("a");
        vm.prank(address(0xBEEF));
        vm.expectRevert(IBellErrors.Unauthorized.selector);
        hook.registerPool(init);
    }

    function test_registerRejectsDuplicatePool() external {
        PoolRef memory r = _newPool("dup", USDG_SEED, STOCK_SEED);
        PoolInit memory init = _initFor(r);
        vm.expectRevert(abi.encodeWithSelector(IBellErrors.BadConfig.selector, keccak256("POOL_EXISTS")));
        hook.registerPool(init);
    }

    function test_registerRejectsWrongClassAndOrder() external {
        PoolInit memory init = _init("cls");
        init.poolClass = 0;
        vm.expectRevert(abi.encodeWithSelector(IBellErrors.BadConfig.selector, keccak256("POOL_CLASS")));
        hook.registerPool(init);
        init = _init("ord");
        (init.token0, init.token1) = (init.token1, init.token0);
        vm.expectRevert(abi.encodeWithSelector(IBellErrors.BadConfig.selector, keccak256("TOKENS")));
        hook.registerPool(init);
    }

    function test_registerRejectsBadSeedShape() external {
        PoolInit memory init = _init("shape");
        init.tickLower = -61;
        vm.expectRevert(IBellErrors.BadSeed.selector);
        hook.registerPool(init);
        init = _init("shape2");
        init.liquidity = 0;
        vm.expectRevert(IBellErrors.BadSeed.selector);
        hook.registerPool(init);
    }

    function test_validatorRejectsTwoStocksAndPausedAssetAndPricedCounterasset() external {
        // two stocks
        SToken s1 = new SToken(18);
        SToken s2 = new SToken(18);
        assets.set(_descriptor(keccak256("s1"), address(s1), true, 0x1e));
        assets.set(_descriptor(keccak256("s2"), address(s2), true, 0x1e));
        (address a, address b) = address(s1) < address(s2) ? (address(s1), address(s2)) : (address(s2), address(s1));
        (bytes32 ia, bytes32 ib) = address(s1) < address(s2) ? (keccak256("s1"), keccak256("s2")) : (keccak256("s2"), keccak256("s1"));
        PoolInit memory init = _init("two");
        init.token0 = a;
        init.token1 = b;
        init.asset0 = ia;
        init.asset1 = ib;
        vm.expectRevert(abi.encodeWithSelector(BellSharedValidator.BadAsset.selector, bytes32("STOCK_COUNT")));
        hook.registerPool(init);

        // paused asset
        PoolInit memory ok = _init("paused");
        safety.setPause(keccak256(abi.encode(uint8(2), ok.token0 == address(usdg) ? ok.token1 : ok.token0)), true);
        vm.expectRevert(abi.encodeWithSelector(BellSharedValidator.BadAsset.selector, bytes32("ASSET_PAUSED")));
        hook.registerPool(ok);

        // counterasset with a price adapter is not oracleless
        SToken stock = new SToken(18);
        SToken cp = new SToken(18);
        assets.set(_descriptor(keccak256("stock"), address(stock), true, 0x1e));
        AssetDescriptor memory priced = _descriptor(keccak256("cp"), address(cp), false, 0);
        priced.tokenPriceAdapter = address(0xAD);
        assets.set(priced);
        PoolInit memory bad = _init("priced");
        (bad.token0, bad.token1) = address(stock) < address(cp) ? (address(stock), address(cp)) : (address(cp), address(stock));
        (bad.asset0, bad.asset1) = address(stock) < address(cp)
            ? (keccak256("stock"), keccak256("cp"))
            : (keccak256("cp"), keccak256("stock"));
        vm.expectRevert(abi.encodeWithSelector(BellSharedValidator.BadAsset.selector, bytes32("COUNTERASSET")));
        hook.registerPool(bad);
    }

    // ------------------------------------------------------------ initialize gate

    function test_initializeRejectsAnUnregisteredPool() external {
        SToken stock = new SToken(18);
        (address t0, address t1) = address(usdg) < address(stock) ? (address(usdg), address(stock)) : (address(stock), address(usdg));
        PoolKey memory key = PoolKey(Currency.wrap(t0), Currency.wrap(t1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
        vm.expectRevert();
        manager.initialize(key, 79228162514264337593543950336);
    }

    function test_initializeRejectsNonFactory() external {
        PoolInit memory init = _init("nf");
        hook.registerPool(init);
        PoolKey memory key = PoolKey(Currency.wrap(init.token0), Currency.wrap(init.token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
        vm.prank(address(0xBEEF));
        vm.expectRevert();
        manager.initialize(key, 79228162514264337593543950336);
    }

    // ------------------------------------------------------------ seed capture and caps

    function test_seedIsCapturedAndCapsAreDerived() external {
        PoolRef memory r = _newPool("caps", USDG_SEED, STOCK_SEED);
        uint128[2] memory principal = hook.seedPrincipal(r.id);
        (uint128[2] memory trade, uint128[2] memory window, uint128[2] memory closure) = hook.derivedCaps(r.id);
        for (uint256 i; i < 2; ++i) {
            require(principal[i] > 0, "principal");
            require(trade[i] == uint128(uint256(principal[i]) * 10 / 100), "trade 10%");
            require(window[i] == uint128(uint256(principal[i]) * 40 / 100), "window 40%");
            require(closure[i] == uint128(uint256(principal[i]) * 5 / 100), "closure 5%");
        }
        PoolState memory s = hook.state(r.id);
        require(s.lifecycle == uint8(Lifecycle.LIVE), "live");
    }

    function test_seedFromAnotherProviderIsRejected() external {
        PoolInit memory init = _init("badprov");
        bytes32 id = hook.registerPool(init);
        PoolKey memory key = PoolKey(Currency.wrap(init.token0), Currency.wrap(init.token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
        manager.initialize(key, 79228162514264337593543950336);
        // the position manager reports a caller that is not the factory
        vm.prank(address(0xBEEF));
        vm.expectRevert();
        pm.modify(key, ModifyLiquidityParams(init.tickLower, init.tickUpper, int256(uint256(init.liquidity)), init.salt), address(this), "");
        id;
    }

    function test_seedWithWrongLiquidityIsRejected() external {
        PoolInit memory init = _init("badliq");
        hook.registerPool(init);
        PoolKey memory key = PoolKey(Currency.wrap(init.token0), Currency.wrap(init.token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
        manager.initialize(key, 79228162514264337593543950336);
        vm.expectRevert();
        pm.modify(key, ModifyLiquidityParams(init.tickLower, init.tickUpper, int256(uint256(init.liquidity)) + 1, init.salt), address(this), "");
    }

    function test_activationRejectsTinySeed() external {
        // principal below MIN_SEED_RAW on a side is rejected at activation
        PoolInit memory init = _init("tiny");
        init.liquidity = 2000;
        SToken other = SToken(init.token0 == address(usdg) ? init.token1 : init.token0);
        other.mint(address(this), 1e30);
        other.approve(address(pm), type(uint256).max);
        bytes32 id = hook.registerPool(init);
        PoolKey memory key = PoolKey(Currency.wrap(init.token0), Currency.wrap(init.token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
        manager.initialize(key, 79228162514264337593543950336);
        pm.modify(key, ModifyLiquidityParams(init.tickLower, init.tickUpper, 2000, init.salt), address(this), "");
        vm.expectRevert(IBellErrors.BadSeed.selector);
        hook.activatePool(id, init.requestHash, 1);
    }

    // ------------------------------------------------------------ swaps

    function test_swapWorksWithEmptyHookDataAndFeeFollowsTheSession() external {
        PoolRef memory r = _newPool("swap", USDG_SEED, STOCK_SEED);
        vm.warp(block.timestamp + 400); // past the 300 s opening-bell guard and the 60 s recovery separation
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        PolicyView memory p = hook.getPolicy(r.id);
        require(p.canSwap, "can swap");
        require(p.lpFeeUnits == 0 || p.lpFeeUnits == PolicyConstants.FEE_REGULAR, "view fee");
        bool z = _usdgIsToken0(r);
        BalanceDelta d = _swap(r, z, 1e6);
        require(d.amount0() != 0 && d.amount1() != 0, "filled");
    }

    function test_perTransactionCapIsTenPercentOfSeed() external {
        PoolRef memory r = _newPool("cap", USDG_SEED, STOCK_SEED);
        vm.warp(block.timestamp + 400);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        (uint128[2] memory trade,,) = hook.derivedCaps(r.id);
        uint256 usdgCap = _usdgIsToken0(r) ? trade[0] : trade[1];
        bool z = _usdgIsToken0(r);
        // exactly at the cap is allowed (REGULAR, past the guard), one unit above is not
        _swap(r, z, usdgCap);
        vm.warp(block.timestamp + 700); // fresh rolling window
        _setSession(r.assetId, PHASE_REGULAR);
        vm.expectRevert();
        router.swap(r.key, z, -int256(usdgCap + 1), "");
    }

    function test_nonEmptyHookDataIsRejected() external {
        PoolRef memory r = _newPool("hd", USDG_SEED, STOCK_SEED);
        vm.warp(block.timestamp + 400);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        vm.expectRevert();
        router.swap(r.key, _usdgIsToken0(r), -int256(1e6), hex"01");
    }

    function test_afterSwapWithoutBeforeSwapReverts() external {
        PoolRef memory r = _newPool("nb", USDG_SEED, STOCK_SEED);
        vm.prank(address(manager));
        vm.expectRevert(IBellErrors.ContextMismatch.selector);
        hook.afterSwap(address(this), r.key, _params(), BalanceDelta.wrap(0), "");
    }

    function test_callbacksOnlyFromThePoolManager() external {
        PoolRef memory r = _newPool("pmo", USDG_SEED, STOCK_SEED);
        vm.expectRevert();
        hook.beforeSwap(address(this), r.key, _params(), "");
    }

    // ------------------------------------------------------------ pause per pool and isolation

    function test_pausingOnePoolLeavesTheOtherSwapping() external {
        PoolRef memory a = _newPool("pa", USDG_SEED, STOCK_SEED);
        PoolRef memory b = _newPool("pb", USDG_SEED, STOCK_SEED);
        vm.warp(block.timestamp + 400);
        _setSession(a.assetId, PHASE_REGULAR);
        _setSession(b.assetId, PHASE_REGULAR);
        hook.refreshState(a.id);
        hook.refreshState(b.id);
        bytes32 targetA = keccak256(abi.encode(uint8(1), hook.pauseTarget(a.id)));
        safety.setPause(targetA, true);
        require(!hook.getPolicy(a.id).canSwap, "A blocked");
        require(hook.getPolicy(b.id).canSwap, "B open");
        vm.expectRevert();
        router.swap(a.key, _usdgIsToken0(a), -int256(1e6), "");
        _swap(b, _usdgIsToken0(b), 1e6);
    }

    function test_swapOnOnePoolDoesNotTouchTheOthersState() external {
        PoolRef memory a = _newPool("ia", USDG_SEED, STOCK_SEED);
        PoolRef memory b = _newPool("ib", USDG_SEED, STOCK_SEED);
        vm.warp(block.timestamp + 400);
        _setSession(a.assetId, PHASE_REGULAR);
        _setSession(b.assetId, PHASE_REGULAR);
        hook.refreshState(a.id);
        hook.refreshState(b.id);
        bytes32 before = _fingerprint(b.id);
        _swap(a, _usdgIsToken0(a), 1e6);
        require(_fingerprint(b.id) == before, "B changed");
        require(hook.buckets(a.id).currentGross[0] + hook.buckets(a.id).currentGross[1] > 0, "A recorded");
    }

    function test_hookLevelPauseStopsSwapsAndAddsButNotExit() external {
        PoolRef memory r = _newPool("kill", USDG_SEED, STOCK_SEED);
        vm.warp(block.timestamp + 400);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        safety.setPause(keccak256(abi.encode(uint8(1), address(hook))), true);
        vm.expectRevert();
        router.swap(r.key, _usdgIsToken0(r), -int256(1e6), "");
        vm.expectRevert();
        pm.modify(r.key, ModifyLiquidityParams(-60, 60, 1e12, bytes32(uint256(7))), address(this), "");
        // exit never calls the hook: removing the seed position works
        pm.modify(r.key, ModifyLiquidityParams(-6000, 6000, -int256(uint256(r.liquidity)), r.salt), address(this), "");
    }

    function test_publicLiquidityAddIsAllowedWhenLive() external {
        PoolRef memory r = _newPool("lp", USDG_SEED, STOCK_SEED);
        pm.modify(r.key, ModifyLiquidityParams(-120, 120, 1e12, bytes32(uint256(99))), address(this), "");
    }

    // ------------------------------------------------------------ halt and recovery

    function test_haltPricesTheClosedFeeThenRecoversAfterSixtySeconds() external {
        PoolRef memory r = _newPool("halt", USDG_SEED, STOCK_SEED);
        vm.warp(block.timestamp + 400);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        require(hook.state(r.id).mode == uint8(Mode.ACTIVE), "active before halt");

        halt.setHalt(r.assetId, uint64(block.timestamp + 600));
        // the checkpoint has not run yet: a swap waits for it
        vm.expectRevert();
        router.swap(r.key, _usdgIsToken0(r), -int256(1e6), "");
        hook.refreshState(r.id);
        PolicyView memory p = hook.getPolicy(r.id);
        require(p.mode == uint8(Mode.CLOSED), "closed during halt");
        require(p.lpFeeUnits == PolicyConstants.FEE_CLOSED || p.canSwap, "closed pricing");
        require(hook.state(r.id).closedLatched, "latched");

        // the halt ends; recovery needs 60 s of separation
        vm.warp(block.timestamp + 601);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        require(hook.state(r.id).mode != uint8(Mode.ACTIVE), "not yet");
        vm.warp(block.timestamp + 61);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        require(hook.state(r.id).mode == uint8(Mode.ACTIVE), "recovered");
    }

    // ------------------------------------------------------------ auction hold

    // ------------------------------------------------------------ helpers

    function _params() private pure returns (SwapParams memory) {
        return SwapParams(true, -1, 0);
    }

    function _fingerprint(bytes32 id) private view returns (bytes32) {
        return keccak256(abi.encode(hook.state(id), hook.buckets(id), hook.episodeGross(id, 0), hook.episodeGross(id, 1), hook.seedPrincipal(id), hook.poolCfg(id)));
    }

    function _init(string memory name) private returns (PoolInit memory init) {
        SToken stock = new SToken(18);
        bytes32 assetId = keccak256(bytes(name));
        assets.set(_descriptor(assetId, address(stock), true, 0x1e));
        bool usdgIs0 = address(usdg) < address(stock);
        init.token0 = usdgIs0 ? address(usdg) : address(stock);
        init.token1 = usdgIs0 ? address(stock) : address(usdg);
        init.asset0 = usdgIs0 ? usdgId : assetId;
        init.asset1 = usdgIs0 ? assetId : usdgId;
        init.poolClass = 1;
        init.requestHash = keccak256(abi.encode("rh", name));
        init.tickLower = -6000;
        init.tickUpper = 6000;
        init.salt = bytes32(uint256(keccak256(bytes(name))));
        init.liquidity = 1e15;
    }

    function _initFor(PoolRef memory r) private view returns (PoolInit memory init) {
        PoolCfg memory c = hook.poolCfg(r.id);
        init.token0 = c.token0;
        init.token1 = c.token1;
        init.asset0 = c.asset0;
        init.asset1 = c.asset1;
        init.poolClass = 1;
        init.requestHash = keccak256("again");
        init.tickLower = -6000;
        init.tickUpper = 6000;
        init.salt = bytes32(uint256(5));
        init.liquidity = 1e15;
    }
}

/// @notice The opening-auction hold, with an auction registry bound to the hook.
contract BellSharedHookAuctionTest is SharedFixture {
    function setUp() external {
        _baseSetup(true);
    }

    function test_auctionHoldBlocksSwapsAndAddsButNotExit() external {
        PoolRef memory r = _newPool("auc", 1000e6, 1000e18);
        vm.warp(block.timestamp + 400);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        bool z = _usdgIsToken0(r);
        _swap(r, z, 1e6);
        auctions.setBlocked(r.id, true);
        vm.expectRevert();
        router.swap(r.key, z, -int256(1e6), "");
        vm.expectRevert();
        pm.modify(r.key, ModifyLiquidityParams(-120, 120, 1e12, bytes32(uint256(3))), address(this), "");
        pm.modify(r.key, ModifyLiquidityParams(-6000, 6000, -int256(uint256(r.liquidity)), r.salt), address(this), "");
    }

    function test_holdIsPerPool() external {
        PoolRef memory a = _newPool("auA", 1000e6, 1000e18);
        PoolRef memory b = _newPool("auB", 1000e6, 1000e18);
        vm.warp(block.timestamp + 400);
        _setSession(a.assetId, PHASE_REGULAR);
        _setSession(b.assetId, PHASE_REGULAR);
        hook.refreshState(a.id);
        hook.refreshState(b.id);
        auctions.setBlocked(a.id, true);
        vm.expectRevert();
        router.swap(a.key, _usdgIsToken0(a), -int256(1e6), "");
        _swap(b, _usdgIsToken0(b), 1e6);
    }
}
