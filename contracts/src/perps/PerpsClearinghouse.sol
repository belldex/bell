// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {PerpsVault} from "./PerpsVault.sol";
import {SiliquaAdapter} from "./SiliquaAdapter.sol";

/// @title PerpsClearinghouse
/// @notice Isolated-margin perpetuals on Siliqua's GPU Rent Index. Every price-dependent action is
/// requested first and executed at the first print that starts after the request.
/// USDG has 6 decimals, prices 6, position units (GPU-hours) 18.
contract PerpsClearinghouse is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ types

    enum Kind {
        OPEN,
        CLOSE,
        REMOVE_MARGIN,
        DEPOSIT,
        WITHDRAW
    }

    struct MarketConfig {
        bytes32 indexId;
        uint16 maxLeverageX100;
        uint16 maintenanceBps;
        uint16 feeBps;
        uint16 liquidationBps;
        uint16 maxImpactBps;
        uint16 maxOiShareBps;
        uint32 maxFundingPpm; // per day, at full skew
        uint32 borrowBasePpm; // per day
        uint32 borrowSlopePpm; // per day, added at full utilisation
        uint96 minNotional;
        uint96 maxAccountNotional;
    }

    struct MarketState {
        uint256 longNotional;
        uint256 shortNotional;
        uint256 longUnits;
        uint256 shortUnits;
        uint256 margin;
        uint256 pendingNotional; // reserved by open orders not yet executed
        int256 cumFundingLong;
        int256 cumFundingShort;
        uint256 cumBorrow;
        uint64 lastAccrual;
        bool settled;
    }

    struct Position {
        bool isLong;
        uint16 maintenanceBps;
        uint256 units;
        uint256 notional;
        uint256 margin;
        int256 fundingOwed;
        uint256 borrowOwed;
        int256 fundingCheckpoint;
        uint256 borrowCheckpoint;
    }

    struct Order {
        address owner;
        Kind kind;
        uint8 marketId;
        bool isLong;
        uint64 slot;
        uint256 amount; // OPEN: margin, REMOVE_MARGIN: amount, DEPOSIT: assets, WITHDRAW: shares
        uint256 size; // OPEN: notional, CLOSE: fraction of 1e18
        uint256 limitPrice; // OPEN only, 0 = none
        uint256 openFee;
        uint256 execFee;
    }

    // ------------------------------------------------------------------ errors and events

    error NotAdmin();
    error NotGuardian();
    error BadParam();
    error UnknownMarket();
    error MarketClosed();
    error OrderPending();
    error NoOrder();
    error NoPosition();
    error WrongSide();
    error BadAmount();
    error NotYet();
    error PriceUnavailable();
    error NotCancellable();
    error Healthy();
    error NotCapped();
    error CapReached();

    event MarketSet(uint8 indexed marketId, bytes32 indexed indexId);
    event MarketSettled(uint8 indexed marketId);
    event OpenPaused(bool paused);
    event OrderRequested(uint256 indexed orderId, address indexed owner, Kind kind, uint8 marketId, uint64 slot);
    event OrderExecuted(uint256 indexed orderId, address indexed executor, uint64 slot, uint256 price);
    event OrderCancelled(uint256 indexed orderId);
    event OrderRefunded(uint256 indexed orderId, bytes32 reason);
    event PositionChanged(
        address indexed owner, uint8 indexed marketId, bool isLong, uint256 units, uint256 notional, uint256 margin
    );
    event PositionClosed(
        address indexed owner,
        uint8 indexed marketId,
        uint256 fraction,
        uint256 price,
        int256 pnl,
        int256 funding,
        uint256 borrow,
        uint256 payout,
        uint256 fee
    );
    event PositionLiquidated(
        address indexed owner, uint8 indexed marketId, uint256 price, int256 equity, uint256 returned, uint256 penalty
    );
    event MarginAdded(address indexed owner, uint8 indexed marketId, uint256 amount);
    event MarginRemoved(address indexed owner, uint8 indexed marketId, uint256 amount);
    event FundingAccrued(uint8 indexed marketId, int256 cumLong, int256 cumShort, uint256 cumBorrow);
    event LiquidityDeposited(address indexed owner, uint256 assets, uint256 shares, uint256 nav);
    event LiquidityWithdrawn(address indexed owner, uint256 assets, uint256 shares, uint256 nav);
    event Claimable(address indexed owner, uint256 amount);

    // ------------------------------------------------------------------ storage

    uint256 private constant ONE = 1e18;
    uint256 private constant BPS = 10_000;
    uint64 private constant SLOT = 3600;
    uint64 private constant MIN_LEAD = 60;
    uint64 private constant WITHDRAW_DELAY = 24 hours;
    uint64 private constant STALE_AFTER = 3 hours;
    uint64 private constant SETTLE_AFTER = 7 days;
    uint256 private constant BREAKER_BPS = 2_000;
    /// @dev A jump stays visible to new opens for this many prints.
    uint256 private constant BREAKER_PRINTS = 3;
    uint256 private constant MAX_MARKETS = 8;
    /// @dev Insurance takes this share of trading fees.
    uint256 private constant INSURANCE_FEE_BPS = 3_000;

    IERC20 public immutable usdg;
    PerpsVault public immutable vault;
    SiliquaAdapter public immutable adapter;

    address public admin;
    address public guardian;
    bool public openPaused;
    uint256 public execFee;
    uint256 public maxVaultAssets;
    uint256 public nextOrderId = 1;
    /// @notice USDG held here for pending orders (margin, fees, deposits).
    uint256 public escrowed;
    uint256 public totalClaimable;

    MarketConfig[] private _config;
    mapping(uint8 => MarketState) private _state;
    mapping(address => mapping(uint8 => Position)) private _positions;
    mapping(uint256 => Order) private _orders;
    mapping(address => mapping(uint8 => uint256)) public pendingOrder;
    mapping(address => uint256) public claimable;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    constructor(IERC20 usdg_, PerpsVault vault_, SiliquaAdapter adapter_, address admin_, address guardian_) {
        usdg = usdg_;
        vault = vault_;
        adapter = adapter_;
        admin = admin_;
        guardian = guardian_;
        execFee = 20_000;
        maxVaultAssets = type(uint256).max;
    }

    // ------------------------------------------------------------------ admin

    function addMarket(MarketConfig calldata c) external onlyAdmin returns (uint8 marketId) {
        if (_config.length >= MAX_MARKETS) revert BadParam();
        _check(c);
        marketId = uint8(_config.length);
        _config.push(c);
        _state[marketId].lastAccrual = uint64(block.timestamp);
        emit MarketSet(marketId, c.indexId);
    }

    function setMarket(uint8 marketId, MarketConfig calldata c) external onlyAdmin {
        _exists(marketId);
        _check(c);
        if (c.indexId != _config[marketId].indexId) revert BadParam();
        accrue(marketId);
        _config[marketId] = c;
        emit MarketSet(marketId, c.indexId);
    }

    function setLimits(uint256 execFee_, uint256 maxVaultAssets_) external onlyAdmin {
        if (execFee_ > 1e6) revert BadParam();
        execFee = execFee_;
        maxVaultAssets = maxVaultAssets_;
    }

    function setRoles(address admin_, address guardian_) external onlyAdmin {
        if (admin_ == address(0)) revert BadParam();
        admin = admin_;
        guardian = guardian_;
    }

    /// @notice Stops new positions only. Closing, adding margin and liquidation cannot be paused.
    function setOpenPaused(bool paused) external {
        if (paused ? msg.sender != guardian && msg.sender != admin : msg.sender != admin) revert NotGuardian();
        openPaused = paused;
        emit OpenPaused(paused);
    }

    function _check(MarketConfig calldata c) private pure {
        if (
            c.indexId == bytes32(0) || c.maxLeverageX100 < 100 || c.maxLeverageX100 > 300 || c.maintenanceBps < 500
                || c.maintenanceBps > 2_500 || c.feeBps > 100 || c.liquidationBps > 200 || c.maxImpactBps > 200
                || c.maxOiShareBps == 0 || c.maxOiShareBps > BPS || c.maxFundingPpm > 10_000
                || uint256(c.borrowBasePpm) + c.borrowSlopePpm > 2_000 || c.minNotional == 0
                || c.maxAccountNotional < c.minNotional
        ) revert BadParam();
    }

    // ------------------------------------------------------------------ requests

    function requestOpen(
        uint8 marketId,
        bool isLong,
        uint256 margin,
        uint256 notional,
        uint256 limitPrice
    ) external nonReentrant returns (uint256 orderId) {
        _exists(marketId);
        MarketConfig storage c = _config[marketId];
        if (openPaused || _state[marketId].settled) revert MarketClosed();
        if (notional < c.minNotional) revert BadAmount();
        if (margin * c.maxLeverageX100 < notional * 100) revert BadAmount();
        Position storage p = _positions[msg.sender][marketId];
        if (p.units != 0 && p.isLong != isLong) revert WrongSide();
        if (_stale(marketId)) revert PriceUnavailable();
        // Limits are enforced now and the reserve is held until the order ends, so whether an order
        // fills can never be steered after its price is known.
        MarketState storage s = _state[marketId];
        if (
            p.notional + notional > c.maxAccountNotional
                || s.longNotional + s.shortNotional + s.pendingNotional + notional > _marketCap(marketId)
                || !vault.canReserve(notional)
        ) revert CapReached();

        uint256 fee = (notional * c.feeBps) / BPS;
        orderId = _place(Kind.OPEN, marketId, _slotAfter(MIN_LEAD), margin + fee);
        Order storage o = _orders[orderId];
        o.isLong = isLong;
        o.amount = margin;
        o.size = notional;
        o.limitPrice = limitPrice;
        o.openFee = fee;
        s.pendingNotional += notional;
        vault.reserve(notional);
    }

    function requestClose(uint8 marketId, uint256 fraction) external nonReentrant returns (uint256 orderId) {
        _exists(marketId);
        if (_positions[msg.sender][marketId].units == 0) revert NoPosition();
        if (fraction == 0 || fraction > ONE) revert BadAmount();
        orderId = _place(Kind.CLOSE, marketId, _slotAfter(MIN_LEAD), 0);
        _orders[orderId].size = fraction;
    }

    function requestRemoveMargin(uint8 marketId, uint256 amount) external nonReentrant returns (uint256 orderId) {
        _exists(marketId);
        if (_positions[msg.sender][marketId].units == 0) revert NoPosition();
        if (amount == 0) revert BadAmount();
        orderId = _place(Kind.REMOVE_MARGIN, marketId, _slotAfter(MIN_LEAD), 0);
        _orders[orderId].amount = amount;
    }

    function addMargin(uint8 marketId, uint256 amount) external nonReentrant {
        Position storage p = _positions[msg.sender][marketId];
        if (p.units == 0) revert NoPosition();
        if (amount == 0) revert BadAmount();
        // Otherwise margin could be added, or not, to decide whether a pending increase fills.
        uint256 pending = pendingOrder[msg.sender][marketId];
        if (pending != 0 && _orders[pending].kind == Kind.OPEN) revert OrderPending();
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        p.margin += amount;
        _state[marketId].margin += amount;
        emit MarginAdded(msg.sender, marketId, amount);
    }

    function requestDeposit(uint256 assets) external nonReentrant returns (uint256 orderId) {
        if (assets == 0 || vault.assets() + assets > maxVaultAssets) revert BadAmount();
        orderId = _place(Kind.DEPOSIT, type(uint8).max, _slotAfter(MIN_LEAD), assets);
        _orders[orderId].amount = assets;
    }

    function requestWithdraw(uint256 shares) external nonReentrant returns (uint256 orderId) {
        if (shares == 0) revert BadAmount();
        orderId = _place(Kind.WITHDRAW, type(uint8).max, _slotAfter(WITHDRAW_DELAY), 0);
        _orders[orderId].amount = shares;
        IERC20(address(vault)).safeTransferFrom(msg.sender, address(this), shares);
    }

    /// @notice Before the order's print starts. A withdrawal cannot be taken back. The execution fee is
    /// kept for insurance, so holding capacity and letting go is not free.
    function cancelOrder(uint256 orderId) external nonReentrant {
        Order memory o = _orders[orderId];
        if (o.owner != msg.sender) revert NoOrder();
        bool settled = o.kind <= Kind.REMOVE_MARGIN && _state[o.marketId].settled;
        if (!settled && (o.kind == Kind.WITHDRAW || block.timestamp >= o.slot)) revert NotCancellable();
        _drop(orderId, o);
        if (settled) {
            _refund(o, o.execFee);
        } else {
            _refund(o, 0);
            _fee(o.execFee, 0, o.execFee);
        }
        emit OrderCancelled(orderId);
    }

    /// @notice Returns an order whose 24 slots all closed without a usable print.
    function expireOrder(uint256 orderId) external nonReentrant {
        Order memory o = _orders[orderId];
        if (o.owner == address(0)) revert NoOrder();
        bool expired;
        if (o.kind <= Kind.REMOVE_MARGIN) {
            (SiliquaAdapter.Found found,,) = adapter.priceFrom(_config[o.marketId].indexId, o.slot);
            expired = found == SiliquaAdapter.Found.NONE;
        } else {
            for (uint8 m; m < _config.length && !expired; ++m) {
                if (!_hasExposure(m)) continue;
                (SiliquaAdapter.Found found,,) = adapter.priceFrom(_config[m].indexId, o.slot);
                expired = found == SiliquaAdapter.Found.NONE;
            }
        }
        if (!expired) revert NotYet();
        _drop(orderId, o);
        _refund(o, 0);
        _send(msg.sender, o.execFee);
        emit OrderRefunded(orderId, "NO_PRINT");
    }

    // ------------------------------------------------------------------ execution

    function executeOrder(uint256 orderId) external nonReentrant {
        Order memory o = _orders[orderId];
        if (o.owner == address(0)) revert NoOrder();
        if (block.timestamp < o.slot + SLOT) revert NotYet();
        _drop(orderId, o);

        if (o.kind == Kind.DEPOSIT || o.kind == Kind.WITHDRAW) {
            _executeLiquidity(orderId, o);
        } else {
            (SiliquaAdapter.Found found, uint256 price, uint64 slot) =
                adapter.priceFrom(_config[o.marketId].indexId, o.slot);
            if (found != SiliquaAdapter.Found.FOUND || _state[o.marketId].settled) revert PriceUnavailable();
            accrue(o.marketId);
            if (o.kind == Kind.OPEN) _executeOpen(orderId, o, price, slot);
            else if (o.kind == Kind.CLOSE) _executeClose(orderId, o, price, slot);
            else _executeRemove(orderId, o, price, slot);
        }
        _send(msg.sender, o.execFee);
    }

    function _executeOpen(uint256 orderId, Order memory o, uint256 price, uint64 slot) private {
        uint8 m = o.marketId;
        MarketConfig storage c = _config[m];
        MarketState storage s = _state[m];
        Position storage p = _positions[o.owner][m];
        uint256 notional = o.size;
        uint256 execPrice = _impacted(m, price, o.isLong, notional, true);

        bytes32 reason;
        if (openPaused) reason = "PAUSED";
        else if (adapter.jumped(c.indexId, slot, BREAKER_BPS, BREAKER_PRINTS)) reason = "BREAKER";
        else if (o.limitPrice != 0 && (o.isLong ? execPrice > o.limitPrice : execPrice < o.limitPrice)) reason = "LIMIT";

        uint256 units = (notional * ONE) / execPrice;
        if (reason == 0 && p.units != 0) {
            // Increasing a losing position may not leave it liquidatable.
            _settlePosition(s, p);
            int256 equity = int256(p.margin + o.amount)
                + _pnl(o.isLong, p.units + units, p.notional + notional, price) - p.fundingOwed
                - int256(p.borrowOwed);
            if (equity <= int256((((p.units + units) * price) / ONE) * p.maintenanceBps / BPS)) reason = "UNHEALTHY";
        }
        if (reason != 0) {
            _refund(o, 0);
            emit OrderRefunded(orderId, reason);
            return;
        }

        if (p.units == 0) {
            p.isLong = o.isLong;
            p.maintenanceBps = c.maintenanceBps;
            p.fundingCheckpoint = o.isLong ? s.cumFundingLong : s.cumFundingShort;
            p.borrowCheckpoint = s.cumBorrow;
        }
        p.units += units;
        p.notional += notional;
        p.margin += o.amount;
        s.margin += o.amount;
        if (o.isLong) {
            s.longNotional += notional;
            s.longUnits += units;
        } else {
            s.shortNotional += notional;
            s.shortUnits += units;
        }
        escrowed -= o.amount + o.openFee;
        vault.reserve(notional);
        _fee(o.openFee);
        emit PositionChanged(o.owner, m, p.isLong, p.units, p.notional, p.margin);
        emit OrderExecuted(orderId, msg.sender, slot, execPrice);
    }

    function _executeClose(uint256 orderId, Order memory o, uint256 price, uint64 slot) private {
        Position storage p = _positions[o.owner][o.marketId];
        if (p.units == 0) {
            emit OrderRefunded(orderId, "NO_POSITION");
            return;
        }
        uint256 fraction = o.size;
        // A remainder below the minimum size is closed with the rest.
        if (p.notional - (p.notional * fraction) / ONE < _config[o.marketId].minNotional) fraction = ONE;
        uint256 part = (p.notional * fraction) / ONE;
        uint256 execPrice = _impacted(o.marketId, price, p.isLong, part, false);
        _close(o.owner, o.marketId, fraction, execPrice);
        emit OrderExecuted(orderId, msg.sender, slot, execPrice);
    }

    function _executeRemove(uint256 orderId, Order memory o, uint256 price, uint64 slot) private {
        Position storage p = _positions[o.owner][o.marketId];
        MarketState storage s = _state[o.marketId];
        uint256 amount = o.amount;
        if (p.units == 0 || amount > p.margin) {
            emit OrderRefunded(orderId, "NO_MARGIN");
            return;
        }
        _settlePosition(s, p);
        int256 pnl = _pnl(p.isLong, p.units, p.notional, price);
        int256 left = int256(p.margin - amount) + (pnl < 0 ? pnl : int256(0)) - p.fundingOwed - int256(p.borrowOwed);
        if (left < int256((p.notional * 100) / _config[o.marketId].maxLeverageX100)) {
            emit OrderRefunded(orderId, "LEVERAGE");
            return;
        }
        p.margin -= amount;
        s.margin -= amount;
        _send(o.owner, amount);
        emit MarginRemoved(o.owner, o.marketId, amount);
        emit OrderExecuted(orderId, msg.sender, slot, price);
    }

    function _executeLiquidity(uint256 orderId, Order memory o) private {
        uint256 value = _navAt(o.slot);
        if (o.kind == Kind.DEPOSIT) {
            // Shares cannot be priced while the vault is worth nothing but shares exist.
            if ((value == 0 && vault.totalSupply() != 0) || vault.assets() + o.amount > maxVaultAssets) {
                _refund(o, 0);
                emit OrderRefunded(orderId, "DEPOSIT_CLOSED");
                return;
            }
            escrowed -= o.amount;
            usdg.safeTransfer(address(vault), o.amount);
            uint256 shares = vault.deposit(o.owner, o.amount, value);
            emit LiquidityDeposited(o.owner, o.amount, shares, value);
        } else {
            (bool ok, uint256 out) = vault.withdraw(address(this), o.amount, value);
            if (!ok) {
                _refund(o, 0);
                emit OrderRefunded(orderId, "RESERVED");
                return;
            }
            _send(o.owner, out);
            emit LiquidityWithdrawn(o.owner, out, o.amount, value);
        }
        emit OrderExecuted(orderId, msg.sender, o.slot, 0);
    }

    // ------------------------------------------------------------------ keeper actions

    function liquidate(address owner, uint8 marketId) external nonReentrant {
        Position storage p = _positions[owner][marketId];
        if (p.units == 0) revert NoPosition();
        MarketConfig storage c = _config[marketId];
        (uint256 price, uint64 slot) = _livePrice(marketId);
        if (adapter.jumped(c.indexId, slot, BREAKER_BPS, 1)) revert PriceUnavailable();
        accrue(marketId);
        MarketState storage s = _state[marketId];
        _settlePosition(s, p);

        int256 equity = int256(p.margin) + _pnl(p.isLong, p.units, p.notional, price) - p.fundingOwed
            - int256(p.borrowOwed);
        if (equity > int256(((p.units * price) / ONE) * p.maintenanceBps / BPS)) revert Healthy();

        uint256 gross = _clamp(equity, p.margin + p.notional);
        uint256 penalty = _min((p.notional * c.liquidationBps) / BPS, gross);
        uint256 toInsurance = penalty - penalty / 2;
        _move(p.margin, gross);
        _reduce(s, p, ONE);
        delete _positions[owner][marketId];
        _cancelPending(owner, marketId);

        if (toInsurance != 0) {
            usdg.safeTransfer(address(vault), toInsurance);
            vault.credit(0, toInsurance);
        }
        _send(msg.sender, penalty / 2);
        _send(owner, gross - penalty);
        emit PositionLiquidated(owner, marketId, price, equity, gross - penalty, penalty);
    }

    /// @notice Closes a position that reached the profit cap, so its reserve is released.
    function closeCapped(address owner, uint8 marketId) external nonReentrant {
        Position storage p = _positions[owner][marketId];
        if (p.units == 0) revert NoPosition();
        (uint256 price,) = _livePrice(marketId);
        if (_pnl(p.isLong, p.units, p.notional, price) < int256(p.notional)) revert NotCapped();
        accrue(marketId);
        _cancelPending(owner, marketId);
        _close(owner, marketId, ONE, price);
    }

    /// @notice Ends a market whose index stopped publishing. Positions then leave with their margin,
    /// less what they owe, and no price is applied.
    function triggerSettlement(uint8 marketId) external {
        _exists(marketId);
        MarketState storage s = _state[marketId];
        if (s.settled) revert MarketClosed();
        (bool ok,, uint64 slot) = adapter.latest(_config[marketId].indexId);
        if (!ok || block.timestamp <= slot + SLOT + SETTLE_AFTER) revert NotYet();
        s.settled = true;
        emit MarketSettled(marketId);
    }

    function closeSettled(address owner, uint8 marketId) external nonReentrant {
        MarketState storage s = _state[marketId];
        Position storage p = _positions[owner][marketId];
        if (!s.settled || p.units == 0) revert NoPosition();
        _settlePosition(s, p);
        uint256 gross = _clamp(int256(p.margin) - p.fundingOwed - int256(p.borrowOwed), p.margin + p.notional);
        _move(p.margin, gross);
        emit PositionClosed(owner, marketId, ONE, 0, 0, p.fundingOwed, p.borrowOwed, gross, 0);
        _reduce(s, p, ONE);
        delete _positions[owner][marketId];
        _cancelPending(owner, marketId);
        _send(owner, gross);
    }

    function claim() external nonReentrant {
        uint256 amount = claimable[msg.sender];
        claimable[msg.sender] = 0;
        totalClaimable -= amount;
        usdg.safeTransfer(msg.sender, amount);
    }

    /// @notice Accrues funding and borrow cost. Anyone may call.
    function accrue(uint8 marketId) public {
        _exists(marketId);
        MarketState storage s = _state[marketId];
        uint256 elapsed = block.timestamp - s.lastAccrual;
        if (elapsed == 0) return;
        s.lastAccrual = uint64(block.timestamp);
        if (s.settled || _stale(marketId)) return;
        if (elapsed > 1 days) elapsed = 1 days;
        MarketConfig storage c = _config[marketId];

        uint256 cap = _marketCap(marketId);
        uint256 long = s.longNotional;
        uint256 short = s.shortNotional;
        if (long != short) {
            uint256 gap = long > short ? long - short : short - long;
            uint256 skew = cap == 0 ? ONE : _min((gap * ONE) / cap, ONE);
            int256 delta = int256((uint256(c.maxFundingPpm) * skew * elapsed) / (1e6 * 1 days));
            if (long > short) {
                s.cumFundingLong += delta;
                s.cumFundingShort -= delta;
            } else {
                s.cumFundingLong -= delta;
                s.cumFundingShort += delta;
            }
        }
        uint256 total = vault.capacity();
        uint256 used = total == 0 ? ONE : _min((vault.reserved() * ONE) / total, ONE);
        uint256 ppm = c.borrowBasePpm * ONE + uint256(c.borrowSlopePpm) * used;
        s.cumBorrow += (ppm * elapsed) / (1e6 * 1 days);
        emit FundingAccrued(marketId, s.cumFundingLong, s.cumFundingShort, s.cumBorrow);
    }

    // ------------------------------------------------------------------ views

    function marketCount() external view returns (uint256) {
        return _config.length;
    }

    function market(uint8 marketId) external view returns (MarketConfig memory, MarketState memory) {
        return (_config[marketId], _state[marketId]);
    }

    function position(address owner, uint8 marketId) external view returns (Position memory) {
        return _positions[owner][marketId];
    }

    function order(uint256 orderId) external view returns (Order memory) {
        return _orders[orderId];
    }

    /// @notice Vault value at the newest prints, for display.
    function nav() external view returns (uint256) {
        int256 unrealized;
        for (uint8 m; m < _config.length; ++m) {
            if (!_hasExposure(m)) continue;
            (bool ok, uint256 price,) = adapter.latest(_config[m].indexId);
            if (ok) unrealized += _unrealized(m, price);
        }
        return _netAssets(unrealized);
    }

    // ------------------------------------------------------------------ internals

    function _close(address owner, uint8 marketId, uint256 fraction, uint256 price) private {
        Position storage p = _positions[owner][marketId];
        MarketState storage s = _state[marketId];
        _settlePosition(s, p);

        uint256 margin = (p.margin * fraction) / ONE;
        uint256 notional = (p.notional * fraction) / ONE;
        uint256 units = (p.units * fraction) / ONE;
        int256 funding = (p.fundingOwed * int256(fraction)) / int256(ONE);
        uint256 borrow = (p.borrowOwed * fraction) / ONE;
        int256 pnl = _pnl(p.isLong, units, notional, price);

        uint256 gross = _clamp(int256(margin) + pnl - funding - int256(borrow), margin + notional);
        uint256 fee = _min((notional * _config[marketId].feeBps) / BPS, gross);
        _move(margin, gross);
        _reduce(s, p, fraction);
        if (p.units == 0) delete _positions[owner][marketId];
        _fee(fee);
        _send(owner, gross - fee);
        emit PositionClosed(owner, marketId, fraction, price, pnl, funding, borrow, gross - fee, fee);
    }

    /// @dev Removes `fraction` of a position from the position, the market totals and the reserve.
    function _reduce(MarketState storage s, Position storage p, uint256 fraction) private {
        uint256 margin = (p.margin * fraction) / ONE;
        uint256 notional = (p.notional * fraction) / ONE;
        uint256 units = (p.units * fraction) / ONE;
        s.margin -= margin;
        if (p.isLong) {
            s.longNotional -= notional;
            s.longUnits -= units;
        } else {
            s.shortNotional -= notional;
            s.shortUnits -= units;
        }
        p.margin -= margin;
        p.notional -= notional;
        p.units -= units;
        p.fundingOwed -= (p.fundingOwed * int256(fraction)) / int256(ONE);
        p.borrowOwed -= (p.borrowOwed * fraction) / ONE;
        vault.release(notional);
    }

    /// @dev This contract holds `margin`; after the call it holds `gross` for the same position.
    function _move(uint256 margin, uint256 gross) private {
        if (gross > margin) {
            vault.pay(gross - margin);
        } else if (margin > gross) {
            usdg.safeTransfer(address(vault), margin - gross);
            vault.credit(margin - gross, 0);
        }
    }

    function _fee(uint256 fee) private {
        _fee(fee, fee - (fee * INSURANCE_FEE_BPS) / BPS, (fee * INSURANCE_FEE_BPS) / BPS);
    }

    function _fee(uint256 amount, uint256 toAssets, uint256 toInsurance) private {
        if (amount == 0) return;
        usdg.safeTransfer(address(vault), amount);
        vault.credit(toAssets, toInsurance);
    }

    function _settlePosition(MarketState storage s, Position storage p) private {
        int256 cum = p.isLong ? s.cumFundingLong : s.cumFundingShort;
        p.fundingOwed += (int256(p.notional) * (cum - p.fundingCheckpoint)) / int256(ONE);
        p.fundingCheckpoint = cum;
        // Rounded up: in the vault's favour.
        p.borrowOwed += (p.notional * (s.cumBorrow - p.borrowCheckpoint) + ONE - 1) / ONE;
        p.borrowCheckpoint = s.cumBorrow;
    }

    function _pnl(bool isLong, uint256 units, uint256 notional, uint256 price) private pure returns (int256) {
        if (isLong) return int256((units * price) / ONE) - int256(notional);
        return int256(notional) - int256((units * price + ONE - 1) / ONE);
    }

    /// @dev The spot print, moved against the order only when the order widens the long/short gap.
    function _impacted(uint8 marketId, uint256 price, bool isLong, uint256 notional, bool opening)
        private
        view
        returns (uint256)
    {
        MarketState storage s = _state[marketId];
        uint256 cap = _marketCap(marketId);
        if (cap == 0) return price;
        int256 before = int256(s.longNotional) - int256(s.shortNotional);
        bool buys = isLong == opening;
        int256 delta = buys ? int256(notional) : -int256(notional);
        uint256 gapBefore = uint256(before < 0 ? -before : before);
        uint256 gapAfter = uint256(before + delta < 0 ? -(before + delta) : before + delta);
        if (gapAfter <= gapBefore) return price;
        uint256 skew = _min((gapAfter * ONE) / cap, ONE);
        uint256 shift = (price * _config[marketId].maxImpactBps * skew) / (BPS * ONE);
        return buys ? price + shift : price - shift;
    }

    function _marketCap(uint8 marketId) private view returns (uint256) {
        return (vault.capacity() * _config[marketId].maxOiShareBps) / BPS;
    }

    function _stale(uint8 marketId) private view returns (bool) {
        (bool ok,, uint64 slot) = adapter.latest(_config[marketId].indexId);
        return !ok || block.timestamp > slot + SLOT + STALE_AFTER;
    }

    function _livePrice(uint8 marketId) private view returns (uint256 price, uint64 slot) {
        if (_state[marketId].settled) revert MarketClosed();
        bool ok;
        (ok, price, slot) = adapter.latest(_config[marketId].indexId);
        if (!ok || block.timestamp > slot + SLOT + STALE_AFTER) revert PriceUnavailable();
    }

    function _hasExposure(uint8 marketId) private view returns (bool) {
        MarketState storage s = _state[marketId];
        return !s.settled && (s.longNotional != 0 || s.shortNotional != 0);
    }

    /// @dev Traders' open profit, bounded by what they can actually win or lose.
    function _unrealized(uint8 marketId, uint256 price) private view returns (int256 pnl) {
        MarketState storage s = _state[marketId];
        pnl = int256((s.longUnits * price) / ONE) - int256(s.longNotional) + int256(s.shortNotional)
            - int256((s.shortUnits * price) / ONE);
        int256 most = int256(s.longNotional + s.shortNotional);
        int256 least = -int256(s.margin);
        if (pnl > most) pnl = most;
        if (pnl < least) pnl = least;
    }

    function _netAssets(int256 unrealized) private view returns (uint256) {
        int256 value = int256(vault.assets()) - unrealized;
        return value > 0 ? uint256(value) : 0;
    }

    /// @dev Every market with exposure is priced at the order's own print, so the executor cannot
    /// choose a moment.
    function _navAt(uint64 from) private returns (uint256) {
        int256 unrealized;
        for (uint8 m; m < _config.length; ++m) {
            if (!_hasExposure(m)) continue;
            (SiliquaAdapter.Found found, uint256 price,) = adapter.priceFrom(_config[m].indexId, from);
            if (found != SiliquaAdapter.Found.FOUND) revert PriceUnavailable();
            accrue(m);
            unrealized += _unrealized(m, price);
        }
        return _netAssets(unrealized);
    }

    function _slotAfter(uint64 lead) private view returns (uint64) {
        uint64 earliest = uint64(block.timestamp) + lead;
        return ((earliest + SLOT - 1) / SLOT) * SLOT;
    }

    /// @dev `deposit` is the USDG escrowed for the order, on top of the execution fee.
    function _place(Kind kind, uint8 marketId, uint64 slot, uint256 deposit) private returns (uint256 orderId) {
        if (kind <= Kind.REMOVE_MARGIN && pendingOrder[msg.sender][marketId] != 0) revert OrderPending();
        orderId = nextOrderId++;
        uint256 fee = execFee;
        Order storage o = _orders[orderId];
        o.owner = msg.sender;
        o.kind = kind;
        o.marketId = marketId;
        o.slot = slot;
        o.execFee = fee;
        if (kind <= Kind.REMOVE_MARGIN) pendingOrder[msg.sender][marketId] = orderId;
        escrowed += deposit + fee;
        if (deposit + fee != 0) usdg.safeTransferFrom(msg.sender, address(this), deposit + fee);
        emit OrderRequested(orderId, msg.sender, kind, marketId, slot);
    }

    function _drop(uint256 orderId, Order memory o) private {
        delete _orders[orderId];
        if (o.kind <= Kind.REMOVE_MARGIN) delete pendingOrder[o.owner][o.marketId];
        if (o.kind == Kind.OPEN) {
            _state[o.marketId].pendingNotional -= o.size;
            vault.release(o.size);
        }
        escrowed -= o.execFee;
    }

    /// @dev Returns what the order escrowed. `extraFee` is the execution fee when the owner takes it
    /// back, and zero when an executor earns it.
    function _refund(Order memory o, uint256 extraFee) private {
        uint256 amount;
        if (o.kind == Kind.OPEN) amount = o.amount + o.openFee;
        else if (o.kind == Kind.DEPOSIT) amount = o.amount;
        else if (o.kind == Kind.WITHDRAW) IERC20(address(vault)).safeTransfer(o.owner, o.amount);
        escrowed -= amount;
        _send(o.owner, amount + extraFee);
    }

    function _cancelPending(address owner, uint8 marketId) private {
        uint256 orderId = pendingOrder[owner][marketId];
        if (orderId == 0) return;
        Order memory o = _orders[orderId];
        _drop(orderId, o);
        _refund(o, o.execFee);
        emit OrderCancelled(orderId);
    }

    /// @dev A recipient that cannot receive USDG must not block liquidation or execution.
    function _send(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok, bytes memory data) = address(usdg).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (ok && (data.length == 0 || abi.decode(data, (bool)))) return;
        claimable[to] += amount;
        totalClaimable += amount;
        emit Claimable(to, amount);
    }

    function _exists(uint8 marketId) private view {
        if (marketId >= _config.length) revert UnknownMarket();
    }

    function _clamp(int256 value, uint256 most) private pure returns (uint256) {
        if (value <= 0) return 0;
        return _min(uint256(value), most);
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }
}
