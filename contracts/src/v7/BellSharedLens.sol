// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IBellSwapLens} from "../interfaces/IBellSwapLens.sol";
import {IBellErrors} from "../interfaces/ProtocolEvents.sol";
import {ICalendarRegistry, IAssetRegistry, ISafetyController} from "../interfaces/IBellProtocol.sol";
import {BellSharedHook, PoolCfg} from "./BellSharedHook.sol";
import {BellPolicyOracle} from "../BellPolicyOracle.sol";
import {BellModeEvaluator} from "../BellModeEvaluator.sol";
import {IBellSwapEvaluator} from "../types/SwapEvaluation.sol";
import {PoolConfig, PoolState, PolicyView, Buckets, CalendarLeaf, AssetDescriptor} from "../types/ProtocolTypes.sol";
import {FlowBudget} from "../libraries/FlowBudget.sol";
import {FeePolicy} from "../libraries/FeePolicy.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {TickBitmap} from "@uniswap/v4-core/src/libraries/TickBitmap.sol";
import {BitMath} from "@uniswap/v4-core/src/libraries/BitMath.sol";
import {SwapMath} from "@uniswap/v4-core/src/libraries/SwapMath.sol";
import {LiquidityMath} from "@uniswap/v4-core/src/libraries/LiquidityMath.sol";
import {ProtocolFeeLibrary} from "@uniswap/v4-core/src/libraries/ProtocolFeeLibrary.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {Pool} from "@uniswap/v4-core/src/libraries/Pool.sol";

interface ISharedAuctionRegistryView {
    function blocksSwaps(bytes32 poolId) external view returns (bool);
    function auctionFor(bytes32 poolId) external view returns (address);
}

interface ISharedAuctionStage {
    function currentStage() external view returns (uint8);
}

/// @notice Ownerless, non-proxy reader for every pool of the shared hook. Port of BellUnifiedLens: the hook is fixed at
/// construction and every call names the pool. Quotes and swap admission use the same oracle and evaluator as the hook.
/// @dev v1 shapes kept where an off-chain consumer reads them: `getSwapStatus`, `getPoolInfo`, `quoteExactIn`, `listPools`,
/// `hookForPool`, the `PoolListed` event, and the 21-field `PoolConfig` (from `config(poolId)`).
contract BellSharedLens {
    using StateLibrary for IPoolManager;
    using SafeCast for uint256;
    using SafeCast for int256;

    error NotRegistered();
    error QuoteStepLimit();

    event PoolListed(bytes32 indexed poolId, address indexed hook, address indexed factory);

    uint256 private constant MAX_QUOTE_STEPS = 32768;
    uint256 private constant MAX_SEARCH_STEPS = 40;
    bytes32 private constant QUOTE_HASH = keccak256("BELL_SWAP_LENS");

    BellSharedHook public hook; // set once in the constructor
    mapping(bytes32 poolId => bool) private _listed;
    bytes32[] private _pools;

    constructor(BellSharedHook hook_) {
        if (address(hook_).code.length == 0) revert NotRegistered();
        hook = hook_;
    }

    // ------------------------------------------------------------------ listing

    /// @notice Permissionless. Lists a pool the hook has registered; a lookalike or unregistered id is rejected.
    function register(bytes32 poolId) external {
        if (!hook.isRegistered(poolId)) revert NotRegistered();
        if (_listed[poolId]) return;
        _listed[poolId] = true;
        _pools.push(poolId);
        emit PoolListed(poolId, address(hook), hook.factory());
    }

    function listPools() external view returns (bytes32[] memory) {
        return _pools;
    }

    function hookForPool(bytes32 poolId) public view returns (address) {
        return _listed[poolId] ? address(hook) : address(0);
    }

    // ------------------------------------------------------------------ per-pool views

    /// @notice The v1 `PoolConfig` shape, with the shared-hook values (derived caps, no treasury or reference adapters).
    function config(bytes32 poolId) public view returns (PoolConfig memory c) {
        PoolCfg memory p = hook.poolCfg(poolId);
        (uint128[2] memory trade, uint128[2] memory window, uint128[2] memory closure) = hook.derivedCaps(poolId);
        c.token0 = p.token0;
        c.token1 = p.token1;
        c.asset0 = p.asset0;
        c.asset1 = p.asset1;
        c.poolManager = address(hook.poolManager());
        c.positionManager = hook.positionManager();
        c.factory = hook.factory();
        c.assetRegistry = hook.assetRegistry();
        c.calendarRegistry = hook.calendarRegistry();
        c.safetyController = hook.safetyController();
        c.poolClass = p.poolClass;
        c.tickSpacing = hook.TICK_SPACING();
        c.tradeCap = trade;
        c.windowCap = window;
        c.closureCap = closure;
        c.policyId = hook.POLICY_ID();
    }

    function getPolicy(bytes32 poolId) external view returns (PolicyView memory) {
        return hook.getPolicy(poolId);
    }

    function state(bytes32 poolId) external view returns (PoolState memory) {
        return hook.state(poolId);
    }

    function slot0(bytes32 poolId) external view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee) {
        return hook.poolManager().getSlot0(PoolId.wrap(poolId));
    }

    function liquidity(bytes32 poolId) external view returns (uint128) {
        return hook.poolManager().getLiquidity(PoolId.wrap(poolId));
    }

    function getPoolInfo(bytes32 poolId)
        public
        view
        returns (address hook_, uint16 hookFlags, bool hasAuction, address auction)
    {
        hook_ = hookForPool(poolId);
        if (hook_ == address(0)) return (address(0), 0, false, address(0));
        hookFlags = uint16(uint160(hook_) & 0x3fff);
        address registry = hook.auctionRegistry();
        if (registry != address(0)) auction = ISharedAuctionRegistryView(registry).auctionFor(poolId);
        hasAuction = auction != address(0);
    }

    // ------------------------------------------------------------------ quotes

    function quoteExactIn(bytes32 poolId, bool zeroForOne, uint256 amountIn)
        external
        view
        returns (bool ok, bytes4 reason, uint256 amountOut, uint24 feePips, uint256 maxIn)
    {
        IBellSwapLens.SwapStatus memory status = getSwapStatus(poolId, zeroForOne, amountIn);
        ok = status.allowed;
        reason = status.reason;
        feePips = status.currentFeePips;
        if (hookForPool(poolId) == address(0)) return (ok, reason, 0, feePips, 0);
        if (ok) (, amountOut,) = _try(poolId, zeroForOne, amountIn);
        maxIn = _maxIn(poolId, zeroForOne, zeroForOne ? status.maxIn0 : status.maxIn1);
    }

    function _maxIn(bytes32 poolId, bool zeroForOne, uint256 cap) private view returns (uint256 low) {
        if (cap == 0) return 0;
        (bool fits,, bytes4 why) = _try(poolId, zeroForOne, cap);
        if (fits) return cap;
        if (why == BellModeEvaluator.InvalidActualDelta.selector) return 0;
        uint256 high = cap;
        for (uint256 i; i < MAX_SEARCH_STEPS && high - low > low / 10_000 + 1; ++i) {
            uint256 mid = low + (high - low) / 2;
            (fits,,) = _try(poolId, zeroForOne, mid);
            if (fits) low = mid;
            else high = mid;
        }
    }

    function _held(bytes32 poolId) private view returns (bytes4 selector) {
        address registry = hook.auctionRegistry();
        if (registry != address(0) && ISharedAuctionRegistryView(registry).blocksSwaps(poolId)) {
            return BellSharedHook.AuctionActive.selector;
        }
        (bool paused,) = ISafetyController(hook.safetyController()).pauseState(keccak256(abi.encode(uint8(1), address(hook))));
        if (paused) return BellSharedHook.HookPaused.selector;
    }

    function _try(bytes32 poolId, bool zeroForOne, uint256 amountIn) private view returns (bool, uint256, bytes4) {
        if (amountIn == 0 || amountIn > uint256(type(int256).max)) return (false, 0, 0);
        if (_held(poolId) != bytes4(0)) return (false, 0, 0);
        try this.prepareQuote(poolId, zeroForOne, amountIn) returns (IBellSwapEvaluator.Snapshot memory snapshot) {
            try this.checkQuote(poolId, snapshot) returns (uint256 out) {
                return (true, out, 0);
            } catch (bytes memory reason) {
                return (false, 0, bytes4(reason));
            }
        } catch (bytes memory reason) {
            return (false, 0, bytes4(reason));
        }
    }

    function getSwapStatus(bytes32 poolId, bool zeroForOne, uint256 amountIn)
        public
        view
        returns (IBellSwapLens.SwapStatus memory status)
    {
        if (hookForPool(poolId) == address(0)) {
            status.reason = IBellSwapLens.PoolNotBound.selector;
            return status;
        }
        PoolConfig memory c = config(poolId);
        PolicyView memory policy = hook.getPolicy(poolId);
        status.session = policy.phase;
        status.nextTransition = _nextTransition(c);
        (,,, address auction) = getPoolInfo(poolId);
        bytes4 held = _held(poolId);
        if (auction != address(0)) status.auctionWindow = ISharedAuctionStage(auction).currentStage() == 2; // Stage.OPEN (IDLE, ARMED, OPEN, ...)

        uint256 probe = amountIn == 0 || amountIn > uint256(type(int256).max) ? 1 : amountIn;
        try this.prepareQuote(poolId, zeroForOne, probe) returns (IBellSwapEvaluator.Snapshot memory snapshot) {
            status.currentFeePips = snapshot.lpFeeUnits;
            (status.maxIn0, status.maxIn1) = _remaining(poolId, snapshot);
            if (held != bytes4(0)) {
                status.reason = held;
            } else if (amountIn == 0 || amountIn > uint256(type(int256).max)) {
                status.reason = BellModeEvaluator.InvalidSwapContext.selector;
            } else {
                try this.checkQuote(poolId, snapshot) returns (uint256) {
                    status.allowed = true;
                } catch (bytes memory reason) {
                    status.reason = bytes4(reason);
                }
            }
        } catch (bytes memory reason) {
            status.reason = held != bytes4(0) ? held : bytes4(reason);
            try this.readFee(poolId, policy, hook.state(poolId), c) returns (uint24 fee) {
                status.currentFeePips = fee;
            } catch {}
        }
        if (amountIn == 0) {
            status.allowed = false;
            status.reason = IPoolManager.SwapAmountCannotBeZero.selector;
        }
    }

    /// @dev External only so canonical evaluator errors can be caught without any state write.
    function prepareQuote(bytes32 poolId, bool direction, uint256 amount)
        external
        view
        returns (IBellSwapEvaluator.Snapshot memory)
    {
        PoolCfg memory p = hook.poolCfg(poolId);
        PoolState memory s = hook.state(poolId);
        BellPolicyOracle.Input memory input;
        input.configHash = hook.configHash(poolId);
        input.poolId = poolId;
        input.hook = hook.pauseTarget(poolId);
        input.token0 = p.token0;
        input.token1 = p.token1;
        input.asset0 = p.asset0;
        input.asset1 = p.asset1;
        input.assetRegistry = hook.assetRegistry();
        input.calendarRegistry = hook.calendarRegistry();
        input.safetyController = hook.safetyController();
        input.sessionRegistry = hook.sessionRegistry();
        input.poolClass = p.poolClass;
        input.executionReady = true;
        input.nowTime = block.timestamp > type(uint64).max ? type(uint64).max : uint64(block.timestamp);
        input.bellStart = s.bellStart;
        input.corporateUntil = s.corporateUntil;
        (input.tradeCap, input.windowCap, input.closureCap) = hook.derivedCaps(poolId);
        input.state = s;
        (uint160 price,,,) = hook.poolManager().getSlot0(PoolId.wrap(poolId));
        return hook.policyOracle()
            .prepareSwap(input, price, [p.decimals0, p.decimals1], QUOTE_HASH, direction, -amount.toInt256(), address(hook.modeEvaluator()));
    }

    function checkQuote(bytes32 poolId, IBellSwapEvaluator.Snapshot calldata snapshot) external view returns (uint256 amountOut) {
        (uint160 price, int128 delta0, int128 delta1) = _quote(poolId, snapshot);
        amountOut = uint256(uint128(snapshot.zeroForOne ? delta1 : delta0));
        hook.modeEvaluator()
            .settle(
                snapshot,
                QUOTE_HASH,
                uint64(block.timestamp),
                price,
                delta0,
                delta1,
                hook.buckets(poolId),
                hook.episodeGross(poolId, snapshot.context.closureNonce)
            );
    }

    function _remaining(bytes32 poolId, IBellSwapEvaluator.Snapshot memory snapshot) private view returns (uint256 a, uint256 b) {
        Buckets memory buckets = FlowBudget.rollBuckets(hook.buckets(poolId), snapshot.context.timestamp);
        uint128[2] memory episode = hook.episodeGross(poolId, snapshot.context.closureNonce);
        uint256[2] memory caps;
        for (uint256 i; i < 2; ++i) {
            uint256 used = uint256(buckets.currentGross[i]) + buckets.previousGross[i];
            uint256 window = snapshot.effectiveWindowCap[i];
            caps[i] = window > used ? window - used : 0;
            if (caps[i] > snapshot.effectiveTradeCap[i]) caps[i] = snapshot.effectiveTradeCap[i];
            if (snapshot.context.closedLatched) {
                uint256 closure = snapshot.context.closureCap[i] > episode[i] ? snapshot.context.closureCap[i] - episode[i] : 0;
                if (caps[i] > closure) caps[i] = closure;
            }
        }
        return (caps[0], caps[1]);
    }

    function _nextTransition(PoolConfig memory c) private view returns (uint64 next) {
        bytes32[2] memory assets = [c.asset0, c.asset1];
        for (uint256 i; i < 2; ++i) {
            try IAssetRegistry(c.assetRegistry).descriptor(assets[i]) returns (AssetDescriptor memory descriptor) {
                if (!descriptor.isStock) continue;
            } catch {
                return 0;
            }
            try ICalendarRegistry(c.calendarRegistry).currentInterval(assets[i]) returns (CalendarLeaf memory leaf) {
                if (leaf.assetId != assets[i] || leaf.start > block.timestamp || leaf.end <= block.timestamp) return 0;
                if (next == 0 || leaf.end < next) next = leaf.end;
            } catch {
                return 0;
            }
        }
    }

    /// @dev SESSION_ONLY only (v7.0): no reference price, so no repricing leg.
    function readFee(bytes32, PolicyView memory p, PoolState memory s, PoolConfig memory) external view returns (uint24) {
        if (p.phase == 0 || s.bellStart == 0 || s.bellStart > block.timestamp) return 0;
        uint24 base = p.phase == 2 ? 500 : p.phase == 1 || p.phase == 3 ? 3000 : p.phase == 4 ? 5000 : 10000;
        bool fallbackMode = (p.flags & 2) != 0;
        return FeePolicy.effectiveLpFee(
            fallbackMode ? 10000 : base, uint64(block.timestamp - s.bellStart), s.corporateUntil > block.timestamp, false
        );
    }

    struct QuoteState {
        uint160 price;
        int24 tick;
        uint128 liquidity;
        int256 remaining;
        uint256 output;
    }

    /// @dev Read-only projection of v4 Pool.swap (same rounding, bitmap traversal and protocol-fee composition as core).
    function _quote(bytes32 poolId, IBellSwapEvaluator.Snapshot calldata snapshot)
        private
        view
        returns (uint160 price, int128 delta0, int128 delta1)
    {
        IPoolManager manager = hook.poolManager();
        PoolId pool = PoolId.wrap(poolId);
        QuoteState memory q;
        uint24 protocol;
        (q.price, q.tick, protocol,) = manager.getSlot0(pool);
        q.liquidity = manager.getLiquidity(pool);
        q.remaining = snapshot.amountSpecified;
        bool direction = snapshot.zeroForOne;
        uint16 protocolFee = direction ? ProtocolFeeLibrary.getZeroForOneFee(protocol) : ProtocolFeeLibrary.getOneForZeroFee(protocol);
        uint24 fee = protocolFee == 0 ? snapshot.lpFeeUnits : ProtocolFeeLibrary.calculateSwapFee(protocolFee, snapshot.lpFeeUnits);
        uint160 limit = direction ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        if (direction ? limit >= q.price : limit <= q.price) revert Pool.PriceLimitAlreadyExceeded(q.price, limit);
        uint256 steps;
        int24 spacing = hook.TICK_SPACING();
        while (q.remaining != 0 && q.price != limit) {
            if (++steps > MAX_QUOTE_STEPS) revert QuoteStepLimit();
            (int24 next, bool initialized) = _nextTick(manager, pool, q.tick, spacing, direction);
            if (next < TickMath.MIN_TICK) next = TickMath.MIN_TICK;
            if (next > TickMath.MAX_TICK) next = TickMath.MAX_TICK;
            uint160 nextPrice = TickMath.getSqrtPriceAtTick(next);
            uint160 oldPrice = q.price;
            uint256 input;
            uint256 output;
            uint256 feeAmount;
            (q.price, input, output, feeAmount) = SwapMath.computeSwapStep(
                q.price, SwapMath.getSqrtPriceTarget(direction, nextPrice, limit), q.liquidity, q.remaining, fee
            );
            q.remaining += (input + feeAmount).toInt256();
            q.output += output;
            if (q.price == nextPrice) {
                if (initialized) {
                    (, int128 net) = manager.getTickLiquidity(pool, next);
                    q.liquidity = LiquidityMath.addDelta(q.liquidity, direction ? -net : net);
                }
                q.tick = direction ? next - 1 : next;
            } else if (q.price != oldPrice) {
                q.tick = TickMath.getTickAtSqrtPrice(q.price);
            }
        }
        int128 spent = (snapshot.amountSpecified - q.remaining).toInt128();
        int128 received = q.output.toInt256().toInt128();
        return direction ? (q.price, spent, received) : (q.price, received, spent);
    }

    function _nextTick(IPoolManager manager, PoolId pool, int24 tick, int24 spacing, bool left)
        private
        view
        returns (int24 next, bool initialized)
    {
        int24 compressed = TickBitmap.compress(tick, spacing);
        if (!left) ++compressed;
        (int16 word, uint8 bit) = TickBitmap.position(compressed);
        uint256 bitmap = manager.getTickBitmap(pool, word);
        uint256 masked = left ? bitmap & (type(uint256).max >> (255 - bit)) : bitmap & ~((uint256(1) << bit) - 1);
        initialized = masked != 0;
        if (left) {
            next = (compressed - int24(uint24(initialized ? bit - BitMath.mostSignificantBit(masked) : bit))) * spacing;
        } else {
            next = (compressed + int24(uint24(initialized ? BitMath.leastSignificantBit(masked) - bit : 255 - bit))) * spacing;
        }
    }
}
