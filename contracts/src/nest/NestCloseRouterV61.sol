// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {BellClosingAuction} from "../auction/BellClosingAuction.sol";
import {CloseRegistry} from "../auction/CloseRegistry.sol";
import {NestAccount} from "./NestAccount.sol";
import {NestTypes} from "./NestTypes.sol";

interface INestFactoryView {
    function isNest(address account) external view returns (bool);
}

/// @title NestCloseRouter
/// @notice Immutable, ownerless, zero-resting-balance aggregator routing Nest accounts into BELL's official closing auction.
/// @dev Never nets buys against sells off-auction; submits at most one aggregated BUY and one aggregated SELL order per asset
///      inside BellClosingAuction's OPEN window. On FALLBACK_TWAP, HALTED, or NO_CLOSE, refunds 100% with zero fee.
///      Charges FEE_BPS (5 bps) in USDG solely on executed SOURCE_AUCTION filled notional.
contract NestCloseRouterV61 {
    using SafeERC20 for IERC20;

    struct Share {
        address account;
        uint256 grossAmount; // buy: gross USDG pulled (order + maxFee); sell: base raw units pulled
        bool isRebalance;
    }

    struct Batch {
        uint32 tradingDay;
        bool hasBuy;
        bool hasSell;
        uint32 buyOrderId;
        uint32 sellOrderId;
        uint256 totalBuyGross;
        uint256 totalBuyOrder;
        uint256 totalBuyMaxFee;
        uint256 totalSellBase;
        bool submitted;
        bool distributed;
    }

    struct LegPlan {
        bool eligible;
        bool isBuy;
        bool isRebalance;
        uint256 amount; // gross USDG for buy; base raw units for sell
        uint8 skipReason;
    }

    error BadConfig();
    error UnknownAsset();
    error AuctionNotOpen();
    error BatchAlreadySubmitted();
    error BatchNotSubmitted();
    error BatchAlreadyDistributed();
    error AuctionNotFinalized();
    error DuplicateAccount();
    error NotNestAccount();
    error Reentrant();

    event BatchSubmitted(
        address indexed asset,
        uint64 indexed cycleId,
        uint32 indexed tradingDay,
        bool hasBuy,
        uint32 buyOrderId,
        uint256 totalBuyOrderUsdg,
        bool hasSell,
        uint32 sellOrderId,
        uint256 totalSellBase
    );
    event BatchDistributed(
        address indexed asset,
        uint64 indexed cycleId,
        uint32 indexed tradingDay,
        uint8 closeSource,
        uint256 closePrice18,
        uint256 feeUsdg
    );

    uint16 public constant FEE_BPS = 5;

    /// @notice Only the keeper may submit until this long before the close; after that anyone may, so a stopped keeper cannot stop Nest.
    uint64 public constant OPEN_TO_ALL_BEFORE_CLOSE = 180;
    address public immutable KEEPER;

    error EmptyBatch();
    error KeeperOnly();

    address public immutable FACTORY;
    address public immutable USDG;
    uint8 public immutable USDG_DECIMALS;
    CloseRegistry public immutable CLOSE_REGISTRY;
    address public immutable FEE_RECIPIENT;

    mapping(address asset => mapping(uint64 cycleId => Batch)) public batches;
    mapping(address asset => mapping(uint64 cycleId => Share[])) private _buyShares;
    mapping(address asset => mapping(uint64 cycleId => Share[])) private _sellShares;
    mapping(address asset => mapping(uint64 cycleId => mapping(address account => bool))) private _seenInCycle;

    // Order-independent intra-day portfolio snapshot adjustments across multi-asset submissions
    mapping(address account => mapping(uint32 day => mapping(address asset => uint256))) public inFlightSellBase;
    mapping(address account => mapping(uint32 day => mapping(address asset => uint256))) public inFlightBuyGross;
    mapping(address account => mapping(uint32 day => uint256)) public inFlightTotalBuyGross;

    uint256 private _lock = 1;

    /// @dev Running totals of one split: (base, refund, fee) for buys and (quote, base refund, fee) for sells.
    struct Split {
        uint256 a;
        uint256 b;
        uint256 c;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address factory_, address usdg_, address closeRegistry_, address feeRecipient_, address keeper_) {
        if (
            factory_ == address(0) || usdg_.code.length == 0 || closeRegistry_.code.length == 0
                || feeRecipient_ == address(0) || keeper_ == address(0)
        ) revert BadConfig();
        FACTORY = factory_;
        USDG = usdg_;
        USDG_DECIMALS = IERC20Metadata(usdg_).decimals();
        CLOSE_REGISTRY = CloseRegistry(closeRegistry_);
        FEE_RECIPIENT = feeRecipient_;
        KEEPER = keeper_;
    }

    // ------------------------------------------------------------------ submit inside OPEN window

    /// @notice Aggregate all due buys and drift-rebalance sells for `asset` across `accounts` and submit to BellClosingAuction.
    function submitBatch(address asset, address[] calldata accounts, uint160 buyLimitX96, uint160 sellLimitX96)
        external
        nonReentrant
    {
        address auctionAddr = CLOSE_REGISTRY.auctionOf(asset);
        if (auctionAddr == address(0)) revert UnknownAsset();
        BellClosingAuction auction = BellClosingAuction(auctionAddr);
        if (auction.currentStage() != uint8(BellClosingAuction.Stage.OPEN)) revert AuctionNotOpen();
        if (accounts.length == 0) revert EmptyBatch();
        // A batch is one per cycle, so whoever submits first decides who is in it.
        if (msg.sender != KEEPER && block.timestamp + OPEN_TO_ALL_BEFORE_CLOSE < auction.closeTime()) revert KeeperOnly();

        uint64 cycleId = auction.cycleId();
        Batch storage b = batches[asset][cycleId];
        if (b.submitted) revert BatchAlreadySubmitted();

        uint32 tradingDay = auction.cycleTradingDay(cycleId);
        b.tradingDay = tradingDay;
        b.submitted = true;

        uint256 totalBuyGross;
        uint256 totalSellBase;

        for (uint256 i; i < accounts.length; ++i) {
            address acctAddr = accounts[i];
            if (!INestFactoryView(FACTORY).isNest(acctAddr)) revert NotNestAccount();
            if (_seenInCycle[asset][cycleId][acctAddr]) revert DuplicateAccount();
            _seenInCycle[asset][cycleId][acctAddr] = true;

            NestAccount acct = NestAccount(acctAddr);
            LegPlan memory leg = _computeLeg(acct, asset, tradingDay);
            if (!leg.eligible) {
                if (leg.skipReason != 0) acct.recordSkip(tradingDay, asset, leg.skipReason);
                continue;
            }
            if (leg.isBuy && leg.amount != 0) {
                acct.pullForClose(USDG, leg.amount);
                _buyShares[asset][cycleId].push(Share(acctAddr, leg.amount, leg.isRebalance));
                inFlightBuyGross[acctAddr][tradingDay][asset] += leg.amount;
                inFlightTotalBuyGross[acctAddr][tradingDay] += leg.amount;
                totalBuyGross += leg.amount;
            } else if (!leg.isBuy && leg.amount != 0) {
                acct.pullForClose(asset, leg.amount);
                _sellShares[asset][cycleId].push(Share(acctAddr, leg.amount, leg.isRebalance));
                inFlightSellBase[acctAddr][tradingDay][asset] += leg.amount;
                totalSellBase += leg.amount;
            }
        }

        // Submit aggregated BUY order if above auction minimum; otherwise immediately refund pulled USDG
        if (totalBuyGross != 0) {
            uint256 maxFee = FullMath.mulDiv(totalBuyGross, FEE_BPS, NestTypes.BPS_DENOM);
            uint256 orderUsdg = totalBuyGross - maxFee;
            if (orderUsdg >= auction.MIN_ORDER_SIZE_QUOTE() && orderUsdg <= type(uint128).max) {
                IERC20(USDG).forceApprove(auctionAddr, orderUsdg);
                uint32 buyId = auction.submitOrder(true, uint128(orderUsdg), buyLimitX96);
                IERC20(USDG).forceApprove(auctionAddr, 0);
                b.hasBuy = true;
                b.buyOrderId = buyId;
                b.totalBuyGross = totalBuyGross;
                b.totalBuyOrder = orderUsdg;
                b.totalBuyMaxFee = maxFee;
            } else {
                _refundImmediateBuy(asset, cycleId, tradingDay);
            }
        }

        // Submit aggregated SELL order if above auction minimum; otherwise immediately refund pulled base
        if (totalSellBase != 0) {
            if (totalSellBase >= auction.MIN_ORDER_SIZE_BASE() && totalSellBase <= type(uint128).max) {
                IERC20(asset).forceApprove(auctionAddr, totalSellBase);
                uint32 sellId = auction.submitOrder(false, uint128(totalSellBase), sellLimitX96);
                IERC20(asset).forceApprove(auctionAddr, 0);
                b.hasSell = true;
                b.sellOrderId = sellId;
                b.totalSellBase = totalSellBase;
            } else {
                _refundImmediateSell(asset, cycleId, tradingDay);
            }
        }

        emit BatchSubmitted(
            asset, cycleId, tradingDay, b.hasBuy, b.buyOrderId, b.totalBuyOrder, b.hasSell, b.sellOrderId, b.totalSellBase
        );
    }

    // ------------------------------------------------------------------ distribute after close settlement

    /// @notice Permissionlessly claim fills/refunds from BellClosingAuction and return everything pro-rata to each NestAccount.
    function distributeBatch(address asset, uint64 cycleId) external nonReentrant {
        Batch storage b = batches[asset][cycleId];
        if (!b.submitted) revert BatchNotSubmitted();
        if (b.distributed) revert BatchAlreadyDistributed();

        address auctionAddr = CLOSE_REGISTRY.auctionOf(asset);
        BellClosingAuction auction = BellClosingAuction(auctionAddr);
        (,,,,, bool finalized) = auction.cycleSummary(cycleId);
        if (!finalized) revert AuctionNotFinalized();

        b.distributed = true;

        // Claim from auction if not already permissionlessly claimed by someone else
        if (b.hasBuy && !auction.order(b.buyOrderId).claimed) {
            auction.claimUnfilled(cycleId, b.buyOrderId);
        }
        if (b.hasSell && !auction.order(b.sellOrderId).claimed) {
            auction.claimUnfilled(cycleId, b.sellOrderId);
        }

        CloseRegistry.ClosePrint memory cp = CLOSE_REGISTRY.closeOn(asset, b.tradingDay);
        uint256 totalFeeUsdg;

        if (cp.source != CLOSE_REGISTRY.SOURCE_AUCTION()) {
            uint8 skipReason = cp.source == CLOSE_REGISTRY.SOURCE_HALTED()
                ? NestTypes.REASON_HALTED_CLOSE
                : (
                    cp.source == CLOSE_REGISTRY.SOURCE_FALLBACK_TWAP()
                        ? NestTypes.REASON_FALLBACK_CLOSE
                        : NestTypes.REASON_NO_CLOSE
                );
            if (b.hasBuy) _refundAllBuy(asset, cycleId, b.tradingDay, skipReason);
            if (b.hasSell) _refundAllSell(asset, cycleId, b.tradingDay, skipReason);
            emit BatchDistributed(asset, cycleId, b.tradingDay, cp.source, cp.price, 0);
            return;
        }

        if (b.hasBuy) {
            totalFeeUsdg += _distributeBuyAuction(asset, cycleId, b, auction, cp.price);
        }
        if (b.hasSell) {
            totalFeeUsdg += _distributeSellAuction(asset, cycleId, b, auction, cp.price);
        }

        emit BatchDistributed(asset, cycleId, b.tradingDay, cp.source, cp.price, totalFeeUsdg);
    }

    // ------------------------------------------------------------------ views

    function buyShareCount(address asset, uint64 cycleId) external view returns (uint256) {
        return _buyShares[asset][cycleId].length;
    }

    function buyShareAt(address asset, uint64 cycleId, uint256 index) external view returns (Share memory) {
        return _buyShares[asset][cycleId][index];
    }

    function sellShareCount(address asset, uint64 cycleId) external view returns (uint256) {
        return _sellShares[asset][cycleId].length;
    }

    function sellShareAt(address asset, uint64 cycleId, uint256 index) external view returns (Share memory) {
        return _sellShares[asset][cycleId][index];
    }

    // ------------------------------------------------------------------ internal leg math

    function _computeLeg(NestAccount acct, address targetAsset, uint32 tradingDay)
        private
        view
        returns (LegPlan memory leg)
    {
        if (!acct.hasActivePlan()) return leg;
        NestTypes.Plan memory plan = acct.activePlan();

        // Cadence check per asset
        if (plan.cadence == NestTypes.CADENCE_WEEKLY) {
            if (acct.lastExecutedWeek(targetAsset) >= NestTypes.weekKey(tradingDay)) return leg;
        } else {
            if (acct.lastExecutedDay(targetAsset) >= tradingDay) return leg;
        }

        // Locate targetAsset in plan
        uint256 idx = type(uint256).max;
        for (uint256 i; i < plan.assets.length; ++i) {
            if (plan.assets[i] == targetAsset) {
                idx = i;
                break;
            }
        }
        if (idx == type(uint256).max) return leg;

        // Check available USDG including already pulled intra-day buy legs for full scheduled contribution
        uint256 usdgNow = IERC20(USDG).balanceOf(address(acct));
        uint256 alreadyPulledUsdg = inFlightTotalBuyGross[address(acct)][tradingDay];
        uint256 preWindowUsdg = usdgNow + alreadyPulledUsdg;
        if (preWindowUsdg < plan.contributionUsdg) {
            leg.skipReason = NestTypes.REASON_LOW_BALANCE;
            return leg;
        }

        // Evaluate portfolio close values and drift (order-independent using inFlightSellBase)
        (bool drifted, uint256 totalPortUsdg, uint256 targetAssetValUsdg, uint256 targetPrice18, bool missingPrice) =
            _evaluatePortfolio(address(acct), plan, idx, tradingDay);

        if (drifted && !missingPrice && targetPrice18 != 0) {
            uint256 totalAfterContrib = totalPortUsdg + plan.contributionUsdg;
            uint256 desiredValUsdg = FullMath.mulDiv(totalAfterContrib, plan.weightsBps[idx], NestTypes.BPS_DENOM);
            if (desiredValUsdg > targetAssetValUsdg) {
                uint256 buyUsdg = desiredValUsdg - targetAssetValUsdg;
                // Cap buy at available USDG in the Nest so a concurrent rebalance sell never causes a revert
                if (buyUsdg > usdgNow) buyUsdg = usdgNow;
                if (buyUsdg == 0) {
                    leg.skipReason = NestTypes.REASON_LOW_BALANCE;
                    return leg;
                }
                return LegPlan({eligible: true, isBuy: true, isRebalance: true, amount: buyUsdg, skipReason: 0});
            } else if (targetAssetValUsdg > desiredValUsdg) {
                uint256 sellUsdg = targetAssetValUsdg - desiredValUsdg;
                uint256 sellBase = _usdgToBase(targetAsset, sellUsdg, targetPrice18);
                uint256 balNow = IERC20(targetAsset).balanceOf(address(acct));
                if (sellBase > balNow) sellBase = balNow;
                if (sellBase == 0) return leg;
                return LegPlan({eligible: true, isBuy: false, isRebalance: true, amount: sellBase, skipReason: 0});
            }
            return leg;
        }

        // Standard contribution buy according to target weight
        uint256 standardBuy = FullMath.mulDiv(plan.contributionUsdg, plan.weightsBps[idx], NestTypes.BPS_DENOM);
        if (standardBuy > usdgNow) {
            leg.skipReason = NestTypes.REASON_LOW_BALANCE;
            return leg;
        }
        return LegPlan({eligible: true, isBuy: true, isRebalance: false, amount: standardBuy, skipReason: 0});
    }

    function _evaluatePortfolio(address acct, NestTypes.Plan memory plan, uint256 targetIdx, uint32 tradingDay)
        private
        view
        returns (bool drifted, uint256 totalPortUsdg, uint256 targetAssetValUsdg, uint256 targetPrice18, bool missingPrice)
    {
        uint256 len = plan.assets.length;
        uint256[] memory vals = new uint256[](len);

        for (uint256 i; i < len; ++i) {
            address a = plan.assets[i];
            uint256 bal = IERC20(a).balanceOf(acct) + inFlightSellBase[acct][tradingDay][a];
            CloseRegistry.ClosePrint memory cp = CLOSE_REGISTRY.latestAuctionClose(a);
            if (i == targetIdx) targetPrice18 = cp.price;
            if (bal != 0) {
                if (cp.price == 0) {
                    missingPrice = true;
                } else {
                    vals[i] = _baseToUsdg(a, bal, cp.price);
                    totalPortUsdg += vals[i];
                }
            }
        }

        targetAssetValUsdg = vals[targetIdx];
        if (plan.driftBps == 0 || totalPortUsdg == 0 || missingPrice) return (false, totalPortUsdg, targetAssetValUsdg, targetPrice18, missingPrice);

        for (uint256 i; i < len; ++i) {
            uint256 currentWeightBps = FullMath.mulDiv(vals[i], NestTypes.BPS_DENOM, totalPortUsdg);
            uint256 targetW = plan.weightsBps[i];
            uint256 diff = currentWeightBps >= targetW ? currentWeightBps - targetW : targetW - currentWeightBps;
            if (diff > plan.driftBps) {
                drifted = true;
                break;
            }
        }
    }

    function _baseToUsdg(address asset, uint256 baseAmount, uint256 price18) private view returns (uint256) {
        uint8 baseDec = IERC20Metadata(asset).decimals();
        uint256 val18 = FullMath.mulDiv(baseAmount, price18, 10 ** uint256(baseDec));
        return FullMath.mulDiv(val18, 10 ** uint256(USDG_DECIMALS), 1e18);
    }

    function _usdgToBase(address asset, uint256 usdgAmount, uint256 price18) private view returns (uint256) {
        uint8 baseDec = IERC20Metadata(asset).decimals();
        uint256 val18 = FullMath.mulDiv(usdgAmount, 1e18, 10 ** uint256(USDG_DECIMALS));
        return FullMath.mulDiv(val18, 10 ** uint256(baseDec), price18);
    }

    // ------------------------------------------------------------------ internal settlement & refunds

    function _distributeBuyAuction(
        address asset,
        uint64 cycleId,
        Batch storage b,
        BellClosingAuction auction,
        uint256 clearingPrice18
    ) private returns (uint256 actualFeeUsdg) {
        (uint128 baseFill,, uint128 quoteRefund) = auction.allocation(cycleId, b.buyOrderId);
        Share[] storage shares = _buyShares[asset][cycleId];
        uint256 len = shares.length;

        if (baseFill == 0) {
            _refundAllBuy(asset, cycleId, b.tradingDay, NestTypes.REASON_UNFILLED);
            return 0;
        }

        uint256 filledOrderUsdg = b.totalBuyOrder - uint256(quoteRefund);
        actualFeeUsdg = FullMath.mulDiv(b.totalBuyMaxFee, filledOrderUsdg, b.totalBuyOrder);
        uint256 totalUsdgRefund = uint256(quoteRefund) + (b.totalBuyMaxFee - actualFeeUsdg);

        if (actualFeeUsdg != 0) IERC20(USDG).safeTransfer(FEE_RECIPIENT, actualFeeUsdg);

        Split memory done;
        uint256 cum;

        for (uint256 i; i < len; ++i) {
            Share memory s = shares[i];
            cum += s.grossAmount;
            uint256 shareBase = FullMath.mulDiv(uint256(baseFill), cum, b.totalBuyGross) - done.a;
            uint256 shareRefund = FullMath.mulDiv(totalUsdgRefund, cum, b.totalBuyGross) - done.b;
            uint256 shareFee = FullMath.mulDiv(actualFeeUsdg, cum, b.totalBuyGross) - done.c;

            done.a += shareBase;
            done.b += shareRefund;
            done.c += shareFee;

            if (shareBase != 0) IERC20(asset).safeTransfer(s.account, shareBase);
            if (shareRefund != 0) IERC20(USDG).safeTransfer(s.account, shareRefund);

            uint256 spentUsdg = s.grossAmount - shareRefund;
            NestAccount(s.account).recordCloseSettlement(
                b.tradingDay, asset, true, s.isRebalance, spentUsdg, shareBase, shareFee, clearingPrice18
            );
        }
    }

    function _distributeSellAuction(
        address asset,
        uint64 cycleId,
        Batch storage b,
        BellClosingAuction auction,
        uint256 clearingPrice18
    ) private returns (uint256 sellFeeUsdg) {
        (uint128 baseFill, uint128 quotePayout,) = auction.allocation(cycleId, b.sellOrderId);
        Share[] storage shares = _sellShares[asset][cycleId];
        uint256 len = shares.length;

        if (quotePayout == 0 || baseFill == 0) {
            _refundAllSell(asset, cycleId, b.tradingDay, NestTypes.REASON_UNFILLED);
            return 0;
        }

        uint256 totalBaseRefund = b.totalSellBase - uint256(baseFill);
        sellFeeUsdg = FullMath.mulDiv(uint256(quotePayout), FEE_BPS, NestTypes.BPS_DENOM);
        uint256 netQuotePayout = uint256(quotePayout) - sellFeeUsdg;

        if (sellFeeUsdg != 0) IERC20(USDG).safeTransfer(FEE_RECIPIENT, sellFeeUsdg);

        Split memory done;
        uint256 cum;

        for (uint256 i; i < len; ++i) {
            Share memory s = shares[i];
            cum += s.grossAmount;
            uint256 shareQuote = FullMath.mulDiv(netQuotePayout, cum, b.totalSellBase) - done.a;
            uint256 shareBaseRefund = FullMath.mulDiv(totalBaseRefund, cum, b.totalSellBase) - done.b;
            uint256 shareFee = FullMath.mulDiv(sellFeeUsdg, cum, b.totalSellBase) - done.c;

            done.a += shareQuote;
            done.b += shareBaseRefund;
            done.c += shareFee;

            if (shareQuote != 0) IERC20(USDG).safeTransfer(s.account, shareQuote);
            if (shareBaseRefund != 0) IERC20(asset).safeTransfer(s.account, shareBaseRefund);

            uint256 soldBase = s.grossAmount - shareBaseRefund;
            NestAccount(s.account).recordCloseSettlement(
                b.tradingDay, asset, false, s.isRebalance, soldBase, shareQuote, shareFee, clearingPrice18
            );
        }
    }

    function _refundAllBuy(address asset, uint64 cycleId, uint32 tradingDay, uint8 reason) private {
        Share[] storage shares = _buyShares[asset][cycleId];
        for (uint256 i; i < shares.length; ++i) {
            Share memory s = shares[i];
            IERC20(USDG).safeTransfer(s.account, s.grossAmount);
            NestAccount(s.account).recordSkip(tradingDay, asset, reason);
        }
    }

    function _refundAllSell(address asset, uint64 cycleId, uint32 tradingDay, uint8 reason) private {
        Share[] storage shares = _sellShares[asset][cycleId];
        for (uint256 i; i < shares.length; ++i) {
            Share memory s = shares[i];
            IERC20(asset).safeTransfer(s.account, s.grossAmount);
            NestAccount(s.account).recordSkip(tradingDay, asset, reason);
        }
    }

    function _refundImmediateBuy(address asset, uint64 cycleId, uint32 tradingDay) private {
        Share[] storage shares = _buyShares[asset][cycleId];
        for (uint256 i; i < shares.length; ++i) {
            Share memory s = shares[i];
            inFlightBuyGross[s.account][tradingDay][asset] -= s.grossAmount;
            inFlightTotalBuyGross[s.account][tradingDay] -= s.grossAmount;
            IERC20(USDG).safeTransfer(s.account, s.grossAmount);
            NestAccount(s.account).recordSkip(tradingDay, asset, NestTypes.REASON_BELOW_MIN_ORDER);
        }
        delete _buyShares[asset][cycleId];
    }

    function _refundImmediateSell(address asset, uint64 cycleId, uint32 tradingDay) private {
        Share[] storage shares = _sellShares[asset][cycleId];
        for (uint256 i; i < shares.length; ++i) {
            Share memory s = shares[i];
            inFlightSellBase[s.account][tradingDay][asset] -= s.grossAmount;
            IERC20(asset).safeTransfer(s.account, s.grossAmount);
            NestAccount(s.account).recordSkip(tradingDay, asset, NestTypes.REASON_BELOW_MIN_ORDER);
        }
        delete _sellShares[asset][cycleId];
    }
}
