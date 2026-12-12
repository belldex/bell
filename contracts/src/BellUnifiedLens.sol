// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IBellSwapLens} from "./interfaces/IBellSwapLens.sol";
import {IBellErrors} from "./interfaces/ProtocolEvents.sol";
import {ICalendarRegistry, IAssetRegistry} from "./interfaces/IBellProtocol.sol";
import {BellHook} from "./BellHook.sol";
import {BellHookV2} from "./BellHookV2.sol";
import {BellPolicyOracle} from "./BellPolicyOracle.sol";
import {BellModeEvaluator} from "./BellModeEvaluator.sol";
import {BellAuctionRegistry} from "./auction/BellAuctionRegistry.sol";
import {BellOpeningAuction} from "./auction/BellOpeningAuction.sol";
import {IBellSwapEvaluator} from "./types/SwapEvaluation.sol";
import {PoolConfig, PoolState, PolicyView, Buckets, CalendarLeaf, AssetDescriptor} from "./types/ProtocolTypes.sol";
import {FlowBudget} from "./libraries/FlowBudget.sol";
import {FeePolicy} from "./libraries/FeePolicy.sol";
import {WidePriceMath} from "./libraries/WidePriceMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {IBellHookDeployer} from "./interfaces/IBellHookDeployer.sol";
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

interface IBellFactoryDirectory {
    function hookDeployer() external view returns (address);
}

/// @notice One ownerless, non-proxy reader for every BELL pool: what an aggregator needs before it routes.
/// @dev The quote path is BellSwapLens with the hook passed in instead of fixed at construction. A hook is listed by
/// anyone through register(), which accepts it only if it is the CREATE2 address one of the constructor factories'
/// hook deployers would produce for the config the hook itself reports, so a lookalike contract cannot be listed.
contract BellUnifiedLens {
    using StateLibrary for IPoolManager;
    using SafeCast for uint256;
    using SafeCast for int256;

    error InvalidFactory();
    error NotBellHook();
    error QuoteStepLimit();

    event PoolListed(bytes32 indexed poolId, address indexed hook, address indexed factory);

    // BellHook pins spacing 60. The entire tick domain contains fewer than 30,000 usable ticks
    // plus bitmap word boundaries, so this finite bound permits every canonical traversal.
    uint256 private constant MAX_QUOTE_STEPS = 32768;
    uint256 private constant MAX_SEARCH_STEPS = 40;
    bytes32 private constant QUOTE_HASH = keccak256("BELL_SWAP_LENS");

    mapping(address factory => bool) public isBellFactory;
    mapping(bytes32 poolId => address hook) public hookForPool;
    bytes32[] private _pools;

    constructor(address[] memory factories) {
        if (factories.length == 0) revert InvalidFactory();
        for (uint256 i; i < factories.length; ++i) {
            if (factories[i].code.length == 0) revert InvalidFactory();
            isBellFactory[factories[i]] = true;
        }
    }

    /// @param salt The CREATE2 salt the factory used, recoverable from the pool's createAndSeed transaction.
    function register(address hook, bytes32 salt) external returns (bytes32 poolId) {
        if (hook.code.length == 0) revert NotBellHook();
        PoolConfig memory c = BellHook(hook).config();
        if (!isBellFactory[c.factory]) revert NotBellHook();
        PoolKey memory key = PoolKey(
            Currency.wrap(c.token0), Currency.wrap(c.token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, c.tickSpacing, IHooks(address(0))
        );
        address deployer = IBellFactoryDirectory(c.factory).hookDeployer();
        if (IBellHookDeployer(deployer).predict(c, key, salt) != hook) revert NotBellHook();
        poolId = BellHook(hook).poolId();
        if (poolId == bytes32(0)) revert NotBellHook();
        if (hookForPool[poolId] == address(0)) {
            hookForPool[poolId] = hook;
            _pools.push(poolId);
            emit PoolListed(poolId, hook, c.factory);
        }
    }

    function listPools() external view returns (bytes32[] memory) {
        return _pools;
    }

    /// @notice Exact-input quote with empty hookData and the full-range price limit.
    /// @dev ok is false whenever the swap would revert; reason is then the hook or core error selector.
    /// amountOut is the output in raw units when ok, otherwise zero.
    /// maxIn is the largest input that passes right now, found by the same checks; zero when the pool is shut.
    function quoteExactIn(bytes32 poolId, bool zeroForOne, uint256 amountIn)
        external
        view
        returns (bool ok, bytes4 reason, uint256 amountOut, uint24 feePips, uint256 maxIn)
    {
        IBellSwapLens.SwapStatus memory status = getSwapStatus(poolId, zeroForOne, amountIn);
        ok = status.allowed;
        reason = status.reason;
        feePips = status.currentFeePips;
        address hook = hookForPool[poolId];
        if (hook == address(0)) return (ok, reason, 0, feePips, 0);
        if (ok) (, amountOut,) = _try(hook, zeroForOne, amountIn);
        maxIn = _maxIn(hook, zeroForOne, zeroForOne ? status.maxIn0 : status.maxIn1);
    }

    function _maxIn(address hook, bool zeroForOne, uint256 cap) private view returns (uint256 low) {
        if (cap == 0) return 0;
        (bool fits,, bytes4 why) = _try(hook, zeroForOne, cap);
        if (fits) return cap;
        // No output even at the cap means no smaller input can get any either: the pool has nothing to sell that way.
        if (why == BellModeEvaluator.InvalidActualDelta.selector) return 0;
        uint256 high = cap;
        for (uint256 i; i < MAX_SEARCH_STEPS && high - low > low / 10_000 + 1; ++i) {
            uint256 mid = low + (high - low) / 2;
            (fits,,) = _try(hook, zeroForOne, mid);
            if (fits) low = mid;
            else high = mid;
        }
    }

    /// @dev Same admission path as getSwapStatus, for one amount; also blocked while the auction holds the pool.
    function _try(address hook, bool zeroForOne, uint256 amountIn) private view returns (bool, uint256, bytes4) {
        if (amountIn == 0 || amountIn > uint256(type(int256).max)) return (false, 0, 0);
        address registry = _auctionRegistry(hook);
        if (registry != address(0) && BellAuctionRegistry(registry).blocksSwaps(BellHook(hook).poolId())) return (false, 0, 0);
        try this.prepareQuote(hook, zeroForOne, amountIn) returns (IBellSwapEvaluator.Snapshot memory snapshot) {
            try this.checkQuote(hook, snapshot) returns (uint256 out) {
                return (true, out, 0);
            } catch (bytes memory reason) {
                return (false, 0, bytes4(reason));
            }
        } catch (bytes memory reason) {
            return (false, 0, bytes4(reason));
        }
    }

    function getPoolInfo(bytes32 poolId)
        public
        view
        returns (address hook, uint16 hookFlags, bool hasAuction, address auction)
    {
        hook = hookForPool[poolId];
        if (hook == address(0)) return (address(0), 0, false, address(0));
        hookFlags = uint16(uint160(hook) & 0x3fff);
        address registry = _auctionRegistry(hook);
        if (registry != address(0)) auction = BellAuctionRegistry(registry).auctionFor(poolId);
        hasAuction = auction != address(0);
    }

    function getSwapStatus(bytes32 poolId, bool zeroForOne, uint256 amountIn)
        public
        view
        returns (IBellSwapLens.SwapStatus memory status)
    {
        address hook = hookForPool[poolId];
        if (hook == address(0)) {
            status.reason = IBellSwapLens.PoolNotBound.selector;
            return status;
        }
        PoolConfig memory config = BellHook(hook).config();
        PolicyView memory policy = BellHook(hook).getPolicy();
        status.session = policy.phase;
        status.nextTransition = _nextTransition(config);
        (,,, address auction) = getPoolInfo(poolId);
        bool auctionBlocks;
        if (auction != address(0)) {
            status.auctionWindow = BellOpeningAuction(auction).currentStage() == uint8(BellOpeningAuction.Stage.OPEN);
            auctionBlocks = BellAuctionRegistry(_auctionRegistry(hook)).blocksSwaps(poolId);
        }

        // Prepare through the same immutable oracle/evaluator as beforeSwap. A positive probe also
        // supplies fee and budgets for zero/oversized amount requests without changing policy precedence.
        uint256 probe = amountIn == 0 || amountIn > uint256(type(int256).max) ? 1 : amountIn;
        try this.prepareQuote(hook, zeroForOne, probe) returns (IBellSwapEvaluator.Snapshot memory snapshot) {
            status.currentFeePips = snapshot.lpFeeUnits;
            (status.maxIn0, status.maxIn1) = _remaining(hook, snapshot);
            if (auctionBlocks) {
                status.reason = BellHookV2.AuctionActive.selector;
            } else if (amountIn == 0 || amountIn > uint256(type(int256).max)) {
                status.reason = BellModeEvaluator.InvalidSwapContext.selector;
            } else {
                try this.checkQuote(hook, snapshot) returns (uint256) {
                    status.allowed = true;
                } catch (bytes memory reason) {
                    status.reason = bytes4(reason);
                }
            }
        } catch (bytes memory reason) {
            status.reason = auctionBlocks ? BellHookV2.AuctionActive.selector : bytes4(reason);
            // Fee metadata is auxiliary: a failed token read must not replace the canonical
            // swap rejection (or escape the status query). Zero explicitly means unavailable.
            try this.readFee(hook, policy, BellHook(hook).state(), config) returns (uint24 fee) {
                status.currentFeePips = fee;
            } catch {}
        }
        // Core rejects zero before initialization or any hook callback, including the auction guard.
        if (amountIn == 0) {
            status.allowed = false;
            status.reason = IPoolManager.SwapAmountCannotBeZero.selector;
        }
    }

    /// @dev External view helpers permit catching canonical evaluator errors without any state writes.
    function prepareQuote(address hook, bool direction, uint256 amount)
        external
        view
        returns (IBellSwapEvaluator.Snapshot memory)
    {
        BellHook boundHook = BellHook(hook);
        bytes32 boundPoolId = boundHook.poolId();
        PoolConfig memory c = boundHook.config();
        PoolState memory state = boundHook.state();
        BellPolicyOracle.Input memory input;
        input.configHash = boundHook.configHash();
        input.poolId = boundPoolId;
        input.hook = address(boundHook);
        input.token0 = c.token0;
        input.token1 = c.token1;
        input.asset0 = c.asset0;
        input.asset1 = c.asset1;
        input.assetRegistry = c.assetRegistry;
        input.calendarRegistry = c.calendarRegistry;
        input.safetyController = c.safetyController;
        input.sessionRegistry = boundHook.sessionRegistry();
        input.referenceAdapter0 = c.referenceAdapter0;
        input.referenceAdapter1 = c.referenceAdapter1;
        input.poolClass = c.poolClass;
        input.referenceMode = c.referenceMode;
        input.executionReady = true;
        input.nowTime = block.timestamp > type(uint64).max ? type(uint64).max : uint64(block.timestamp);
        input.bellStart = state.bellStart;
        input.corporateUntil = state.corporateUntil;
        input.tradeCap = c.tradeCap;
        input.windowCap = c.windowCap;
        input.closureCap = c.closureCap;
        input.state = state;
        (uint160 price,,,) = IPoolManager(c.poolManager).getSlot0(PoolId.wrap(boundPoolId));
        return boundHook.policyOracle()
            .prepareSwap(
                input,
                price,
                [_decimals(c.token0), _decimals(c.token1)],
                QUOTE_HASH,
                direction,
                -amount.toInt256(),
                address(boundHook.modeEvaluator())
            );
    }

    function checkQuote(address hook, IBellSwapEvaluator.Snapshot calldata snapshot)
        external
        view
        returns (uint256 amountOut)
    {
        BellHook boundHook = BellHook(hook);
        (uint160 price, int128 delta0, int128 delta1) = _quote(hook, snapshot);
        amountOut = uint256(uint128(snapshot.zeroForOne ? delta1 : delta0));
        boundHook.modeEvaluator()
            .settle(
                snapshot,
                QUOTE_HASH,
                uint64(block.timestamp),
                price,
                delta0,
                delta1,
                boundHook.buckets(),
                boundHook.episodeGross(snapshot.context.closureNonce)
            );
    }

    function _remaining(address hook, IBellSwapEvaluator.Snapshot memory snapshot)
        private
        view
        returns (uint256 a, uint256 b)
    {
        BellHook boundHook = BellHook(hook);
        Buckets memory buckets = FlowBudget.rollBuckets(boundHook.buckets(), snapshot.context.timestamp);
        uint128[2] memory episode = boundHook.episodeGross(snapshot.context.closureNonce);
        uint256[2] memory caps;
        for (uint256 i; i < 2; ++i) {
            uint256 used = uint256(buckets.currentGross[i]) + buckets.previousGross[i];
            uint256 window = snapshot.effectiveWindowCap[i];
            caps[i] = window > used ? window - used : 0;
            if (caps[i] > snapshot.effectiveTradeCap[i]) caps[i] = snapshot.effectiveTradeCap[i];
            if (snapshot.context.closedLatched) {
                uint256 closure =
                    snapshot.context.closureCap[i] > episode[i] ? snapshot.context.closureCap[i] - episode[i] : 0;
                if (caps[i] > closure) caps[i] = closure;
            }
        }
        return (caps[0], caps[1]);
    }

    function _auctionRegistry(address hook) private view returns (address registry) {
        // BellHook v1 has no auctionRegistry getter; v2 binds it immutably (including zero).
        (bool ok, bytes memory data) = hook.staticcall(abi.encodeWithSignature("auctionRegistry()"));
        if (ok && data.length == 32) registry = abi.decode(data, (address));
    }

    function _nextTransition(PoolConfig memory c) private view returns (uint64 next) {
        bytes32[2] memory assets = [c.asset0, c.asset1];
        for (uint256 i; i < 2; ++i) {
            // Non-stock legs have no exchange calendar and must not suppress the stock transition.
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

    /// @dev External only to isolate failures in blocked-policy fee metadata from swap admission.
    function readFee(address hook, PolicyView memory p, PoolState memory state, PoolConfig memory c)
        external
        view
        returns (uint24)
    {
        bytes32 boundPoolId = BellHook(hook).poolId();
        if (p.phase == 0 || state.bellStart == 0 || state.bellStart > block.timestamp) return 0;
        uint24 base = p.phase == 2 ? 500 : p.phase == 1 || p.phase == 3 ? 3000 : p.phase == 4 ? 5000 : 10000;
        bool fallbackMode = (p.flags & 2) != 0;
        bool repricing;
        if (c.poolClass == 0 && !fallbackMode && p.referencePrice18[0] != 0 && p.referencePrice18[1] != 0) {
            (uint160 price,,,) = IPoolManager(c.poolManager).getSlot0(PoolId.wrap(boundPoolId));
            repricing = !WidePriceMath.isWithinPriceBand(
                price,
                p.referencePrice18[0],
                p.referencePrice18[1],
                _decimals(c.token0),
                _decimals(c.token1),
                p.mode == 2 ? 500 : 200
            );
        }
        return FeePolicy.effectiveLpFee(
            fallbackMode ? 10000 : base,
            uint64(block.timestamp - state.bellStart),
            state.corporateUntil > block.timestamp,
            repricing
        );
    }

    function _decimals(address token) private view returns (uint8) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSignature("decimals()"));
        if (!ok || data.length != 32) revert IBellErrors.BadConfig(keccak256("TOKENS"));
        uint256 value = abi.decode(data, (uint256));
        if (value > 18) revert IBellErrors.BadConfig(keccak256("TOKENS"));
        return uint8(value);
    }

    struct QuoteState {
        uint160 price;
        int24 tick;
        uint128 liquidity;
        int256 remaining;
        uint256 output;
    }

    /// @dev Read-only projection of pinned v4 Pool.swap, omitting fee-growth/storage writes.
    /// Uses core's exact rounding, bitmap traversal, tick liquidity and protocol-fee composition.
    function _quote(address hook, IBellSwapEvaluator.Snapshot calldata snapshot)
        private
        view
        returns (uint160 price, int128 delta0, int128 delta1)
    {
        BellHook boundHook = BellHook(hook);
        bytes32 boundPoolId = boundHook.poolId();
        PoolConfig memory c = boundHook.config();
        IPoolManager manager = IPoolManager(c.poolManager);
        PoolId pool = PoolId.wrap(boundPoolId);
        QuoteState memory q;
        uint24 protocol;
        (q.price, q.tick, protocol,) = manager.getSlot0(pool);
        q.liquidity = manager.getLiquidity(pool);
        q.remaining = snapshot.amountSpecified;
        bool direction = snapshot.zeroForOne;
        uint16 protocolFee =
            direction ? ProtocolFeeLibrary.getZeroForOneFee(protocol) : ProtocolFeeLibrary.getOneForZeroFee(protocol);
        uint24 fee = protocolFee == 0
            ? snapshot.lpFeeUnits
            : ProtocolFeeLibrary.calculateSwapFee(protocolFee, snapshot.lpFeeUnits);
        uint160 limit = direction ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        if (direction ? limit >= q.price : limit <= q.price) {
            revert Pool.PriceLimitAlreadyExceeded(q.price, limit);
        }
        uint256 steps;
        while (q.remaining != 0 && q.price != limit) {
            if (++steps > MAX_QUOTE_STEPS) revert QuoteStepLimit();
            (int24 next, bool initialized) = _nextTick(manager, pool, q.tick, c.tickSpacing, direction);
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
            next = (compressed + int24(uint24(initialized ? BitMath.leastSignificantBit(masked) - bit : 255 - bit)))
                * spacing;
        }
    }
}
