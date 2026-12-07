// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {ICalendarRegistry} from "../interfaces/IBellProtocol.sol";
import {AggregatorV3Interface} from "../interfaces/AggregatorV3Interface.sol";
import {CalendarLeaf} from "../types/ProtocolTypes.sol";
import {CloseRegistry} from "./CloseRegistry.sol";

/// @dev Same shape as HaltRegistry.current.
interface IClosingHalt {
    struct Halt {
        uint64 haltId;
        uint64 startTs;
        uint64 recordedAt;
        uint64 expiresAt;
        uint64 resumedAt;
        uint64 resumeTs;
        bytes32 reason;
        bool active;
    }

    function current(bytes32 assetId) external view returns (Halt memory);
}

/// @dev The delegated price adapter of an asset with no Chainlink feed (ANT): the last attested price and when it was published.
interface IAttestedReference {
    function referencePrice18() external view returns (uint128);
    function referenceAt() external view returns (uint64);
}

/// @title BellClosingAuction
/// @notice The closing auction of one stock: escrowed limit orders in the last minutes of the REGULAR session, one uniform maximum-volume price at the
///         close, no solver, no oracle in the clearing and no fee. The result is written to the CloseRegistry as the stock's onchain close.
/// @dev Built from the Opening Bell engine (BellOpeningAuction) with four differences, each forced by what that engine hardwires:
///      1. It arms on a REGULAR interval that ends, not on CLOSED to PRE/OVERNIGHT. The window is the `AUCTION_LEAD` seconds before that end.
///      2. It is not bound to a pool and never blocks swaps. The floor stays open, as on a Nasdaq closing cross.
///      3. Every limit must sit within `BAND_BPS` of the reference read when the first order of the cycle arrives, not at the close.
///      4. It records the close, and it records a flagged non-close when nothing clears. An empty book never passes for a close.
///      One immutable contract per stock. No owner, no setter, no proxy. Tokens move only into escrow and back out to order owners.
contract BellClosingAuction {
    using SafeERC20 for IERC20;

    enum Stage { IDLE, ARMED, OPEN, LOCKED, SETTLED, REFUNDED }

    struct Order {
        address owner;
        uint128 amountIn;
        uint160 limitPriceX96; // quote raw units per base raw unit, scaled by 2^96
        uint64 cycleId;
        bool isBuyer;
        bool cancelled;
        bool claimed;
    }

    struct Allocation {
        uint128 baseFill;
        uint128 quotePayout;
    }

    struct Sample {
        uint64 at;
        uint160 priceQ96;
    }

    error BadConfig();
    error AuctionNotOpen();
    error OrderTooSmall();
    error BookFull();
    error NotOrderOwner();
    error AlreadyCancelled();
    error AlreadyClaimed();
    error NotFinalized();
    error AlreadyFinalized();
    error InvalidLimit();
    error OutOfBand();
    error NoReference();
    error EscrowInvariant();
    error RefundNotOpen();
    error SamplesFull();
    error SampleTooSoon();
    error NoPool();
    error ReentrantCall();

    uint256 private constant Q96 = 1 << 96;
    uint8 private constant PHASE_REGULAR = 2;
    uint8 public constant REFERENCE_CHAINLINK = 1;
    uint8 public constant REFERENCE_ATTESTED = 2;
    uint16 public constant BAND_BPS = 150;
    uint8 public constant MIN_SAMPLES = 3;
    uint8 public constant MAX_SAMPLES = 16;
    uint32 public constant MIN_SAMPLE_GAP = 60;

    ICalendarRegistry public immutable CALENDAR_REGISTRY;
    IClosingHalt public immutable HALT_REGISTRY;
    CloseRegistry public immutable CLOSE_REGISTRY;
    bytes32 public immutable ASSET_ID;
    address public immutable QUOTE_TOKEN;
    address public immutable BASE_TOKEN;
    uint8 public immutable QUOTE_DECIMALS;
    uint8 public immutable BASE_DECIMALS;
    address public immutable POOL_MANAGER;
    bytes32 public immutable POOL_ID;
    bool public immutable QUOTE_IS_CURRENCY0;
    uint8 public immutable REFERENCE_KIND;
    address public immutable REFERENCE_SOURCE;
    uint8 public immutable REFERENCE_FEED_DECIMALS;
    uint32 public immutable MAX_REFERENCE_AGE;
    uint32 public immutable AUCTION_LEAD;
    uint32 public immutable SETTLE_TIMEOUT;
    uint8 public immutable MAX_ORDERS;
    uint128 public immutable MIN_ORDER_SIZE_QUOTE;
    uint128 public immutable MIN_ORDER_SIZE_BASE;

    uint64 public cycleId;
    uint64 public closeTime;
    uint8 public stage;
    bytes32 public lastArmedTransitionHash;
    uint160 public clearingPriceX96;
    bool private _entered;

    Order[] private _orders;
    mapping(uint64 cycle => uint32[] orderIds) private _cycleOrders;
    mapping(uint64 cycle => uint64) public cycleCloseTimeById;
    mapping(uint64 cycle => uint64) public cycleDeadlineById;
    mapping(uint64 cycle => uint32) public cycleTradingDay;
    mapping(uint64 cycle => uint160) public cycleReferenceQ96;
    mapping(uint64 cycle => uint256) public cycleReference18;
    mapping(uint64 cycle => uint160) public cycleClearingPriceById;
    mapping(uint64 cycle => uint128) public cycleMatchedBaseById;
    mapping(uint64 cycle => Sample[]) private _samples;
    mapping(uint64 cycle => mapping(uint32 orderId => Allocation)) private _allocations;
    mapping(uint64 cycle => mapping(uint32 orderId => uint128)) private _quoteRefunds;
    mapping(uint64 cycle => uint128) public quoteEscrowByCycle;
    mapping(uint64 cycle => uint128) public baseEscrowByCycle;
    mapping(uint64 cycle => bool) private _finalized;
    mapping(uint64 cycle => bool) private _refunded;

    modifier nonReentrant() {
        if (_entered) revert ReentrantCall();
        _entered = true;
        _;
        _entered = false;
    }

    event CycleArmed(uint64 indexed cycleId, uint32 indexed tradingDay, uint64 closeTime);
    event ReferenceRead(uint64 indexed cycleId, uint256 price18, uint160 priceQ96);
    event Sampled(uint64 indexed cycleId, uint64 at, uint160 priceQ96);
    event OrderSubmitted(uint64 indexed cycleId, uint32 indexed orderId, address indexed owner, bool isBuyer, uint128 amountIn, uint160 limitPriceX96);
    event OrderCancelled(uint64 indexed cycleId, uint32 indexed orderId, address indexed owner);
    event CycleSettled(uint64 indexed cycleId, uint160 clearingPriceX96, uint128 matchedBase, uint32 filledOrders);
    event CycleRefunded(uint64 indexed cycleId);
    event UnfilledClaimed(uint64 indexed cycleId, uint32 indexed orderId, address indexed owner, uint128 quoteRefund, uint128 baseRefund);

    struct Config {
        address calendarRegistry;
        address haltRegistry;
        address closeRegistry;
        bytes32 assetId;
        address quoteToken;
        address baseToken;
        address poolManager;
        bytes32 poolId;
        bool quoteIsCurrency0;
        uint8 referenceKind;
        address referenceSource;
        uint8 referenceFeedDecimals;
        uint32 maxReferenceAge;
        uint32 auctionLead;
        uint32 settleTimeout;
        uint8 maxOrders;
        uint128 minOrderSizeQuote;
        uint128 minOrderSizeBase;
    }

    constructor(Config memory c) {
        if (
            c.calendarRegistry.code.length == 0 || c.haltRegistry.code.length == 0 || c.closeRegistry.code.length == 0 || c.assetId == bytes32(0)
                || c.quoteToken == c.baseToken || c.quoteToken.code.length == 0 || c.baseToken.code.length == 0 || c.poolManager.code.length == 0
                || c.poolId == bytes32(0) || c.referenceSource.code.length == 0
                || (c.referenceKind != REFERENCE_CHAINLINK && c.referenceKind != REFERENCE_ATTESTED)
                || (c.referenceKind == REFERENCE_CHAINLINK && c.referenceFeedDecimals > 18) || c.maxReferenceAge == 0 || c.auctionLead == 0
                || c.settleTimeout == 0 || c.maxOrders == 0 || c.minOrderSizeQuote == 0 || c.minOrderSizeBase == 0
        ) revert BadConfig();
        CALENDAR_REGISTRY = ICalendarRegistry(c.calendarRegistry);
        HALT_REGISTRY = IClosingHalt(c.haltRegistry);
        CLOSE_REGISTRY = CloseRegistry(c.closeRegistry);
        ASSET_ID = c.assetId;
        QUOTE_TOKEN = c.quoteToken;
        BASE_TOKEN = c.baseToken;
        QUOTE_DECIMALS = IERC20Metadata(c.quoteToken).decimals();
        BASE_DECIMALS = IERC20Metadata(c.baseToken).decimals();
        POOL_MANAGER = c.poolManager;
        POOL_ID = c.poolId;
        QUOTE_IS_CURRENCY0 = c.quoteIsCurrency0;
        REFERENCE_KIND = c.referenceKind;
        REFERENCE_SOURCE = c.referenceSource;
        REFERENCE_FEED_DECIMALS = c.referenceFeedDecimals;
        MAX_REFERENCE_AGE = c.maxReferenceAge;
        AUCTION_LEAD = c.auctionLead;
        SETTLE_TIMEOUT = c.settleTimeout;
        MAX_ORDERS = c.maxOrders;
        MIN_ORDER_SIZE_QUOTE = c.minOrderSizeQuote;
        MIN_ORDER_SIZE_BASE = c.minOrderSizeBase;
    }

    // ------------------------------------------------------------------ arming

    /// @notice Arm the cycle that closes the REGULAR interval now running, after checking it against the calendar. Permissionless.
    /// @return armed False when there is nothing to arm: not in REGULAR, no adjacent interval, or this close is already armed.
    function armNext() external nonReentrant returns (bool armed) {
        CalendarLeaf memory current = CALENDAR_REGISTRY.currentInterval(ASSET_ID);
        CalendarLeaf memory next = CALENDAR_REGISTRY.nextInterval(ASSET_ID);
        if (
            current.phase != PHASE_REGULAR || current.end != next.start || block.timestamp < current.start || block.timestamp >= current.end
        ) return false;
        bytes32 transition = keccak256(abi.encode(_hashLeaf(current), _hashLeaf(next)));
        if (transition == lastArmedTransitionHash) return false;
        if (cycleId != 0 && !_finalized[cycleId]) {
            if (block.timestamp < cycleDeadlineById[cycleId]) return false;
            _refunded[cycleId] = true;
            _finalized[cycleId] = true;
            emit CycleRefunded(cycleId);
        }
        cycleId += 1;
        closeTime = current.end;
        cycleCloseTimeById[cycleId] = current.end;
        cycleDeadlineById[cycleId] = current.end + SETTLE_TIMEOUT;
        // The session lies inside one UTC day (13:30 to 21:00 UTC), so the UTC date of its last second is the ET trading day.
        uint32 day = _yyyymmdd(current.end - 1);
        cycleTradingDay[cycleId] = day;
        lastArmedTransitionHash = transition;
        clearingPriceX96 = 0;
        stage = uint8(Stage.ARMED);
        emit CycleArmed(cycleId, day, current.end);
        return true;
    }

    function currentStage() public view returns (uint8) {
        if (cycleId == 0 || stage == uint8(Stage.IDLE)) return uint8(Stage.IDLE);
        if (_finalized[cycleId]) return _refunded[cycleId] ? uint8(Stage.REFUNDED) : uint8(Stage.SETTLED);
        if (block.timestamp < closeTime - AUCTION_LEAD) return uint8(Stage.ARMED);
        if (block.timestamp < closeTime) return uint8(Stage.OPEN);
        if (block.timestamp < cycleDeadlineById[cycleId]) return uint8(Stage.LOCKED);
        return uint8(Stage.REFUNDED);
    }

    function cycleSummary(uint64 cycle)
        external
        view
        returns (uint64 cycleCloseTime, uint64 deadline, uint8 cycleStage, uint160 priceX96, uint128 matchedBase, bool finalized)
    {
        cycleCloseTime = cycleCloseTimeById[cycle];
        deadline = cycleDeadlineById[cycle];
        finalized = _finalized[cycle];
        if (_refunded[cycle] || (!finalized && cycle != 0 && block.timestamp >= deadline)) cycleStage = uint8(Stage.REFUNDED);
        else if (finalized) cycleStage = uint8(Stage.SETTLED);
        else if (cycle == cycleId) cycleStage = currentStage();
        else cycleStage = uint8(Stage.IDLE);
        priceX96 = cycle == cycleId ? clearingPriceX96 : cycleClearingPriceById[cycle];
        matchedBase = cycleMatchedBaseById[cycle];
    }

    // ------------------------------------------------------------------ the window

    /// @notice Record the pool's price now. Anyone, once a minute at most, only inside the window. The samples feed the fallback price.
    function sample() external nonReentrant {
        if (currentStage() != uint8(Stage.OPEN)) revert AuctionNotOpen();
        Sample[] storage s = _samples[cycleId];
        if (s.length >= MAX_SAMPLES) revert SamplesFull();
        if (s.length != 0 && block.timestamp < uint256(s[s.length - 1].at) + MIN_SAMPLE_GAP) revert SampleTooSoon();
        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(IPoolManager(POOL_MANAGER), PoolId.wrap(POOL_ID));
        if (sqrtPriceX96 == 0) revert NoPool();
        uint160 price = _priceFromSqrt(sqrtPriceX96);
        s.push(Sample(uint64(block.timestamp), price));
        emit Sampled(cycleId, uint64(block.timestamp), price);
    }

    function sampleCount(uint64 cycle) external view returns (uint256) {
        return _samples[cycle].length;
    }

    function sampleAt(uint64 cycle, uint256 index) external view returns (uint64 at, uint160 priceQ96) {
        Sample memory s = _samples[cycle][index];
        return (s.at, s.priceQ96);
    }

    /// @notice Submit a quote-funded buy order, or a base-funded sell order. The limit must sit within the band around the reference read at window open.
    function submitOrder(bool isBuyer, uint128 amountIn, uint160 limitPriceX96) external nonReentrant returns (uint32 id) {
        if (currentStage() != uint8(Stage.OPEN)) revert AuctionNotOpen();
        if (limitPriceX96 == 0) revert InvalidLimit();
        uint64 cycle = cycleId;
        if (cycleReferenceQ96[cycle] == 0) _readReference(cycle);
        if (!_inBand(limitPriceX96, cycleReferenceQ96[cycle])) revert OutOfBand();
        uint128 minimum = isBuyer ? MIN_ORDER_SIZE_QUOTE : MIN_ORDER_SIZE_BASE;
        if (amountIn < minimum) revert OrderTooSmall();
        if (_cycleOrders[cycle].length >= MAX_ORDERS) revert BookFull();
        uint128 alreadyEscrowed = isBuyer ? quoteEscrowByCycle[cycle] : baseEscrowByCycle[cycle];
        if (amountIn > type(uint128).max - alreadyEscrowed) revert BookFull();
        IERC20(isBuyer ? QUOTE_TOKEN : BASE_TOKEN).safeTransferFrom(msg.sender, address(this), amountIn);
        if (isBuyer) quoteEscrowByCycle[cycle] = alreadyEscrowed + amountIn;
        else baseEscrowByCycle[cycle] = alreadyEscrowed + amountIn;
        id = uint32(_orders.length);
        _orders.push(Order(msg.sender, amountIn, limitPriceX96, cycle, isBuyer, false, false));
        _cycleOrders[cycle].push(id);
        emit OrderSubmitted(cycle, id, msg.sender, isBuyer, amountIn, limitPriceX96);
    }

    /// @notice Cancel an owned order while the window is open.
    function cancelOrder(uint32 id) external nonReentrant {
        Order storage o = _orders[id];
        if (o.owner != msg.sender) revert NotOrderOwner();
        if (o.cancelled || o.claimed) revert AlreadyCancelled();
        if (o.cycleId != cycleId || currentStage() != uint8(Stage.OPEN)) revert AuctionNotOpen();
        o.cancelled = true;
        if (o.isBuyer) quoteEscrowByCycle[cycleId] -= o.amountIn;
        else baseEscrowByCycle[cycleId] -= o.amountIn;
        IERC20(o.isBuyer ? QUOTE_TOKEN : BASE_TOKEN).safeTransfer(o.owner, o.amountIn);
        emit OrderCancelled(cycleId, id, o.owner);
    }

    // ------------------------------------------------------------------ the close

    /// @notice Clear the cycle at the deterministic maximum-volume uniform price and write the close. Permissionless, from the close until the settle timeout.
    function settle() external nonReentrant {
        uint64 cycle = cycleId;
        if (currentStage() != uint8(Stage.LOCKED)) revert AuctionNotOpen();
        if (_finalized[cycle]) revert AlreadyFinalized();
        uint32[] storage ids = _cycleOrders[cycle];

        if (_haltedAt(closeTime)) {
            _refundAll(cycle);
            _write(cycle, CloseRegistry(CLOSE_REGISTRY).SOURCE_HALTED(), cycleReference18[cycle], 0, ids);
            return;
        }

        uint160 price;
        uint128 matchedBase;
        if (ids.length != 0) {
            price = _maximumVolumePrice(ids);
            if (price != 0) matchedBase = _matchedBase(ids, price);
        }
        if (matchedBase == 0) {
            _setFullQuoteRefunds(cycle, ids);
            _finalize(cycle, 0, 0);
            (uint8 source, uint256 price18) = _fallback(cycle);
            _write(cycle, source, price18, 0, ids);
            return;
        }
        _allocate(ids, price, matchedBase);
        clearingPriceX96 = price;
        _finalize(cycle, price, matchedBase);
        _write(cycle, CloseRegistry(CLOSE_REGISTRY).SOURCE_AUCTION(), _price18(price), matchedBase, ids);
    }

    /// @notice Permissionlessly claim an order's fill and unfilled input after settlement or refund.
    function claimUnfilled(uint64 cycle, uint32 id) external nonReentrant {
        Order storage o = _orders[id];
        if (o.owner == address(0) || o.cycleId != cycle || o.cancelled || o.claimed) revert AlreadyClaimed();
        if (!_finalized[cycle] && block.timestamp < cycleDeadlineById[cycle]) revert NotFinalized();
        if (!_finalized[cycle] && block.timestamp >= cycleDeadlineById[cycle]) {
            _refunded[cycle] = true;
            _finalized[cycle] = true;
            if (cycle == cycleId) stage = uint8(Stage.REFUNDED);
            emit CycleRefunded(cycle);
        }
        o.claimed = true;

        uint128 baseRefund;
        uint128 quoteRefund = _quoteRefunds[cycle][id];
        Allocation memory a = _allocations[cycle][id];
        if (_refunded[cycle]) {
            if (o.isBuyer) quoteRefund = o.amountIn;
            else baseRefund = o.amountIn;
        } else if (o.isBuyer) {
            quoteRefund = _quoteRefunds[cycle][id];
            if (a.baseFill != 0) IERC20(BASE_TOKEN).safeTransfer(o.owner, a.baseFill);
        } else {
            baseRefund = o.amountIn - a.baseFill;
            if (a.quotePayout != 0) IERC20(QUOTE_TOKEN).safeTransfer(o.owner, a.quotePayout);
        }
        if (quoteRefund != 0) {
            quoteEscrowByCycle[cycle] -= quoteRefund;
            IERC20(QUOTE_TOKEN).safeTransfer(o.owner, quoteRefund);
        }
        if (baseRefund != 0) {
            baseEscrowByCycle[cycle] -= baseRefund;
            IERC20(BASE_TOKEN).safeTransfer(o.owner, baseRefund);
        }
        emit UnfilledClaimed(cycle, id, o.owner, quoteRefund, baseRefund);
    }

    /// @notice After the settle timeout, open full refunds and write a NO_CLOSE for the day, so a missed settle leaves a trace instead of nothing.
    function refund() external nonReentrant {
        uint64 cycle = cycleId;
        if (cycle == 0 || _finalized[cycle]) revert AlreadyFinalized();
        if (block.timestamp < cycleDeadlineById[cycle]) revert RefundNotOpen();
        _refundAll(cycle);
        _write(cycle, CloseRegistry(CLOSE_REGISTRY).SOURCE_NO_CLOSE(), cycleReference18[cycle], 0, _cycleOrders[cycle]);
    }

    // ------------------------------------------------------------------ views

    function orderCount() external view returns (uint32) {
        return uint32(_cycleOrders[cycleId].length);
    }

    function cycleOrderCount(uint64 cycle) external view returns (uint32) {
        return uint32(_cycleOrders[cycle].length);
    }

    function cycleOrderId(uint64 cycle, uint32 index) external view returns (uint32) {
        return _cycleOrders[cycle][index];
    }

    function totalOrderCount() external view returns (uint32) {
        return uint32(_orders.length);
    }

    function order(uint32 id) external view returns (Order memory) {
        return _orders[id];
    }

    function allocation(uint64 cycle, uint32 id) external view returns (uint128 baseFill, uint128 quotePayout, uint128 quoteRefund) {
        Allocation memory a = _allocations[cycle][id];
        return (a.baseFill, a.quotePayout, _quoteRefunds[cycle][id]);
    }

    /// @notice Preview of the clearing result. `settle` recomputes it from storage.
    function indicativeClearing() external view returns (uint160 priceX96, uint128 matchedBase) {
        uint32[] storage ids = _cycleOrders[cycleId];
        if (ids.length == 0) return (0, 0);
        priceX96 = _maximumVolumePrice(ids);
        if (priceX96 != 0) matchedBase = _matchedBase(ids, priceX96);
    }

    /// @notice The reference as the contract would read it now: price (1e18), when it was published, and whether it is fresh enough to open a window.
    function referenceNow() external view returns (uint256 price18, uint64 at, bool fresh) {
        (price18, at) = _readSource();
        fresh = price18 != 0 && at <= block.timestamp && block.timestamp - at <= MAX_REFERENCE_AGE;
    }

    // ------------------------------------------------------------------ reference and fallback

    function _readSource() private view returns (uint256 price18, uint64 at) {
        if (REFERENCE_KIND == REFERENCE_CHAINLINK) {
            (uint80 roundId, int256 answer,, uint256 updatedAt, uint80 answeredInRound) = AggregatorV3Interface(REFERENCE_SOURCE).latestRoundData();
            if (roundId == 0 || answeredInRound < roundId || answer <= 0 || updatedAt == 0 || updatedAt > type(uint64).max) return (0, 0);
            price18 = REFERENCE_FEED_DECIMALS <= 18
                ? uint256(answer) * 10 ** (18 - REFERENCE_FEED_DECIMALS)
                : uint256(answer) / 10 ** (REFERENCE_FEED_DECIMALS - 18);
            at = uint64(updatedAt);
        } else {
            price18 = IAttestedReference(REFERENCE_SOURCE).referencePrice18();
            at = IAttestedReference(REFERENCE_SOURCE).referenceAt();
        }
    }

    /// @dev Reads the reference once per cycle, when the first order arrives. A missing or stale reference means no window: the order reverts.
    function _readReference(uint64 cycle) private {
        (uint256 price18, uint64 at) = _readSource();
        if (price18 == 0 || at > block.timestamp || block.timestamp - at > MAX_REFERENCE_AGE) revert NoReference();
        uint256 q96 = FullMath.mulDiv(price18 * 10 ** QUOTE_DECIMALS, Q96, 10 ** (18 + uint256(BASE_DECIMALS)));
        if (q96 == 0 || q96 > type(uint160).max) revert NoReference();
        cycleReference18[cycle] = price18;
        cycleReferenceQ96[cycle] = uint160(q96);
        emit ReferenceRead(cycle, price18, uint160(q96));
    }

    function _inBand(uint160 limit, uint160 reference_) private pure returns (bool) {
        uint256 lo = FullMath.mulDiv(reference_, 10_000 - BAND_BPS, 10_000);
        uint256 hi = FullMath.mulDiv(reference_, 10_000 + BAND_BPS, 10_000);
        return limit >= lo && limit <= hi;
    }

    /// @dev Pool price as quote raw per base raw, Q96, from the sqrt price of the pool. Orientation follows which currency the quote token is.
    function _priceFromSqrt(uint160 sqrtPriceX96) private view returns (uint160) {
        uint256 sqrtQ96 = sqrtPriceX96;
        if (QUOTE_IS_CURRENCY0) sqrtQ96 = FullMath.mulDiv(Q96, Q96, sqrtPriceX96); // token0 per token1 is the inverse of token1 per token0
        uint256 price = FullMath.mulDiv(sqrtQ96, sqrtQ96, Q96);
        return price > type(uint160).max ? type(uint160).max : uint160(price);
    }

    /// @dev No cross: the fallback is the time-weighted average of the pool samples taken in the window, if there are enough of them. Otherwise nothing
    ///      is claimed: NO_CLOSE carries the reference read at window open, or zero.
    function _fallback(uint64 cycle) private view returns (uint8 source, uint256 price18) {
        Sample[] storage s = _samples[cycle];
        if (s.length >= MIN_SAMPLES) {
            uint256 weighted;
            uint256 total;
            uint64 end = cycleCloseTimeById[cycle];
            for (uint256 i; i < s.length; ++i) {
                uint64 next = i + 1 < s.length ? s[i + 1].at : end;
                uint256 dt = next > s[i].at ? next - s[i].at : 0;
                weighted += uint256(s[i].priceQ96) * dt;
                total += dt;
            }
            if (total != 0) return (CLOSE_REGISTRY.SOURCE_FALLBACK_TWAP(), _price18(uint160(weighted / total)));
        }
        return (CLOSE_REGISTRY.SOURCE_NO_CLOSE(), cycleReference18[cycle]);
    }

    /// @dev Halted at the close when the halt on record covers that second. The registry keeps only the latest halt per asset.
    function _haltedAt(uint64 at) private view returns (bool) {
        IClosingHalt.Halt memory h = HALT_REGISTRY.current(ASSET_ID);
        if (!h.active || h.startTs > at) return false;
        uint64 end = h.resumeTs != 0 ? h.resumeTs : h.expiresAt;
        return end > at;
    }

    function _price18(uint160 priceQ96) private view returns (uint256) {
        return FullMath.mulDiv(priceQ96, 10 ** uint256(BASE_DECIMALS) * 1e18, Q96 * 10 ** uint256(QUOTE_DECIMALS));
    }

    function _write(uint64 cycle, uint8 source, uint256 price18, uint128 matchedBase, uint32[] storage ids) private {
        uint8 owners;
        for (uint256 i; i < ids.length; ++i) {
            address a = _orders[ids[i]].owner;
            bool seen;
            for (uint256 j; j < i; ++j) {
                if (_orders[ids[j]].owner == a) {
                    seen = true;
                    break;
                }
            }
            if (!seen) ++owners;
        }
        CLOSE_REGISTRY.record(
            CloseRegistry.ClosePrint({
                asset: BASE_TOKEN,
                tradingDay: cycleTradingDay[cycle],
                price: price18,
                matchedVolume: matchedBase,
                referencePrice: cycleReference18[cycle],
                source: source,
                settledAtBlock: uint64(block.number),
                orders: uint8(ids.length),
                owners: owners,
                settledAt: uint64(block.timestamp)
            })
        );
    }

    // ------------------------------------------------------------------ clearing (the Opening Bell engine, unchanged)

    function _refundAll(uint64 cycle) private {
        _refunded[cycle] = true;
        _finalized[cycle] = true;
        stage = uint8(Stage.REFUNDED);
        emit CycleRefunded(cycle);
    }

    function _maximumVolumePrice(uint32[] storage ids) private view returns (uint160 best) {
        uint256 bestVolume;
        for (uint256 i; i < ids.length; ++i) {
            Order storage candidate = _orders[ids[i]];
            if (candidate.cancelled) continue;
            uint160 price = candidate.limitPriceX96;
            (uint256 demand, uint256 supply) = _volumesAt(ids, price);
            uint256 volume = demand < supply ? demand : supply;
            if (volume > bestVolume || (volume == bestVolume && volume != 0 && (best == 0 || price < best))) {
                bestVolume = volume;
                best = price;
            }
        }
    }

    function _volumesAt(uint32[] storage ids, uint160 price) private view returns (uint256 demand, uint256 supply) {
        for (uint256 i; i < ids.length; ++i) {
            Order storage o = _orders[ids[i]];
            if (o.cancelled) continue;
            if (o.isBuyer && o.limitPriceX96 >= price) demand += _baseFromQuote(o.amountIn, price);
            if (!o.isBuyer && o.limitPriceX96 <= price) supply += o.amountIn;
        }
    }

    function _matchedBase(uint32[] storage ids, uint160 price) private view returns (uint128 matched) {
        (uint256 demand, uint256 supply) = _volumesAt(ids, price);
        uint256 volume = demand < supply ? demand : supply;
        if (volume > type(uint128).max) revert BadConfig();
        matched = uint128(volume);
    }

    function _allocate(uint32[] storage ids, uint160 price, uint128 matchedBase) private {
        // Price priority then FIFO: buyers with the highest caps first, sellers with the lowest floors first. n <= 25, so the insertion sort is bounded.
        uint32[] memory buyers = new uint32[](ids.length);
        uint32[] memory sellers = new uint32[](ids.length);
        uint256 buyerCount;
        uint256 sellerCount;
        for (uint256 i; i < ids.length; ++i) {
            uint32 id = ids[i];
            Order storage o = _orders[id];
            if (o.cancelled) continue;
            if (o.isBuyer && o.limitPriceX96 >= price) buyers[buyerCount++] = id;
            if (!o.isBuyer && o.limitPriceX96 <= price) sellers[sellerCount++] = id;
        }
        _sort(buyers, buyerCount, true);
        _sort(sellers, sellerCount, false);

        uint128 remainingBuyer = matchedBase;
        uint128 remainingSeller = matchedBase;
        for (uint256 i; i < buyerCount && remainingBuyer != 0; ++i) {
            uint32 id = buyers[i];
            uint256 capacity = _baseFromQuote(_orders[id].amountIn, price);
            uint128 fill = capacity < remainingBuyer ? uint128(capacity) : remainingBuyer;
            _allocations[cycleId][id].baseFill = fill;
            remainingBuyer -= fill;
        }
        for (uint256 i; i < sellerCount && remainingSeller != 0; ++i) {
            uint32 id = sellers[i];
            Order storage o = _orders[id];
            uint128 fill = o.amountIn < remainingSeller ? o.amountIn : remainingSeller;
            _allocations[cycleId][id].baseFill = fill;
            remainingSeller -= fill;
        }
        if (remainingBuyer != 0 || remainingSeller != 0) revert EscrowInvariant();

        uint256 totalQuote;
        for (uint256 i; i < buyerCount; ++i) {
            uint32 id = buyers[i];
            uint128 fill = _allocations[cycleId][id].baseFill;
            if (fill == 0) continue;
            uint128 spent = uint128(FullMath.mulDivRoundingUp(fill, price, Q96));
            totalQuote += spent;
            _quoteRefunds[cycleId][id] = _orders[id].amountIn - spent;
        }
        if (totalQuote > type(uint128).max) revert EscrowInvariant();
        _assignSellerQuote(sellers, sellerCount, matchedBase, totalQuote);
        _refundUnfilledBuyers(ids);
    }

    /// @dev A buyer that received no fill is owed its whole escrow back. Without this its quote would be stranded.
    function _refundUnfilledBuyers(uint32[] storage ids) private {
        for (uint256 i; i < ids.length; ++i) {
            uint32 id = ids[i];
            Order storage o = _orders[id];
            if (o.cancelled || !o.isBuyer) continue;
            if (_allocations[cycleId][id].baseFill == 0) _quoteRefunds[cycleId][id] = o.amountIn;
        }
    }

    function _assignSellerQuote(uint32[] memory sellers, uint256 sellerCount, uint128 matchedBase, uint256 totalQuote) private {
        uint256 assignedQuote;
        for (uint256 i; i < sellerCount; ++i) {
            uint32 id = sellers[i];
            uint128 fill = _allocations[cycleId][id].baseFill;
            if (fill == 0) continue;
            uint256 payout = FullMath.mulDiv(totalQuote, fill, matchedBase);
            _allocations[cycleId][id].quotePayout = uint128(payout);
            assignedQuote += payout;
        }
        uint256 remainder = totalQuote - assignedQuote;
        for (uint256 i; i < sellerCount && remainder != 0; ++i) {
            uint32 id = sellers[i];
            if (_allocations[cycleId][id].baseFill == 0) continue;
            _allocations[cycleId][id].quotePayout += 1;
            remainder -= 1;
        }
        if (remainder != 0) revert EscrowInvariant();
    }

    function _setFullQuoteRefunds(uint64 cycle, uint32[] storage ids) private {
        for (uint256 i; i < ids.length; ++i) {
            uint32 id = ids[i];
            Order storage o = _orders[id];
            if (!o.cancelled && o.isBuyer) _quoteRefunds[cycle][id] = o.amountIn;
        }
    }

    function _sort(uint32[] memory ids, uint256 count, bool buyers) private view {
        for (uint256 i = 1; i < count; ++i) {
            uint32 current = ids[i];
            uint256 j = i;
            while (j != 0 && _before(current, ids[j - 1], buyers)) {
                ids[j] = ids[j - 1];
                unchecked { --j; }
            }
            ids[j] = current;
        }
    }

    function _before(uint32 a, uint32 b, bool buyers) private view returns (bool) {
        uint160 pa = _orders[a].limitPriceX96;
        uint160 pb = _orders[b].limitPriceX96;
        if (pa == pb) return a < b;
        return buyers ? pa > pb : pa < pb;
    }

    function _baseFromQuote(uint128 quote, uint160 price) private pure returns (uint256) {
        return FullMath.mulDiv(quote, Q96, price);
    }

    function _finalize(uint64 cycle, uint160 price, uint128 matchedBase) private {
        _finalized[cycle] = true;
        _refunded[cycle] = false;
        cycleClearingPriceById[cycle] = price;
        cycleMatchedBaseById[cycle] = matchedBase;
        clearingPriceX96 = price;
        stage = uint8(Stage.SETTLED);
        emit CycleSettled(cycle, price, matchedBase, uint32(_cycleOrders[cycle].length));
    }

    function _hashLeaf(CalendarLeaf memory leaf) private pure returns (bytes32) {
        return keccak256(abi.encode(leaf.assetId, leaf.year, leaf.index, leaf.start, leaf.end, leaf.phase, leaf.provenanceHash));
    }

    /// @dev Civil date of a unix time as YYYYMMDD (Howard Hinnant's days-to-civil algorithm).
    function _yyyymmdd(uint256 ts) private pure returns (uint32) {
        uint256 z = ts / 1 days + 719468;
        uint256 era = z / 146097;
        uint256 doe = z - era * 146097;
        uint256 yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        uint256 y = yoe + era * 400;
        uint256 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        uint256 mp = (5 * doy + 2) / 153;
        uint256 d = doy - (153 * mp + 2) / 5 + 1;
        uint256 m = mp < 10 ? mp + 3 : mp - 9;
        if (m <= 2) y += 1;
        return uint32(y * 10_000 + m * 100 + d);
    }
}
