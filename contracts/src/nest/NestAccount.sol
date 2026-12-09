// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {CloseRegistry} from "../auction/CloseRegistry.sol";
import {ShrincsTwoKey} from "./ShrincsTwoKey.sol";
import {NestTypes} from "./NestTypes.sol";

interface INestAssetRegistry {
    function descriptorIdForToken(address token) external view returns (bytes32);
}

/// @title NestAccount
/// @notice Personal, non-custodial, unpooled long-term account for tokenized stocks executed exclusively at BELL's official on-chain close.
/// @dev Deployed one-per-wallet by NestFactory. No admin, no proxy, no pause, no pooled funds.
///      Plan changes require ECDSA alone with a 24-hour timelock. Outbound withdrawals require ECDSA + SHRINCS two-key verification,
///      with a 72-hour SHRINCS-only escape hatch to the registered recovery address.
contract NestAccount is ShrincsTwoKey {
    using SafeERC20 for IERC20;

    error NotRouter();
    error BadPlan();
    error NoPendingPlan();
    error PlanTimelockActive();
    error ZeroAmount();
    error AboveCap(uint256 valueUsdg, uint256 capUsdg);

    event PlanQueued(
        uint256 contributionUsdg,
        uint8 cadence,
        address[] assets,
        uint16[] weightsBps,
        uint16 driftBps,
        uint64 readyAt
    );
    event PlanCancelled();
    event PlanActivated(
        uint256 contributionUsdg,
        uint8 cadence,
        address[] assets,
        uint16[] weightsBps,
        uint16 driftBps
    );
    event UsdgDeposited(address indexed owner, uint256 amount, uint256 accountValueUsdg);
    event CloseExecuted(
        uint32 indexed tradingDay,
        address indexed asset,
        bool isBuy,
        bool isRebalance,
        uint256 spentAmount,
        uint256 receivedAmount,
        uint256 feeUsdg,
        uint256 clearingPrice18
    );
    event ExecutionSkipped(uint32 indexed tradingDay, address indexed asset, uint8 reason);
    event Withdrawn(address indexed asset, uint256 amount, address indexed to, uint32 leaf);
    event EscapeAssetSwept(address indexed asset, uint256 amount, address indexed to);

    bytes32 public constant WITHDRAW = keccak256("WITHDRAW");
    uint64 public constant PLAN_DELAY = 24 hours;

    address public immutable FACTORY;
    address public immutable ROUTER;
    address public immutable USDG;
    uint8 public immutable USDG_DECIMALS;
    CloseRegistry public immutable CLOSE_REGISTRY;
    INestAssetRegistry public immutable ASSET_REGISTRY;
    uint256 public immutable ACCOUNT_CAP_USDG;

    NestTypes.Plan private _activePlan;
    NestTypes.Plan private _pendingPlan;
    bool public hasActivePlan;
    uint64 public pendingPlanReadyAt;

    mapping(address asset => uint32) public lastExecutedDay;
    mapping(address asset => uint32) public lastExecutedWeek;

    modifier onlyRouter() {
        if (msg.sender != ROUTER) revert NotRouter();
        _;
    }

    constructor(
        address owner_,
        address factory_,
        address router_,
        address usdg_,
        address closeRegistry_,
        address assetRegistry_,
        address verifier_,
        bytes32 pqKeyCommitment_,
        address recovery_,
        uint32 maxLeaves_,
        uint256 accountCapUsdg_
    ) ShrincsTwoKey(owner_, verifier_, pqKeyCommitment_, recovery_, maxLeaves_) {
        if (
            factory_ == address(0) || router_.code.length == 0 || usdg_.code.length == 0
                || closeRegistry_.code.length == 0 || assetRegistry_.code.length == 0 || accountCapUsdg_ == 0
        ) revert BadKey();
        FACTORY = factory_;
        ROUTER = router_;
        USDG = usdg_;
        USDG_DECIMALS = IERC20Metadata(usdg_).decimals();
        CLOSE_REGISTRY = CloseRegistry(closeRegistry_);
        ASSET_REGISTRY = INestAssetRegistry(assetRegistry_);
        ACCOUNT_CAP_USDG = accountCapUsdg_;
    }

    // ------------------------------------------------------------------ plan management (ECDSA + 24h timelock)

    /// @notice Queue a new contribution and allocation plan. Takes effect after 24 hours so a stolen wallet key cannot redirect buys instantly.
    function queuePlan(NestTypes.Plan calldata plan) external onlyOwner {
        _validatePlan(plan);
        _pendingPlan = plan;
        uint64 readyAt = uint64(block.timestamp) + PLAN_DELAY;
        pendingPlanReadyAt = readyAt;
        emit PlanQueued(plan.contributionUsdg, plan.cadence, plan.assets, plan.weightsBps, plan.driftBps, readyAt);
    }

    function cancelPendingPlan() external onlyOwner {
        if (pendingPlanReadyAt == 0) revert NoPendingPlan();
        delete _pendingPlan;
        pendingPlanReadyAt = 0;
        emit PlanCancelled();
    }

    /// @notice Permissionlessly activate the queued plan once the 24-hour timelock has passed.
    function activatePlan() external {
        if (pendingPlanReadyAt == 0) revert NoPendingPlan();
        if (block.timestamp < pendingPlanReadyAt) revert PlanTimelockActive();
        _activePlan = _pendingPlan;
        delete _pendingPlan;
        pendingPlanReadyAt = 0;
        hasActivePlan = true;
        emit PlanActivated(
            _activePlan.contributionUsdg,
            _activePlan.cadence,
            _activePlan.assets,
            _activePlan.weightsBps,
            _activePlan.driftBps
        );
    }

    // ------------------------------------------------------------------ deposits (ECDSA alone, capped at 5,000 USDG)

    /// @notice Deposit USDG into this personal Nest account. Reverts if total close-valued holdings exceed ACCOUNT_CAP_USDG.
    function depositUsdg(uint256 amount) external onlyOwner nonReentrant {
        if (amount == 0) revert ZeroAmount();
        IERC20(USDG).safeTransferFrom(msg.sender, address(this), amount);
        uint256 value = accountValueUsdg();
        if (value > ACCOUNT_CAP_USDG) revert AboveCap(value, ACCOUNT_CAP_USDG);
        emit UsdgDeposited(msg.sender, amount, value);
    }

    // ------------------------------------------------------------------ two-key withdrawals & 72h escape

    /// @notice Withdraw USDG or any stock token using both keys (ECDSA owner + SHRINCS signature).
    function withdraw(address asset, uint256 amount, address to, uint256 deadline, bytes calldata pqSignature)
        external
        onlyOwner
        nonReentrant
    {
        if (amount == 0) revert ZeroAmount();
        _checkRecipient(to);
        bytes32 params = keccak256(abi.encode(asset, amount));
        uint32 leaf = _spendTwoKey(WITHDRAW, params, to, deadline, pqSignature, true);
        IERC20(asset).safeTransfer(to, amount);
        emit Withdrawn(asset, amount, to, leaf);
    }

    /// @notice After the 72-hour escape delay, anyone may sweep USDG and the given assets strictly to the registered recovery address.
    function finalizeEscape(address[] calldata assets) external nonReentrant {
        address to = _consumeReadyEscape();
        _sweepToken(USDG, to);
        uint256 len = assets.length;
        for (uint256 i; i < len; ++i) {
            address asset = assets[i];
            if (asset != address(0) && asset != USDG) _sweepToken(asset, to);
        }
    }

    // ------------------------------------------------------------------ close router hooks

    function pullForClose(address token, uint256 amount) external onlyRouter nonReentrant {
        if (amount == 0) revert ZeroAmount();
        IERC20(token).safeTransfer(ROUTER, amount);
    }

    function recordCloseSettlement(
        uint32 tradingDay,
        address asset,
        bool isBuy,
        bool isRebalance,
        uint256 spentAmount,
        uint256 receivedAmount,
        uint256 feeUsdg,
        uint256 clearingPrice18
    ) external onlyRouter {
        if (tradingDay > lastExecutedDay[asset]) lastExecutedDay[asset] = tradingDay;
        uint32 wk = NestTypes.weekKey(tradingDay);
        if (wk > lastExecutedWeek[asset]) lastExecutedWeek[asset] = wk;
        emit CloseExecuted(tradingDay, asset, isBuy, isRebalance, spentAmount, receivedAmount, feeUsdg, clearingPrice18);
    }

    function recordSkip(uint32 tradingDay, address asset, uint8 reason) external onlyRouter {
        emit ExecutionSkipped(tradingDay, asset, reason);
    }

    // ------------------------------------------------------------------ views

    function activePlan() external view returns (NestTypes.Plan memory) {
        return _activePlan;
    }

    function pendingPlan() external view returns (NestTypes.Plan memory) {
        return _pendingPlan;
    }

    /// @notice Value of one asset balance in USDG raw units, priced strictly from CloseRegistry (auction close preferred, latest close fallback for cap).
    function assetValueUsdg(address asset) public view returns (uint256) {
        uint256 bal = IERC20(asset).balanceOf(address(this));
        if (bal == 0) return 0;
        CloseRegistry.ClosePrint memory cp = CLOSE_REGISTRY.latestAuctionClose(asset);
        if (cp.price == 0) cp = CLOSE_REGISTRY.latestClose(asset);
        if (cp.price == 0) return 0;
        uint8 baseDec = IERC20Metadata(asset).decimals();
        uint256 quoteScale = 10 ** uint256(USDG_DECIMALS);
        uint256 baseScale = 10 ** uint256(baseDec);
        uint256 val18 = FullMath.mulDiv(bal, cp.price, baseScale);
        return FullMath.mulDiv(val18, quoteScale, 1e18);
    }

    /// @notice Total close-priced value of USDG plus active-plan stock holdings in USDG raw units.
    function accountValueUsdg() public view returns (uint256 total) {
        total = IERC20(USDG).balanceOf(address(this));
        uint256 len = _activePlan.assets.length;
        for (uint256 i; i < len; ++i) {
            total += assetValueUsdg(_activePlan.assets[i]);
        }
    }

    // ------------------------------------------------------------------ internal

    function _sweepToken(address token, address to) private {
        uint256 bal = IERC20(token).balanceOf(address(this));
        if (bal != 0) {
            IERC20(token).safeTransfer(to, bal);
            emit EscapeAssetSwept(token, bal, to);
        }
    }

    function _validatePlan(NestTypes.Plan calldata plan) private view {
        uint256 len = plan.assets.length;
        if (
            plan.contributionUsdg == 0 || (plan.cadence != NestTypes.CADENCE_WEEKLY && plan.cadence != NestTypes.CADENCE_DAILY)
                || len == 0 || len > NestTypes.MAX_ASSETS || plan.weightsBps.length != len
                || plan.driftBps > NestTypes.MAX_DRIFT_BPS
        ) revert BadPlan();

        uint256 weightSum;
        for (uint256 i; i < len; ++i) {
            address asset = plan.assets[i];
            uint16 weight = plan.weightsBps[i];
            if (
                asset == address(0) || asset == USDG || weight == 0
                    || ASSET_REGISTRY.descriptorIdForToken(asset) == bytes32(0)
                    || CLOSE_REGISTRY.auctionOf(asset) == address(0)
            ) revert BadPlan();
            for (uint256 j; j < i; ++j) {
                if (plan.assets[j] == asset) revert BadPlan();
            }
            weightSum += weight;
        }
        if (weightSum != NestTypes.BPS_DENOM) revert BadPlan();
    }
}
