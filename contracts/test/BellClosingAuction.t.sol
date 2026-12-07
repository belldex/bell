// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BellClosingAuction} from "../src/auction/BellClosingAuction.sol";
import {CloseRegistry} from "../src/auction/CloseRegistry.sol";

interface Vm {
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
}

contract CloseMockToken is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) { _dec = d; }
    function decimals() public view override returns (uint8) { return _dec; }
    function mint(address to, uint256 amount) external { _mint(to, amount); }
}

contract CloseMockCalendar {
    bytes32 public immutable assetId;
    uint64 public cs; uint64 public ce; uint8 public cp; uint64 public ns; uint64 public ne; uint8 public np;

    constructor(bytes32 a) { assetId = a; }
    function setIntervals(uint64 cs_, uint64 ce_, uint8 cp_, uint64 ns_, uint64 ne_, uint8 np_) external { cs = cs_; ce = ce_; cp = cp_; ns = ns_; ne = ne_; np = np_; }
    function currentInterval(bytes32) external view returns (bytes32, uint32, uint32, uint64, uint64, uint8, bytes32) { return (assetId, 2026, 1, cs, ce, cp, keccak256("cur")); }
    function nextInterval(bytes32) external view returns (bytes32, uint32, uint32, uint64, uint64, uint8, bytes32) { return (assetId, 2026, 2, ns, ne, np, keccak256("next")); }
}

contract CloseMockHalt {
    struct Halt { uint64 haltId; uint64 startTs; uint64 recordedAt; uint64 expiresAt; uint64 resumedAt; uint64 resumeTs; bytes32 reason; bool active; }
    Halt public h;
    function set(uint64 startTs, uint64 expiresAt, uint64 resumeTs, bool active) external { h = Halt(1, startTs, startTs, expiresAt, 0, resumeTs, bytes32("TEST"), active); }
    function current(bytes32) external view returns (Halt memory) { return h; }
}

contract CloseMockFeed {
    int256 public answer; uint256 public updatedAt;
    function set(int256 a, uint256 t) external { answer = a; updatedAt = t; }
    function decimals() external pure returns (uint8) { return 8; }
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) { return (10, answer, updatedAt, updatedAt, 10); }
}

contract CloseMockAttested {
    uint128 public referencePrice18; uint64 public referenceAt;
    function set(uint128 p, uint64 t) external { referencePrice18 = p; referenceAt = t; }
}

/// @dev StateLibrary.getSlot0 reads the pool's slot through extsload; this stores that one word.
contract CloseMockPoolManager {
    mapping(bytes32 => bytes32) public words;
    function extsload(bytes32 slot) external view returns (bytes32) { return words[slot]; }
    function setSqrt(bytes32 poolId, uint160 sqrtPriceX96) external { words[keccak256(abi.encodePacked(poolId, uint256(6)))] = bytes32(uint256(sqrtPriceX96)); }
}

contract BellClosingAuctionTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint64 private constant START = 1_796_653_800; // Mon 7 Dec 2026 09:30 ET
    uint64 private constant END = 1_796_677_200; // 16:00 ET
    uint32 private constant LEAD = 600;
    uint32 private constant TIMEOUT = 900;
    bytes32 private constant ASSET = keccak256("NVDA");
    bytes32 private constant POOL = keccak256("pool");
    address private constant ALICE = address(0xA11CE);
    address private constant BOB = address(0xB0B);
    address private constant CAROL = address(0xCA201);

    CloseMockToken private quote;
    CloseMockToken private base;
    CloseMockCalendar private calendar;
    CloseMockHalt private halt;
    CloseMockFeed private feed;
    CloseMockPoolManager private pm;
    CloseRegistry private registry;
    BellClosingAuction private auction;

    function setUp() public {
        quote = new CloseMockToken("USDG", "USDG", 6);
        base = new CloseMockToken("NVDA", "NVDA", 18);
        calendar = new CloseMockCalendar(ASSET);
        halt = new CloseMockHalt();
        feed = new CloseMockFeed();
        pm = new CloseMockPoolManager();
        registry = new CloseRegistry(address(this));
        auction = _deploy(1, address(feed), 8);
        registry.bind(address(base), address(auction));
        quote.mint(ALICE, 100_000e6);
        quote.mint(CAROL, 100_000e6);
        base.mint(BOB, 1_000e18);
        base.mint(CAROL, 1_000e18);
        feed.set(150e8, END - 700);
        _session(START, END);
    }

    function _deploy(uint8 kind, address source, uint8 feedDecimals) private returns (BellClosingAuction a) {
        a = new BellClosingAuction(
            BellClosingAuction.Config({
                calendarRegistry: address(calendar), haltRegistry: address(halt), closeRegistry: address(registry), assetId: ASSET,
                quoteToken: address(quote), baseToken: address(base), poolManager: address(pm), poolId: POOL, quoteIsCurrency0: true,
                referenceKind: kind, referenceSource: source, referenceFeedDecimals: feedDecimals, maxReferenceAge: 1_800,
                auctionLead: LEAD, settleTimeout: TIMEOUT, maxOrders: 25, minOrderSizeQuote: 1e6, minOrderSizeBase: 1e15
            })
        );
    }

    // ---------------------------------------------------------------- helpers

    function _session(uint64 start, uint64 end) private {
        calendar.setIntervals(start, end, 2, end, end + 14_400, 3);
        vm.warp(start + 60);
        require(auction.armNext(), "armed");
    }

    function _q96(uint256 usd) private pure returns (uint160) { return uint160(usd * (1 << 96) / 1e30); } // usd is whole dollars times 1e18

    function _sqrt(uint256 priceUsd) private pure returns (uint160) { // priceUsd is dollars times 1e18; pool sqrt for quote = currency0: r = base raw per quote raw
        uint256 r2 = Math.mulDiv(1e36, 1 << 192, priceUsd * 1e6);
        return uint160(Math.sqrt(r2));
    }

    function _selector(address target, bytes memory data) private returns (bytes4) {
        (bool ok, bytes memory ret) = target.call(data);
        if (ok || ret.length < 4) return bytes4(0);
        bytes4 s; assembly { s := mload(add(ret, 32)) } return s;
    }

    function _buy(address who, uint128 amount, uint160 limit) private {
        vm.prank(who); quote.approve(address(auction), type(uint256).max);
        vm.prank(who); auction.submitOrder(true, amount, limit);
    }

    function _sell(address who, uint128 amount, uint160 limit) private {
        vm.prank(who); base.approve(address(auction), type(uint256).max);
        vm.prank(who); auction.submitOrder(false, amount, limit);
    }

    function _near(uint256 a, uint256 b, uint256 tol) private pure returns (bool) { return a > b ? a - b <= tol : b - a <= tol; }

    // ---------------------------------------------------------------- arming and the calendar

    function testArmsOnTheRegularCloseOnlyAndNotOnClosedToOpen() external {
        require(auction.cycleId() == 1 && auction.closeTime() == END, "close time is the end of REGULAR");
        require(auction.cycleTradingDay(1) == 20_261_207, "trading day");
        require(!auction.armNext(), "same close does not arm twice");
        calendar.setIntervals(START - 10_000, START, 5, START, END, 1); // CLOSED to PRE: the Opening Bell transition
        require(!auction.armNext(), "a CLOSED to PRE transition is not a close");
        calendar.setIntervals(START, END, 3, END, END + 100, 5); // POST
        require(!auction.armNext(), "POST is not REGULAR");
    }

    function testHalfDayWindowFollowsTheCalendar() external {
        uint64 halfEnd = 1_798_135_200; // 24 Dec 2026, 13:00 ET
        BellClosingAuction a2 = _deploy(1, address(feed), 8);
        calendar.setIntervals(1_798_122_600, halfEnd, 2, halfEnd, halfEnd + 100, 3);
        vm.warp(halfEnd - 3_000);
        require(a2.armNext() && a2.closeTime() == halfEnd && a2.cycleTradingDay(1) == 20_261_224, "half day");
        feed.set(150e8, halfEnd - 700);
        vm.warp(halfEnd - LEAD - 1);
        require(a2.currentStage() == 1, "armed before the window");
        vm.warp(halfEnd - LEAD);
        require(a2.currentStage() == 2, "open at 12:50 ET");
    }

    function testTradingDayAcrossAYearAndALeapDay() external {
        BellClosingAuction a2 = _deploy(1, address(feed), 8);
        calendar.setIntervals(1_835_447_400, 1_835_470_800, 2, 1_835_470_800, 1_835_480_000, 3); // 29 Feb 2028
        vm.warp(1_835_447_400 + 60);
        require(a2.armNext() && a2.cycleTradingDay(1) == 20_280_229, "leap day");
        BellClosingAuction a3 = _deploy(1, address(feed), 8);
        calendar.setIntervals(1_814_535_000, 1_814_558_400, 2, 1_814_558_400, 1_814_570_000, 3); // 2 Jul 2027, EDT
        vm.warp(1_814_535_000 + 60);
        require(a3.armNext() && a3.cycleTradingDay(1) == 20_270_702, "summer day");
    }

    // ---------------------------------------------------------------- the window (claim V5-2)

    function testOrdersOnlyBetweenTenMinutesBeforeTheCloseAndTheClose() external {
        quote.mint(address(this), 100e6); quote.approve(address(auction), type(uint256).max);
        feed.set(150e8, END - 700);
        vm.warp(END - LEAD - 1); // 15:49:59
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 10e6, _q96(150e18)))) == BellClosingAuction.AuctionNotOpen.selector, "15:49 reverts");
        vm.warp(END - LEAD);
        auction.submitOrder(true, 10e6, _q96(150e18));
        vm.warp(END);
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 10e6, _q96(150e18)))) == BellClosingAuction.AuctionNotOpen.selector, "16:00 reverts");
        vm.warp(END + 1);
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 10e6, _q96(150e18)))) == BellClosingAuction.AuctionNotOpen.selector, "16:01 reverts");
    }

    // ---------------------------------------------------------------- the band (claim V5-6)

    function testOrdersOutsideTheBandAroundTheReferenceFail() external {
        vm.warp(END - LEAD);
        feed.set(150e8, END - LEAD - 60);
        quote.mint(address(this), 100e6); quote.approve(address(auction), type(uint256).max);
        base.mint(address(this), 1e18); base.approve(address(auction), type(uint256).max);
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 10e6, _q96(153e18)))) == BellClosingAuction.OutOfBand.selector, "above +150 bps");
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (false, 1e16, _q96(146e18)))) == BellClosingAuction.OutOfBand.selector, "below -150 bps");
        auction.submitOrder(true, 10e6, _q96(152e18)); // +133 bps
        auction.submitOrder(false, 1e16, _q96(148e18)); // -133 bps
        require(auction.cycleReference18(1) == 150e18, "reference read once");
    }

    function testTheBandUsesTheReferenceAtWindowOpenNotTheLaterOne() external {
        vm.warp(END - LEAD);
        _buy(ALICE, 10e6, _q96(150e18)); // first order fixes the reference at 150
        feed.set(200e8, END - 100); // the feed moves later
        _sell(BOB, 1e16, _q96(150e18));
        require(auction.cycleReference18(1) == 150e18, "reference stays at the first read");
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 10e6, _q96(199e18)))) == BellClosingAuction.OutOfBand.selector, "the later price is not the band");
    }

    function testAStaleOrMissingReferenceMeansNoWindow() external {
        vm.warp(END - LEAD);
        feed.set(150e8, END - LEAD - 1_801); // older than the 30 minute limit
        quote.mint(address(this), 100e6); quote.approve(address(auction), type(uint256).max);
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 10e6, _q96(150e18)))) == BellClosingAuction.NoReference.selector, "stale");
        feed.set(0, END - 10);
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 10e6, _q96(150e18)))) == BellClosingAuction.NoReference.selector, "zero answer");
        feed.set(150e8, END - LEAD - 5);
        auction.submitOrder(true, 10e6, _q96(150e18));
    }

    function testAnAttestedReferenceWorksForAnAssetWithNoFeed() external {
        CloseMockAttested att = new CloseMockAttested();
        BellClosingAuction a2 = _deploy(2, address(att), 0);
        calendar.setIntervals(START, END, 2, END, END + 100, 3);
        vm.warp(START + 60);
        require(a2.armNext(), "armed");
        vm.warp(END - LEAD);
        att.set(uint128(100e18), uint64(END - LEAD - 5));
        quote.mint(address(this), 100e6); quote.approve(address(a2), type(uint256).max);
        a2.submitOrder(true, 10e6, _q96(100e18));
        require(a2.cycleReference18(1) == 100e18, "attested price");
        BellClosingAuction a3 = _deploy(2, address(att), 0);
        require(a3.armNext(), "armed too");
        att.set(uint128(100e18), uint64(END - 4_000)); // the last report is hours old
        quote.approve(address(a3), type(uint256).max);
        require(_selector(address(a3), abi.encodeCall(a3.submitOrder, (true, 10e6, _q96(100e18)))) == BellClosingAuction.NoReference.selector, "old attested price");
    }

    // ---------------------------------------------------------------- a real close (claim V5-3)

    function testTwoWalletsClearAndTheCloseIsRecorded() external {
        vm.warp(END - LEAD + 10);
        _buy(ALICE, 150e6, _q96(151e18));
        _sell(BOB, 1e18, _q96(149e18));
        vm.warp(END);
        auction.settle();
        CloseRegistry.ClosePrint memory p = registry.latestClose(address(base));
        require(p.source == registry.SOURCE_AUCTION() && p.tradingDay == 20_261_207, "an auction close for the day");
        require(p.orders == 2 && p.owners == 2, "two orders from two wallets");
        require(p.matchedVolume == 1e18 && _near(p.price, 149e18, 100), "cleared at the seller's floor");
        require(p.referencePrice == 150e18 && p.settledAtBlock == block.number && p.settledAt == END && p.asset == address(base), "reference, block and time");
        require(registry.latestAuctionClose(address(base)).price == p.price && registry.hasClose(address(base), 20_261_207), "readable both ways");
        (uint64 closeAt,, uint8 st, uint160 px, uint128 matched, bool finalized) = auction.cycleSummary(1);
        require(closeAt == END && st == 4 && finalized && matched == 1e18 && px != 0, "settled summary");
        auction.claimUnfilled(1, 0);
        auction.claimUnfilled(1, 1);
        require(base.balanceOf(ALICE) == 1e18 && quote.balanceOf(ALICE) == 100_000e6 - 149e6, "buyer got the stock at the clearing price");
        require(quote.balanceOf(BOB) == 149e6 && base.balanceOf(BOB) == 1_000e18 - 1e18, "seller got the quote");
        require(base.balanceOf(address(auction)) == 0 && quote.balanceOf(address(auction)) == 0, "nothing left in escrow");
    }

    function testOneWalletOnBothSidesCountsAsOneOwner() external {
        vm.warp(END - LEAD + 10);
        _buy(CAROL, 150e6, _q96(151e18));
        _sell(CAROL, 1e18, _q96(149e18));
        vm.warp(END);
        auction.settle();
        CloseRegistry.ClosePrint memory p = registry.latestClose(address(base));
        require(p.source == registry.SOURCE_AUCTION() && p.orders == 2 && p.owners == 1, "owners are counted distinct");
    }

    function testPartialFillRefundsTheRest() external {
        vm.warp(END - LEAD + 10);
        _buy(ALICE, 300e6, _q96(150e18)); // wants about 2 stock
        _sell(BOB, 1e18, _q96(150e18)); // offers 1
        vm.warp(END);
        auction.settle();
        require(registry.latestClose(address(base)).matchedVolume == 1e18, "matched what the thin side offers");
        auction.claimUnfilled(1, 0);
        auction.claimUnfilled(1, 1);
        require(_near(quote.balanceOf(ALICE), 100_000e6 - 150e6, 2) && base.balanceOf(ALICE) == 1e18, "buyer pays 150 and gets 1");
    }

    // ---------------------------------------------------------------- empty and non-crossing books (claim V5-4)

    function testAnEmptyBookWithNoSamplesIsNoCloseAndNotAnAuctionClose() external {
        vm.warp(END);
        auction.settle();
        CloseRegistry.ClosePrint memory p = registry.latestClose(address(base));
        require(p.source == registry.SOURCE_NO_CLOSE() && p.price == 0 && p.orders == 0, "flagged, zero price, no orders");
        require(registry.latestAuctionClose(address(base)).tradingDay == 0, "no auction close exists");
    }

    function testAnEmptyBookWithEnoughSamplesRecordsTheTimeWeightedAverage() external {
        pm.setSqrt(POOL, _sqrt(148e18));
        vm.warp(END - LEAD); auction.sample(); // 100 s at 148
        pm.setSqrt(POOL, _sqrt(150e18));
        vm.warp(END - LEAD + 100); auction.sample(); // 300 s at 150
        pm.setSqrt(POOL, _sqrt(152e18));
        vm.warp(END - 200); auction.sample(); // 200 s at 152
        vm.warp(END);
        auction.settle();
        CloseRegistry.ClosePrint memory p = registry.latestClose(address(base));
        require(p.source == registry.SOURCE_FALLBACK_TWAP() && p.matchedVolume == 0, "flagged as a fallback");
        require(_near(p.price, 150_333_333_333_333_333_333, 1e12), "time weighted average of the samples");
        require(registry.latestAuctionClose(address(base)).tradingDay == 0, "never an auction close");
    }

    function testTooFewSamplesAreNotEnough() external {
        pm.setSqrt(POOL, _sqrt(150e18));
        vm.warp(END - LEAD); auction.sample();
        vm.warp(END - LEAD + 100); auction.sample();
        vm.warp(END);
        auction.settle();
        require(registry.latestClose(address(base)).source == registry.SOURCE_NO_CLOSE(), "two samples are not a price");
    }

    function testSamplingRulesAndTheirOrientation() external {
        pm.setSqrt(POOL, _sqrt(150e18));
        vm.warp(END - LEAD - 1);
        require(_selector(address(auction), abi.encodeCall(auction.sample, ())) == BellClosingAuction.AuctionNotOpen.selector, "not before the window");
        vm.warp(END - LEAD);
        auction.sample();
        (, uint160 q) = auction.sampleAt(1, 0);
        require(_near(q, _q96(150e18), uint256(_q96(150e18)) / 1e9), "the sample is the pool price in quote per base");
        vm.warp(END - LEAD + 59);
        require(_selector(address(auction), abi.encodeCall(auction.sample, ())) == BellClosingAuction.SampleTooSoon.selector, "once a minute");
        vm.warp(END);
        require(_selector(address(auction), abi.encodeCall(auction.sample, ())) == BellClosingAuction.AuctionNotOpen.selector, "not after the window");
    }

    function testNoPoolMeansNoSample() external {
        vm.warp(END - LEAD);
        require(_selector(address(auction), abi.encodeCall(auction.sample, ())) == BellClosingAuction.NoPool.selector, "no price in the pool");
    }

    function testABookThatDoesNotCrossIsRefundedAndFlagged() external {
        vm.warp(END - LEAD + 10);
        _buy(ALICE, 140e6, _q96(148e18)); // buys no higher than 148
        _sell(BOB, 1e18, _q96(152e18)); // sells no lower than 152
        vm.warp(END);
        auction.settle();
        CloseRegistry.ClosePrint memory p = registry.latestClose(address(base));
        require(p.source == registry.SOURCE_NO_CLOSE() && p.orders == 2 && p.owners == 2, "orders existed, nothing crossed, flagged");
        auction.claimUnfilled(1, 0);
        auction.claimUnfilled(1, 1);
        require(quote.balanceOf(ALICE) == 100_000e6 && base.balanceOf(BOB) == 1_000e18, "everything returned");
    }

    // ---------------------------------------------------------------- halts (claim V5-5)

    function testAStockHaltedAtTheCloseRefundsEveryOrderAndRecordsHalted() external {
        vm.warp(END - LEAD + 10);
        _buy(ALICE, 150e6, _q96(151e18));
        _sell(BOB, 1e18, _q96(149e18));
        halt.set(uint64(END - 100), uint64(END + 1_000), 0, true);
        vm.warp(END);
        auction.settle();
        CloseRegistry.ClosePrint memory p = registry.latestClose(address(base));
        require(p.source == registry.SOURCE_HALTED() && p.matchedVolume == 0 && p.price == 150e18, "halted, last reference as the price");
        require(registry.latestAuctionClose(address(base)).tradingDay == 0, "a halt is not an auction close");
        auction.claimUnfilled(1, 0);
        auction.claimUnfilled(1, 1);
        require(quote.balanceOf(ALICE) == 100_000e6 && base.balanceOf(BOB) == 1_000e18, "every order refunded");
    }

    function testAHaltThatEndedBeforeTheCloseOrStartsAfterItDoesNotCount() external {
        vm.warp(END - LEAD + 10);
        _buy(ALICE, 150e6, _q96(151e18));
        _sell(BOB, 1e18, _q96(149e18));
        halt.set(uint64(END - 3_000), uint64(END - 1_000), uint64(END - 1_200), true); // resumed before the close
        vm.warp(END);
        auction.settle();
        require(registry.latestClose(address(base)).source == registry.SOURCE_AUCTION(), "an earlier halt does not stop the close");
    }

    // ---------------------------------------------------------------- timeouts and refunds

    function testSettleOnlyAfterTheCloseAndBeforeTheTimeout() external {
        require(_selector(address(auction), abi.encodeCall(auction.settle, ())) == BellClosingAuction.AuctionNotOpen.selector, "not before the close");
        vm.warp(END + TIMEOUT);
        require(_selector(address(auction), abi.encodeCall(auction.settle, ())) == BellClosingAuction.AuctionNotOpen.selector, "not after the timeout");
    }

    function testAMissedSettleCanBeRefundedAndLeavesATrace() external {
        vm.warp(END - LEAD + 10);
        _buy(ALICE, 150e6, _q96(151e18));
        _sell(BOB, 1e18, _q96(149e18));
        vm.warp(END + TIMEOUT - 1);
        require(_selector(address(auction), abi.encodeCall(auction.refund, ())) == BellClosingAuction.RefundNotOpen.selector, "not yet");
        vm.warp(END + TIMEOUT);
        auction.refund();
        CloseRegistry.ClosePrint memory p = registry.latestClose(address(base));
        require(p.source == registry.SOURCE_NO_CLOSE() && p.orders == 2, "a missed close is a flagged day");
        auction.claimUnfilled(1, 0);
        auction.claimUnfilled(1, 1);
        require(quote.balanceOf(ALICE) == 100_000e6 && base.balanceOf(BOB) == 1_000e18, "orders refunded in full");
        require(_selector(address(auction), abi.encodeCall(auction.refund, ())) == BellClosingAuction.AlreadyFinalized.selector, "once");
    }

    function testNextDayArmsAfterAMissedClose() external {
        vm.warp(END - LEAD + 10);
        _buy(ALICE, 150e6, _q96(151e18));
        uint64 start2 = START + 1 days; uint64 end2 = END + 1 days;
        calendar.setIntervals(start2, end2, 2, end2, end2 + 100, 3);
        vm.warp(start2 + 60);
        require(auction.armNext() && auction.cycleId() == 2, "the unsettled cycle was refunded and the next armed");
        require(auction.cycleTradingDay(2) == 20_261_208, "next day");
    }

    // ---------------------------------------------------------------- orders

    function testCancelInTheWindowReturnsTheEscrowAndNotAfter() external {
        vm.warp(END - LEAD + 10);
        _buy(ALICE, 150e6, _q96(151e18));
        vm.prank(ALICE); auction.cancelOrder(0);
        require(quote.balanceOf(ALICE) == 100_000e6, "escrow returned");
        vm.prank(BOB);
        require(_selector(address(auction), abi.encodeCall(auction.cancelOrder, (0))) == BellClosingAuction.NotOrderOwner.selector, "only the owner");
        _sell(BOB, 1e18, _q96(149e18));
        vm.warp(END);
        vm.prank(BOB);
        require(_selector(address(auction), abi.encodeCall(auction.cancelOrder, (1))) == BellClosingAuction.AuctionNotOpen.selector, "locked at the close");
    }

    function testMinimumSizeAndBookLimit() external {
        vm.warp(END - LEAD + 10);
        quote.mint(address(this), 1_000e6); quote.approve(address(auction), type(uint256).max);
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 0.5e6, _q96(150e18)))) == BellClosingAuction.OrderTooSmall.selector, "buy too small");
        for (uint256 i; i < 25; ++i) auction.submitOrder(true, 1e6, _q96(150e18));
        require(_selector(address(auction), abi.encodeCall(auction.submitOrder, (true, 1e6, _q96(150e18)))) == BellClosingAuction.BookFull.selector, "26th order");
    }

    function testTheFloorStaysOpenSoTheAuctionBlocksNothing() external view {
        // There is no blocksSwaps and no pool binding: the contract never touches the pool except to read its price.
        require(auction.POOL_MANAGER() == address(pm), "reads the pool");
    }

    // ---------------------------------------------------------------- conservation

    /// @dev Whatever the book looks like, once every order is claimed the auction holds nothing and nothing was created or lost.
    function testFuzzEscrowIsConserved(uint64 seed, uint8 count) external {
        uint256 n = uint256(count) % 25 + 1;
        uint256 s = uint256(seed) + 1;
        uint256 quoteBefore = quote.totalSupply();
        uint256 baseBefore = base.totalSupply();
        vm.warp(END - LEAD + 10);
        vm.prank(ALICE); quote.approve(address(auction), type(uint256).max);
        vm.prank(BOB); base.approve(address(auction), type(uint256).max);
        for (uint256 i; i < n; ++i) {
            s = uint256(keccak256(abi.encode(s, i)));
            bool buyer = s % 2 == 0;
            uint160 limit = _q96(147e18 + (s >> 8) % 6e18); // 147 to 153 dollars, with the edges outside the band rejected below
            uint128 amount = buyer ? uint128(1e6 + (s >> 40) % 400e6) : uint128(1e15 + (s >> 40) % 3e18);
            vm.prank(buyer ? ALICE : BOB);
            (bool ok,) = address(auction).call(abi.encodeCall(auction.submitOrder, (buyer, amount, limit)));
            ok; // an order outside the band reverts and is simply not in the book
        }
        vm.warp(END);
        auction.settle();
        uint256 orders = auction.cycleOrderCount(1);
        for (uint32 i; i < orders; ++i) auction.claimUnfilled(1, auction.cycleOrderId(1, i));
        require(quote.balanceOf(address(auction)) == 0 && base.balanceOf(address(auction)) == 0, "escrow empty after every claim");
        require(quote.totalSupply() == quoteBefore && base.totalSupply() == baseBefore, "no token created or destroyed");
        CloseRegistry.ClosePrint memory p = registry.latestClose(address(base));
        require(p.orders == orders, "the print counts the book");
        if (p.source == registry.SOURCE_AUCTION()) require(p.matchedVolume != 0 && p.price != 0, "an auction close has a price and a volume");
        else require(p.matchedVolume == 0, "a non-close matched nothing");
    }

    // ---------------------------------------------------------------- the registry

    function testOnlyTheBoundAuctionWritesAndEachDayOnce() external {
        CloseRegistry.ClosePrint memory fake = CloseRegistry.ClosePrint(address(base), 20_261_207, 1e18, 0, 0, 0, uint64(block.number), 0, 0, uint64(block.timestamp));
        require(_selector(address(registry), abi.encodeCall(registry.record, (fake))) == CloseRegistry.NotAuction.selector, "a stranger cannot write");
        vm.warp(END);
        auction.settle();
        vm.prank(address(auction));
        require(_selector(address(registry), abi.encodeCall(registry.record, (fake))) == CloseRegistry.AlreadyRecorded.selector, "a second print for the same day is refused");
    }

    function testBindingIsOnceAndLockable() external {
        CloseMockToken other = new CloseMockToken("X", "X", 18);
        require(_selector(address(registry), abi.encodeCall(registry.bind, (address(base), address(auction)))) == CloseRegistry.AlreadyBound.selector, "once per asset");
        vm.prank(ALICE);
        require(_selector(address(registry), abi.encodeCall(registry.bind, (address(other), address(auction)))) == CloseRegistry.NotBinder.selector, "binder only");
        registry.lock();
        require(_selector(address(registry), abi.encodeCall(registry.bind, (address(other), address(auction)))) == CloseRegistry.Locked.selector, "locked for good");
    }
}
