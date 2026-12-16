// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BaseHook} from "../../lib/openzeppelin-uniswap-hooks/src/base/BaseHook.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {
    PoolState, Buckets, PolicyView, Lifecycle, Mode, PoolClass, ReasonBits
} from "../types/ProtocolTypes.sol";
import {IBellEvents, IBellErrors} from "../interfaces/ProtocolEvents.sol";
import {PolicyConstants} from "../libraries/PolicyConstants.sol";
import {BellModeEvaluator} from "../BellModeEvaluator.sol";
import {BellPolicyOracle} from "../BellPolicyOracle.sol";
import {IBellSwapEvaluator} from "../types/SwapEvaluation.sol";
import {SeedAccounting} from "../libraries/SeedAccounting.sol";
import {IMsgSender} from "../../lib/v4-periphery/src/interfaces/IMsgSender.sol";
import {BellSharedValidator} from "./BellSharedValidator.sol";

interface IBellSharedAuctionRegistry {
    function blocksSwaps(bytes32 poolId) external view returns (bool);
}

/// @notice Per-pool configuration written once by `registerPool` and never again (4 slots).
struct PoolCfg {
    address token0;
    uint8 decimals0;
    uint8 decimals1;
    uint8 poolClass;
    bool registered;
    address token1;
    bytes32 asset0;
    bytes32 asset1;
}

/// @notice Per-pool seasoned depth state for dynamic caps (v7.1, 2 storage slots inside `Pool`).
/// @dev Anti-flash-LP: increases require >= 24h and >= 4 spaced observations (>= 4h apart) after `lastAddBlock`,
///      while withdrawals take effect immediately because `_caps` reads `min(liveL, settledLiquidity)` live.
struct DepthState {
    uint128 settledLiquidity;
    uint128 candidateLiquidity;
    uint64 epochStart;
    uint64 lastSampleAt;
    uint64 lastAddBlock;
    uint8 samples;
}

/// @notice Input of `registerPool`, sent by the factory in the same transaction as `PoolManager.initialize`.
struct PoolInit {
    address token0;
    address token1;
    bytes32 asset0;
    bytes32 asset1;
    uint8 poolClass;
    bytes32 requestHash;
    int24 tickLower;
    int24 tickUpper;
    bytes32 salt;
    uint128 liquidity;
}

/// @notice Immutable global dependencies, identical for every pool.
struct SharedDeps {
    address poolManager;
    address positionManager;
    address factory;
    address assetRegistry;
    address calendarRegistry;
    address safetyController;
    address sessionRegistry;
    BellPolicyOracle policyOracle;
    BellModeEvaluator modeEvaluator;
    BellSharedValidator validator;
    address auctionRegistry;
    bytes32 templateCodeHash;
}

/// @title BellSharedHook
/// @notice One immutable hook serving many pools on Uniswap's own PoolManager. Every piece of mutable state lives in
/// `_pools[poolId]`; no pool can read or write another pool's state.
/// @dev Port of BellHook + BellHookV2 + BellHookV3 (v7.0 scope: SESSION_ONLY, PUBLIC liquidity, empty hookData).
/// No owner, proxy, delegatecall or setter. Hook bits stay 0x2cc0: no remove-liquidity callback exists.
contract BellSharedHook is BaseHook, IBellEvents, IBellErrors {
    using PoolIdLibrary for PoolKey;

    error AuctionActive();
    error HookPaused();
    error UnknownPool();

    event DepthSettled(bytes32 indexed poolId, uint128 settledLiquidity);

    uint32 public constant apiVersion = 7;
    int24 public constant TICK_SPACING = 60;
    bytes32 public constant POLICY_ID = keccak256("bell-shared-v7.1");
    /// @dev Caps are derived from max(seed.principal, seasoned virtual depth / 20): 10% trade (= 1% move depth), 40% window, 5% closure.
    uint128 private constant TRADE_PCT = 10;
    uint128 private constant WINDOW_PCT = 40;
    uint128 private constant CLOSURE_PCT = 5;
    uint128 private constant MIN_SEED_RAW = 1_000;
    uint64 public constant DEPTH_EPOCH_SECONDS = 86_400;
    uint64 public constant DEPTH_SAMPLE_INTERVAL = 14_400;
    uint8 public constant DEPTH_MIN_SAMPLES = 4;
    uint256 private constant Q96 = 1 << 96;
    bytes32 private constant SNAPSHOT_TAG = keccak256("bell.shared.snapshot.v7");

    // ---- global immutables (same for every pool) ----
    address public immutable positionManager;
    address public immutable factory;
    address public immutable assetRegistry;
    address public immutable calendarRegistry;
    address public immutable safetyController;
    address public immutable sessionRegistry;
    BellPolicyOracle public immutable policyOracle;
    BellModeEvaluator public immutable modeEvaluator;
    BellSharedValidator public immutable validator;
    address public immutable auctionRegistry;
    bytes32 public immutable templateCodeHash;

    struct SeedContext {
        bytes32 requestHash;
        int24 tickLower;
        int24 tickUpper;
        bytes32 salt;
        uint128 liquidity;
        address provider;
        uint128[2] principal;
        bool initialized;
        bool modificationPending;
        bool captured;
        bool activated;
    }

    struct Pool {
        PoolCfg cfg;
        PoolState state;
        Buckets buckets;
        SeedContext seed;
        mapping(uint64 closureNonce => uint128[2] gross) episodeGross;
        DepthState depth;
    }

    /// @dev The ONLY mutable storage of this contract. Accessed only through `_ref`.
    mapping(bytes32 poolId => Pool) private _pools;

    struct PolicyEvaluation {
        PolicyView policy;
        bool beginLatch;
        bool releaseLatch;
        PoolState nextState;
    }

    constructor(SharedDeps memory d) BaseHook(IPoolManager(d.poolManager)) {
        if (d.templateCodeHash == bytes32(0)) revert BadConfig(keccak256("TEMPLATE_CODE_HASH"));
        if (d.poolManager.code.length == 0 || d.positionManager.code.length == 0 || d.factory == address(0)) {
            revert BadConfig(keccak256("DEPENDENCY"));
        }
        if (
            d.assetRegistry.code.length == 0 || d.calendarRegistry.code.length == 0
                || d.safetyController.code.length == 0 || d.sessionRegistry.code.length == 0
                || address(d.policyOracle).code.length == 0 || address(d.modeEvaluator).code.length == 0
                || address(d.validator).code.length == 0
        ) revert BadConfig(keccak256("DEPENDENCY"));
        if (d.auctionRegistry != address(0) && d.auctionRegistry.code.length == 0) {
            revert BadConfig(keccak256("AUCTION_REGISTRY"));
        }
        positionManager = d.positionManager;
        factory = d.factory;
        assetRegistry = d.assetRegistry;
        calendarRegistry = d.calendarRegistry;
        safetyController = d.safetyController;
        sessionRegistry = d.sessionRegistry;
        policyOracle = d.policyOracle;
        modeEvaluator = d.modeEvaluator;
        validator = d.validator;
        auctionRegistry = d.auctionRegistry;
        templateCodeHash = d.templateCodeHash;
    }

    /// @notice Exact normative mask 0x2cc0. No remove-liquidity callback, no return-delta flags.
    function getHookPermissions() public pure override returns (Hooks.Permissions memory permissions) {
        permissions.beforeInitialize = true;
        permissions.beforeAddLiquidity = true;
        permissions.afterAddLiquidity = true;
        permissions.beforeSwap = true;
        permissions.afterSwap = true;
    }

    // -------------------------------------------------------------------------
    // Storage access and identity
    // -------------------------------------------------------------------------

    /// @dev The single place `_pools` is indexed.
    function _ref(bytes32 id) private view returns (Pool storage p) {
        p = _pools[id];
    }

    function _pool(bytes32 id) private view returns (Pool storage p) {
        p = _ref(id);
        if (!p.cfg.registered) revert UnknownPool();
    }

    function _poolKey(PoolCfg storage c) private view returns (PoolKey memory key) {
        key.currency0 = Currency.wrap(c.token0);
        key.currency1 = Currency.wrap(c.token1);
        key.fee = LPFeeLibrary.DYNAMIC_FEE_FLAG;
        key.tickSpacing = TICK_SPACING;
        key.hooks = IHooks(address(this));
    }

    function _idOf(address token0, address token1) private view returns (bytes32) {
        PoolKey memory key = PoolKey(
            Currency.wrap(token0), Currency.wrap(token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, TICK_SPACING, IHooks(address(this))
        );
        return PoolId.unwrap(key.toId());
    }

    function _configHash(address token0, address token1, bytes32 asset0, bytes32 asset1, uint8 poolClass)
        private
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(block.chainid, address(this), templateCodeHash, POLICY_ID, token0, token1, asset0, asset1, poolClass)
        );
    }

    /// @notice SafetyController pause target for one pool. A shared hook cannot use its own address (that would pause
    /// every pool), so each pool has a derived address; the guardian pauses `pauseTarget(poolId)`.
    function pauseTarget(bytes32 poolId) public pure returns (address) {
        return address(uint160(uint256(poolId)));
    }

    // -------------------------------------------------------------------------
    // Registration (factory only)
    // -------------------------------------------------------------------------

    /// @notice Factory-only. Validates and records one pool's configuration, in the same transaction as
    /// `PoolManager.initialize`. Replaces BellHook's constructor and `beginSeed`.
    function registerPool(PoolInit calldata init) external returns (bytes32 poolId) {
        if (msg.sender != factory) revert Unauthorized();
        if (
            init.token0 == address(0) || init.token0 >= init.token1 || init.token0.code.length == 0
                || init.token1.code.length == 0
        ) revert BadConfig(keccak256("TOKENS"));
        if (init.asset0 == bytes32(0) || init.asset1 == bytes32(0) || init.asset0 == init.asset1) {
            revert BadConfig(keccak256("ASSETS"));
        }
        if (init.poolClass != uint8(PoolClass.SESSION_ONLY)) revert BadConfig(keccak256("POOL_CLASS"));
        if (
            init.requestHash == bytes32(0) || init.liquidity == 0 || init.tickLower >= init.tickUpper
                || init.tickLower < TickMath.MIN_TICK || init.tickUpper > TickMath.MAX_TICK
                || init.tickLower % TICK_SPACING != 0 || init.tickUpper % TICK_SPACING != 0
        ) revert BadSeed();
        (uint8 d0, uint8 d1) = validator.validate(init.token0, init.token1, init.asset0, init.asset1);

        poolId = _idOf(init.token0, init.token1);
        Pool storage p = _ref(poolId);
        if (p.cfg.registered) revert BadConfig(keccak256("POOL_EXISTS"));
        p.cfg = PoolCfg({
            token0: init.token0,
            decimals0: d0,
            decimals1: d1,
            poolClass: init.poolClass,
            registered: true,
            token1: init.token1,
            asset0: init.asset0,
            asset1: init.asset1
        });
        p.state.lifecycle = uint8(Lifecycle.DEPLOYED);
        p.state.mode = uint8(Mode.SETUP);
        p.seed.requestHash = init.requestHash;
        p.seed.tickLower = init.tickLower;
        p.seed.tickUpper = init.tickUpper;
        p.seed.salt = init.salt;
        p.seed.liquidity = init.liquidity;
    }

    // -------------------------------------------------------------------------
    // Callbacks
    // -------------------------------------------------------------------------

    function _beforeInitialize(address sender, PoolKey calldata key, uint160) internal override returns (bytes4) {
        Pool storage p = _pool(PoolId.unwrap(key.toId()));
        if (sender != factory) revert Unauthorized();
        if (p.state.lifecycle != uint8(Lifecycle.DEPLOYED) || p.seed.requestHash == bytes32(0) || p.seed.initialized) {
            revert BadSeed();
        }
        p.seed.initialized = true;
        p.state.lifecycle = uint8(Lifecycle.SEEDING);
        p.state.mode = uint8(Mode.SETUP);
        return IHooks.beforeInitialize.selector;
    }

    function _beforeAddLiquidity(
        address sender,
        PoolKey calldata key,
        ModifyLiquidityParams calldata params,
        bytes calldata hookData
    ) internal override returns (bytes4) {
        bytes32 id = PoolId.unwrap(key.toId());
        Pool storage p = _pool(id);
        _requireOpen(id);
        if (p.state.lifecycle == uint8(Lifecycle.LIVE) || p.state.lifecycle == uint8(Lifecycle.STAGED)) {
            _validatePublicIncrease(sender, hookData);
            return IHooks.beforeAddLiquidity.selector;
        }
        if (p.seed.modificationPending) revert BadSeed();
        _validateSeedModification(p, sender, params);
        p.seed.provider = sender;
        p.seed.modificationPending = true;
        return IHooks.beforeAddLiquidity.selector;
    }

    function _afterAddLiquidity(
        address sender,
        PoolKey calldata key,
        ModifyLiquidityParams calldata params,
        BalanceDelta delta,
        BalanceDelta feesAccrued,
        bytes calldata
    ) internal override returns (bytes4, BalanceDelta) {
        bytes32 id = PoolId.unwrap(key.toId());
        Pool storage p = _pool(id);
        if (p.state.lifecycle == uint8(Lifecycle.LIVE) || p.state.lifecycle == uint8(Lifecycle.STAGED)) {
            _observeDepth(id, p, true);
            return (IHooks.afterAddLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
        }
        if (!p.seed.modificationPending || p.seed.provider != sender || p.seed.captured) revert BadSeed();
        _validateSeedModification(p, sender, params);
        uint128[2] memory principal = SeedAccounting.seedPrincipal(delta, feesAccrued);
        p.seed.principal = principal;
        p.seed.modificationPending = false;
        p.seed.captured = true;
        emit SeedCaptured(id, principal[0], principal[1]);
        return (IHooks.afterAddLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
    }

    function _validateSeedModification(Pool storage p, address sender, ModifyLiquidityParams calldata params)
        private
        view
    {
        if (
            p.state.lifecycle != uint8(Lifecycle.SEEDING) || !p.seed.initialized || p.seed.captured
                || !_trustedSeedProvider(sender) || params.liquidityDelta <= 0
                || params.liquidityDelta != int256(uint256(p.seed.liquidity)) || params.tickLower != p.seed.tickLower
                || params.tickUpper != p.seed.tickUpper || params.salt != p.seed.salt
        ) revert BadSeed();
    }

    function _trustedSeedProvider(address sender) private view returns (bool) {
        return sender == positionManager && _positionManagerCaller() == factory;
    }

    function _validatePublicIncrease(address sender, bytes calldata hookData) private view {
        if (hookData.length != 0 || sender != positionManager || _positionManagerCaller() == address(0)) {
            revert Unauthorized();
        }
    }

    function _positionManagerCaller() private view returns (address initiator) {
        bytes4 selector = IMsgSender.msgSender.selector;
        uint256 gasLimit = PolicyConstants.MAX_STATIC_CALL_GAS;
        address pm = positionManager;
        assembly ("memory-safe") {
            mstore(0, selector)
            let success := staticcall(gasLimit, pm, 0, 4, 0, 32)
            let word := mload(0)
            if and(and(success, eq(returndatasize(), 32)), iszero(shr(160, word))) { initiator := word }
        }
    }

    /// @dev Opening-auction hold (BellHookV2) and the hook-level emergency switch. Never on a removal path.
    function _requireOpen(bytes32 id) private view {
        if (auctionRegistry != address(0) && IBellSharedAuctionRegistry(auctionRegistry).blocksSwaps(id)) {
            revert AuctionActive();
        }
        bytes4 selector = bytes4(keccak256("pauseState(bytes32)"));
        bytes32 target = keccak256(abi.encode(uint8(1), address(this)));
        address controller = safetyController;
        uint256 gasLimit = PolicyConstants.MAX_STATIC_CALL_GAS;
        bool paused;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, selector)
            mstore(add(ptr, 4), target)
            let ok := staticcall(gasLimit, controller, ptr, 36, ptr, 64)
            if and(ok, eq(returndatasize(), 64)) { paused := eq(mload(ptr), 1) }
        }
        if (paused) revert HookPaused();
    }

    function _beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        internal
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        bytes32 id = PoolId.unwrap(key.toId());
        Pool storage p = _pool(id);
        // v7.0: no oracle-update envelope. It would write to the existing SessionRegistry (isolation rule 1).
        if (hookData.length != 0) revert ContextMismatch();
        _requireOpen(id);
        _observeDepth(id, p, false);
        bytes32 callbackHash = _swapContextHash(sender, key, params, hookData);
        (uint160 preSqrtPriceX96,,,) = StateLibrary.getSlot0(poolManager, key.toId());
        IBellSwapEvaluator.Snapshot memory snapshot = policyOracle.prepareSwap(
            _policyInput(id, p),
            preSqrtPriceX96,
            [p.cfg.decimals0, p.cfg.decimals1],
            callbackHash,
            params.zeroForOne,
            params.amountSpecified,
            address(modeEvaluator)
        );
        _saveSnapshot(id, callbackHash, abi.encode(snapshot));
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, snapshot.lpFeeUnits | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }

    function _afterSwap(
        address sender,
        PoolKey calldata key,
        SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata hookData
    ) internal override returns (bytes4, int128) {
        bytes32 id = PoolId.unwrap(key.toId());
        Pool storage p = _pool(id);
        bytes32 callbackHash = _swapContextHash(sender, key, params, hookData);
        (bytes32 storedHash, bytes memory encoded) = _loadSnapshot(id);
        if (storedHash == bytes32(0) || callbackHash != storedHash) revert ContextMismatch();
        _settleSwap(p, key, callbackHash, abi.decode(encoded, (IBellSwapEvaluator.Snapshot)), delta);
        _clearSnapshot(id);
        return (IHooks.afterSwap.selector, 0);
    }

    function _swapContextHash(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        private
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(sender, key, params, keccak256(hookData)));
    }

    function _settleSwap(
        Pool storage p,
        PoolKey calldata key,
        bytes32 callbackHash,
        IBellSwapEvaluator.Snapshot memory snapshot,
        BalanceDelta delta
    ) private {
        (uint160 postSqrtPriceX96,,,) = StateLibrary.getSlot0(poolManager, key.toId());
        (Buckets memory nextBuckets, uint128[2] memory nextEpisode,) = policyOracle.settleSwap(
            snapshot,
            callbackHash,
            uint64(block.timestamp),
            postSqrtPriceX96,
            delta.amount0(),
            delta.amount1(),
            p.buckets,
            p.episodeGross[snapshot.context.closureNonce],
            address(modeEvaluator)
        );
        p.buckets = nextBuckets;
        if (snapshot.context.closedLatched) {
            p.episodeGross[snapshot.context.closureNonce] = nextEpisode;
        } else if (snapshot.context.mode == uint8(Mode.ACTIVE)) {
            p.state.oldValidUntil = snapshot.context.validUntil;
        }
    }

    // ---- transient snapshot, keyed by poolId ----

    function _tbase(bytes32 id) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(SNAPSHOT_TAG, id)));
    }

    function _saveSnapshot(bytes32 id, bytes32 callbackHash, bytes memory encoded) private {
        uint256 base = _tbase(id);
        uint256 words = encoded.length / 32;
        assembly ("memory-safe") {
            tstore(base, words)
            tstore(add(base, 1), callbackHash)
            let src := add(encoded, 32)
            for { let i := 0 } lt(i, words) { i := add(i, 1) } {
                tstore(add(add(base, 2), i), mload(add(src, mul(i, 32))))
            }
        }
    }

    function _loadSnapshot(bytes32 id) private view returns (bytes32 callbackHash, bytes memory encoded) {
        uint256 base = _tbase(id);
        assembly ("memory-safe") {
            let words := tload(base)
            callbackHash := tload(add(base, 1))
            encoded := mload(0x40)
            mstore(encoded, mul(words, 32))
            let dst := add(encoded, 32)
            for { let i := 0 } lt(i, words) { i := add(i, 1) } {
                mstore(add(dst, mul(i, 32)), tload(add(add(base, 2), i)))
            }
            mstore(0x40, add(dst, mul(words, 32)))
        }
    }

    function _clearSnapshot(bytes32 id) private {
        uint256 base = _tbase(id);
        assembly ("memory-safe") {
            tstore(add(base, 1), 0)
            tstore(base, 0)
        }
    }

    // -------------------------------------------------------------------------
    // Activation (factory only) and checkpoints
    // -------------------------------------------------------------------------

    function activatePool(bytes32 poolId, bytes32 requestHash, uint256 tokenId) external {
        if (msg.sender != factory) revert Unauthorized();
        Pool storage p = _pool(poolId);
        if (
            p.state.lifecycle != uint8(Lifecycle.SEEDING) || !p.seed.initialized || !p.seed.captured
                || p.seed.activated || p.seed.modificationPending || requestHash == bytes32(0)
                || requestHash != p.seed.requestHash || tokenId == 0
        ) revert BadSeed();
        uint128[2] memory principal = p.seed.principal;
        if (principal[0] < MIN_SEED_RAW || principal[1] < MIN_SEED_RAW) revert BadSeed();
        // Derived caps satisfy the closure-cap bound by construction; check it against the evaluator anyway.
        (uint128[2] memory trade, uint128[2] memory window, uint128[2] memory closure) = _caps(poolId, p);
        uint128[2] memory maximumClosure = modeEvaluator.maximumClosureCap(trade, window, principal);
        if (closure[0] > maximumClosure[0] || closure[1] > maximumClosure[1]) revert BadSeed();
        if (block.timestamp > type(uint64).max || block.timestamp < PolicyConstants.REOPEN_MINIMUM_SEPARATION_SECONDS) {
            revert BadSeed();
        }
        (uint8 activationStatus, uint64 validUntil, uint64[2] memory observations) = _activationStatus(poolId, p);
        if (activationStatus == 0) revert BadSeed();

        p.seed.activated = true;
        if (activationStatus == 3) {
            p.state.lifecycle = uint8(Lifecycle.STAGED);
            p.state.mode = uint8(Mode.SETUP);
            p.state.bellStart = 0;
            return;
        }
        p.state.lifecycle = uint8(Lifecycle.LIVE);
        p.state.mode = uint8(Mode.HALTED);
        p.state.bellStart = uint64(block.timestamp);
        p.state.oldValidUntil = validUntil;
        p.state.lastOpenObservations = observations;
        p.state.reopenBaseObservations = observations;
    }

    function getPolicy(bytes32 poolId) external view returns (PolicyView memory) {
        Pool storage p = _pool(poolId);
        return _evaluatePolicy(poolId, p, false).policy;
    }

    function refreshState(bytes32 poolId) external returns (PolicyView memory policy) {
        Pool storage p = _pool(poolId);
        if (p.state.lifecycle == uint8(Lifecycle.STAGED)) {
            (bool activated, PolicyView memory stagedPolicy) = _activateStaged(poolId, p);
            if (activated) return stagedPolicy;
            return _evaluatePolicy(poolId, p, false).policy;
        }
        _observeDepth(poolId, p, false);
        return _checkpoint(poolId, p);
    }

    /// @notice Permissionless observation checkpoint for one pool's seasoned active liquidity (v7.1 dynamic caps).
    function syncDepth(bytes32 poolId) external returns (DepthState memory) {
        Pool storage p = _pool(poolId);
        if (p.state.lifecycle == uint8(Lifecycle.LIVE) || p.state.lifecycle == uint8(Lifecycle.STAGED)) {
            _observeDepth(poolId, p, false);
        }
        return p.depth;
    }

    function _observeDepth(bytes32 id, Pool storage p, bool isAdd) private {
        uint128 liveL = StateLibrary.getLiquidity(poolManager, PoolId.wrap(id));
        DepthState storage d = p.depth;
        if (liveL < d.settledLiquidity) d.settledLiquidity = liveL;
        if (liveL < d.candidateLiquidity) d.candidateLiquidity = liveL;
        uint64 curBlock = block.number > type(uint64).max ? type(uint64).max : uint64(block.number);
        if (isAdd) {
            d.lastAddBlock = curBlock;
            return;
        }
        // Same-block add guard: an addLiquidity transaction can never start, sample, or promote an increase.
        if (curBlock <= d.lastAddBlock) return;
        uint64 nowTs = block.timestamp > type(uint64).max ? type(uint64).max : uint64(block.timestamp);
        uint128 baseL = d.settledLiquidity > p.seed.liquidity ? d.settledLiquidity : p.seed.liquidity;
        if (d.candidateLiquidity <= baseL) {
            if (liveL > baseL) {
                d.candidateLiquidity = liveL;
                d.epochStart = nowTs;
                d.lastSampleAt = nowTs;
                d.samples = 1;
            }
            return;
        }
        // An upgrade is maturing: record spaced observations and promote after >= 24h & >= 4 spaced samples.
        if (nowTs >= d.lastSampleAt + DEPTH_SAMPLE_INTERVAL) {
            d.lastSampleAt = nowTs;
            if (d.samples < type(uint8).max) d.samples += 1;
        }
        if (nowTs >= d.epochStart + DEPTH_EPOCH_SECONDS && d.samples >= DEPTH_MIN_SAMPLES) {
            d.settledLiquidity = d.candidateLiquidity;
            emit DepthSettled(id, d.settledLiquidity);
            if (liveL > d.settledLiquidity) {
                d.candidateLiquidity = liveL;
                d.epochStart = nowTs;
                d.lastSampleAt = nowTs;
                d.samples = 1;
            } else {
                d.samples = 0;
                d.epochStart = nowTs;
            }
        }
    }

    function activateStagedPool(bytes32 poolId) external returns (PolicyView memory policy) {
        (, policy) = _activateStaged(poolId, _pool(poolId));
    }

    function _activateStaged(bytes32 id, Pool storage p) private returns (bool activated, PolicyView memory policy) {
        if (
            p.state.lifecycle != uint8(Lifecycle.STAGED) || !p.seed.activated || !p.seed.captured
                || p.seed.modificationPending || block.timestamp > type(uint64).max
        ) {
            return (false, _evaluatePolicy(id, p, false).policy);
        }
        (uint8 activationStatus, uint64 validUntil, uint64[2] memory observations) = _activationStatus(id, p);
        if (activationStatus != 1 && activationStatus != 2) return (false, _evaluatePolicy(id, p, false).policy);
        p.state.lifecycle = uint8(Lifecycle.LIVE);
        p.state.bellStart = uint64(block.timestamp);
        p.state.oldValidUntil = validUntil;
        p.state.lastOpenObservations = observations;
        p.state.reopenBaseObservations = observations;
        p.state.mode = activationStatus == 2 ? uint8(Mode.HALTED) : uint8(Mode.ACTIVE);
        policy = _checkpoint(id, p);
        return (true, policy);
    }

    function _activationStatus(bytes32 id, Pool storage p) private view returns (uint8, uint64, uint64[2] memory) {
        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(poolManager, PoolId.wrap(id));
        return policyOracle.activationStatus(_policyInput(id, p), sqrtPriceX96, [p.cfg.decimals0, p.cfg.decimals1]);
    }

    function _checkpoint(bytes32 id, Pool storage p) private returns (PolicyView memory policy) {
        PolicyEvaluation memory evaluation = _evaluatePolicy(id, p, true);
        policy = evaluation.policy;
        p.state = evaluation.nextState;
        if (evaluation.beginLatch) emit ClosureStarted(id, evaluation.nextState.closureNonce);
        if (evaluation.releaseLatch) emit ClosureEnded(id, evaluation.nextState.closureNonce);
        emit ModeCheckpoint(id, policy.mode, policy.reasonBits, policy.closureNonce, evaluation.nextState.reopenCandidateAt);
    }

    // -------------------------------------------------------------------------
    // Policy evaluator (same projection as BellHook, per pool)
    // -------------------------------------------------------------------------

    function _evaluatePolicy(bytes32 id, Pool storage p, bool checkpoint)
        private
        view
        returns (PolicyEvaluation memory evaluation)
    {
        PoolState memory snapshot = p.state;
        BellPolicyOracle.Output memory o = policyOracle.evaluate(
            _policyInput(id, p), p.buckets.currentGross, p.buckets.previousGross, p.episodeGross[snapshot.closureNonce]
        );
        evaluation.policy = _projectPolicy(o, checkpoint);
        evaluation.beginLatch = o.beginLatch;
        evaluation.releaseLatch = o.releaseLatch;
        evaluation.nextState = _projectState(snapshot, o);
        evaluation.policy.stateHash = _stateHash(
            p, _hashState(snapshot, evaluation.nextState, o, evaluation.policy, checkpoint), o.dependencyHash
        );
        if (checkpoint) evaluation.policy.closureNonce = evaluation.nextState.closureNonce;
    }

    function _projectPolicy(BellPolicyOracle.Output memory o, bool checkpoint)
        private
        pure
        returns (PolicyView memory policy)
    {
        policy.mode = o.mode;
        policy.canSwap = o.canSwap;
        policy.reasonBits = o.reasonBits;
        if (!checkpoint && (o.releaseLatch || o.releaseRecovery)) {
            policy.mode = uint8(Mode.RECOVERING);
            policy.canSwap = false;
            policy.reasonBits = o.reasonBits | ReasonBits.RECOVERY_PENDING;
        } else if (!checkpoint && o.beginLatch) {
            policy.canSwap = false;
        }
        policy.phase = o.phase;
        policy.flags = o.flags;
        policy.lpFeeUnits = o.lpFeeUnits;
        policy.bandBps = o.bandBps;
        policy.effectiveTradeCap = o.effectiveTradeCap;
        policy.effectiveWindowCap = o.effectiveWindowCap;
        policy.rollingRemaining = o.rollingRemaining;
        policy.closureRemaining = o.closureRemaining;
        policy.referencePrice18 = o.referencePrice18;
        policy.validUntil = o.validUntil;
        policy.closureNonce = o.closureNonce;
        policy.configHash = o.configHash;
    }

    function _projectState(PoolState memory snapshot, BellPolicyOracle.Output memory o)
        private
        pure
        returns (PoolState memory nextState)
    {
        nextState.lifecycle = snapshot.lifecycle;
        nextState.mode = o.decisionMode;
        nextState.closedLatched = o.latch;
        nextState.closureNonce = o.decisionClosureNonce;
        nextState.reopenCandidateAt = o.reopenCandidateAt;
        nextState.oldValidUntil = o.oldValidUntil;
        nextState.reopenBaseObservations = o.reopenBaseObservations;
        nextState.lastOpenObservations = o.lastOpenObservations;
        nextState.pauseNonce = o.poolPauseOk ? o.pauseNonce : snapshot.pauseNonce;
        nextState.bellStart = snapshot.bellStart;
        nextState.corporateUntil = snapshot.corporateUntil;
    }

    function _hashState(
        PoolState memory snapshot,
        PoolState memory nextState,
        BellPolicyOracle.Output memory o,
        PolicyView memory policy,
        bool checkpoint
    ) private pure returns (PoolState memory hashState) {
        if (checkpoint) {
            hashState = nextState;
            return hashState;
        }
        hashState = snapshot;
        if (!o.releaseLatch && !o.releaseRecovery) {
            hashState.mode = policy.mode;
            hashState.reopenCandidateAt = o.reopenCandidateAt;
            hashState.oldValidUntil = o.oldValidUntil;
            hashState.reopenBaseObservations = o.reopenBaseObservations;
            hashState.lastOpenObservations = o.lastOpenObservations;
        }
        if (o.poolPauseOk) hashState.pauseNonce = o.pauseNonce;
    }

    function _stateHash(Pool storage p, PoolState memory snapshot, bytes32 dependencyHash)
        private
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                _configHashOf(p.cfg), sessionRegistry, snapshot, p.buckets, p.episodeGross[snapshot.closureNonce], dependencyHash
            )
        );
    }

    function _configHashOf(PoolCfg storage c) private view returns (bytes32) {
        return _configHash(c.token0, c.token1, c.asset0, c.asset1, c.poolClass);
    }

    /// @dev Caps derived from max(seed.principal, seasoned 1%-move virtual depth * 10). Zero before the seed is captured.
    function _caps(bytes32 id, Pool storage p)
        private
        view
        returns (uint128[2] memory trade, uint128[2] memory window, uint128[2] memory closure)
    {
        uint128[2] memory principal = p.seed.principal;
        uint128 settled = p.depth.settledLiquidity;
        if (settled != 0) {
            uint128 liveL = StateLibrary.getLiquidity(poolManager, PoolId.wrap(id));
            uint128 effL = liveL <= p.seed.liquidity ? 0 : (liveL < settled ? liveL : settled);
            if (effL != 0) {
                (uint160 sqrtP,,,) = StateLibrary.getSlot0(poolManager, PoolId.wrap(id));
                if (sqrtP != 0) {
                    // Exact 1% price-move depth is virtualReserve / 200; equivalent principal (where 10% = 1% depth) is virtualReserve / 20.
                    uint256 eq0 = FullMath.mulDiv(effL, Q96, sqrtP) / 20;
                    uint256 eq1 = FullMath.mulDiv(effL, sqrtP, Q96) / 20;
                    uint256 maxP = type(uint128).max / 100;
                    if (eq0 > maxP) eq0 = maxP;
                    if (eq1 > maxP) eq1 = maxP;
                    if (eq0 > principal[0]) principal[0] = uint128(eq0);
                    if (eq1 > principal[1]) principal[1] = uint128(eq1);
                }
            }
        }
        for (uint256 i; i < 2; ++i) {
            trade[i] = uint128(uint256(principal[i]) * TRADE_PCT / 100);
            window[i] = uint128(uint256(principal[i]) * WINDOW_PCT / 100);
            closure[i] = uint128(uint256(principal[i]) * CLOSURE_PCT / 100);
        }
    }

    function _policyInput(bytes32 id, Pool storage p) private view returns (BellPolicyOracle.Input memory input) {
        PoolCfg memory c = p.cfg;
        input.configHash = _configHash(c.token0, c.token1, c.asset0, c.asset1, c.poolClass);
        input.poolId = id;
        // The oracle uses `hook` only as the pool's SafetyController pause target; a derived per-pool address keeps
        // one pool's pause from reading as another's.
        input.hook = pauseTarget(id);
        input.token0 = c.token0;
        input.token1 = c.token1;
        input.asset0 = c.asset0;
        input.asset1 = c.asset1;
        input.assetRegistry = assetRegistry;
        input.calendarRegistry = calendarRegistry;
        input.safetyController = safetyController;
        input.sessionRegistry = sessionRegistry;
        input.poolClass = c.poolClass;
        input.executionReady = true;
        input.nowTime = block.timestamp > type(uint64).max ? type(uint64).max : uint64(block.timestamp);
        PoolState memory s = p.state;
        input.bellStart = s.bellStart;
        input.corporateUntil = s.corporateUntil;
        (input.tradeCap, input.windowCap, input.closureCap) = _caps(id, p);
        input.state = s;
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------

    function isRegistered(bytes32 poolId) external view returns (bool) {
        return _ref(poolId).cfg.registered;
    }

    function poolCfg(bytes32 poolId) external view returns (PoolCfg memory) {
        return _pool(poolId).cfg;
    }

    function poolKey(bytes32 poolId) external view returns (PoolKey memory) {
        return _poolKey(_pool(poolId).cfg);
    }

    function configHash(bytes32 poolId) external view returns (bytes32) {
        return _configHashOf(_pool(poolId).cfg);
    }

    /// @notice Config hash a pool would get, for the factory's request binding before registration.
    function configHashFor(address token0, address token1, bytes32 asset0, bytes32 asset1, uint8 poolClass)
        external
        view
        returns (bytes32)
    {
        return _configHash(token0, token1, asset0, asset1, poolClass);
    }

    function poolIdFor(address token0, address token1) external view returns (bytes32) {
        return _idOf(token0, token1);
    }

    function state(bytes32 poolId) external view returns (PoolState memory) {
        return _pool(poolId).state;
    }

    function buckets(bytes32 poolId) external view returns (Buckets memory) {
        return _pool(poolId).buckets;
    }

    function episodeGross(bytes32 poolId, uint64 nonce) external view returns (uint128[2] memory) {
        return _pool(poolId).episodeGross[nonce];
    }

    /// @notice Derived (trade, window, closure) caps per currency; zero until the seed is captured.
    function derivedCaps(bytes32 poolId)
        external
        view
        returns (uint128[2] memory trade, uint128[2] memory window, uint128[2] memory closure)
    {
        return _caps(poolId, _pool(poolId));
    }

    function depthState(bytes32 poolId) external view returns (DepthState memory) {
        return _pool(poolId).depth;
    }

    function seedPrincipal(bytes32 poolId) external view returns (uint128[2] memory) {
        return _pool(poolId).seed.principal;
    }

    function seedPositionId(bytes32 poolId) external view returns (uint256) {
        return uint256(_pool(poolId).seed.salt);
    }

    function seedCaptured(bytes32 poolId) external view returns (bool) {
        return _pool(poolId).seed.captured;
    }
}
