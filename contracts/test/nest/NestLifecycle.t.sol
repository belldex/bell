// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {NestTestBase} from "./NestTestBase.sol";
import {CloseRegistry} from "../../src/auction/CloseRegistry.sol";
import {BellClosingAuction, IClosingHalt, IAttestedReference} from "../../src/auction/BellClosingAuction.sol";
import {CalendarLeaf} from "../../src/types/ProtocolTypes.sol";
import {TestToken} from "../../src/fixtures/TestToken.sol";
import {INestHashSig} from "../../src/nest/ShrincsTwoKey.sol";
import {NestTypes} from "../../src/nest/NestTypes.sol";
import {NestFactory} from "../../src/nest/NestFactory.sol";
import {NestAccount} from "../../src/nest/NestAccount.sol";
import {NestCloseRouter} from "../../src/nest/NestCloseRouter.sol";

contract MockNestHashSig is INestHashSig {
    function verify(bytes32 commitment, bytes32 digest, bytes calldata signature)
        external
        pure
        returns (bool valid, uint32 leafIndex)
    {
        if (signature.length != 96) return (false, 0);
        (bytes32 c, bytes32 d, uint32 leaf) = abi.decode(signature, (bytes32, bytes32, uint32));
        if (c != commitment || d != digest) return (false, 0);
        return (true, leaf);
    }
}

contract MockAssetRegistry {
    mapping(address => bytes32) public descriptorIdForToken;

    function admit(address token, bytes32 id) external {
        descriptorIdForToken[token] = id;
    }
}

contract MockCalendarRegistry {
    mapping(bytes32 => CalendarLeaf) public curr;
    mapping(bytes32 => CalendarLeaf) public nxt;

    function setRegularSession(bytes32 assetId, uint64 startTs, uint64 endTs) external {
        curr[assetId] = CalendarLeaf({
            assetId: assetId,
            year: 2026,
            index: 1,
            start: startTs,
            end: endTs,
            phase: 2,
            provenanceHash: keccak256("test-cal")
        });
        nxt[assetId] = CalendarLeaf({
            assetId: assetId,
            year: 2026,
            index: 2,
            start: endTs,
            end: endTs + 4 hours,
            phase: 3,
            provenanceHash: keccak256("test-cal")
        });
    }

    function currentInterval(bytes32 assetId) external view returns (CalendarLeaf memory) {
        return curr[assetId];
    }

    function nextInterval(bytes32 assetId) external view returns (CalendarLeaf memory) {
        return nxt[assetId];
    }
}

contract MockHaltRegistry is IClosingHalt {
    mapping(bytes32 => Halt) private _halts;

    function setHalted(bytes32 assetId, bool active_, uint64 startTs, uint64 expiresAt) external {
        _halts[assetId] = Halt({
            haltId: active_ ? 1 : 0,
            startTs: startTs,
            recordedAt: startTs,
            expiresAt: expiresAt,
            resumedAt: 0,
            resumeTs: 0,
            reason: active_ ? keccak256("TEST_HALT") : bytes32(0),
            active: active_
        });
    }

    function current(bytes32 assetId) external view returns (Halt memory) {
        return _halts[assetId];
    }
}

contract MockAttestedRef is IAttestedReference {
    uint128 public price18;
    uint64 public updatedAt;

    function setPrice(uint128 p, uint64 at) external {
        price18 = p;
        updatedAt = at;
    }

    function referencePrice18() external view returns (uint128) {
        return price18;
    }

    function referenceAt() external view returns (uint64) {
        return updatedAt;
    }
}

/// @dev Minimal IPoolManager extsload stub so BellClosingAuction.sample() works cleanly in unit tests.
contract MockPoolManager {
    mapping(bytes32 => bytes32) private _slots;

    function setSlot0SqrtPrice(bytes32 poolId, uint160 sqrtPriceX96) external {
        bytes32 baseSlot = keccak256(abi.encodePacked(poolId, bytes32(uint256(6))));
        _slots[baseSlot] = bytes32(uint256(sqrtPriceX96));
    }

    function extsload(bytes32 slot) external view returns (bytes32) {
        return _slots[slot];
    }
}

contract NestLifecycleTest is NestTestBase {
    uint256 internal constant Q96 = 1 << 96;

    TestToken internal usdg;
    TestToken internal nvda;
    TestToken internal ant;

    MockNestHashSig internal verifier;
    MockAssetRegistry internal assetRegistry;
    MockCalendarRegistry internal calendar;
    MockHaltRegistry internal haltRegistry;
    MockPoolManager internal poolManager;
    MockAttestedRef internal nvdaRef;
    MockAttestedRef internal antRef;

    CloseRegistry internal closeRegistry;
    BellClosingAuction internal nvdaAuction;
    BellClosingAuction internal antAuction;

    NestFactory internal factory;
    NestCloseRouter internal router;

    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);
    address internal specialist = address(0x59EC);
    address internal feeRecipient = address(0xFEE5);
    address internal aliceRecovery = address(0xA11CE99);
    address internal bobRecovery = address(0xB0B99);

    bytes32 internal aliceCommit = keccak256("alice-shrincs");
    bytes32 internal bobCommit = keccak256("bob-shrincs");

    bytes32 internal constant NVDA_ID = keccak256("NVDA");
    bytes32 internal constant ANT_ID = keccak256("ANT");
    bytes32 internal constant NVDA_POOL = keccak256("NVDA_POOL");
    bytes32 internal constant ANT_POOL = keccak256("ANT_POOL");

    // Mon Dec 7 2026 14:30 UTC (09:30 ET) -> 21:00 UTC (16:00 ET)
    uint64 internal constant DAY1_OPEN = 1796653800;
    uint64 internal constant DAY1_CLOSE = 1796677200;

    function setUp() public {
        vm.warp(DAY1_OPEN - 3 days);

        usdg = new TestToken("USDG (BELL test)", "USDG", 6, address(this), 0);
        nvda = new TestToken("NVDA (BELL test)", "NVDA", 18, address(this), 0);
        ant = new TestToken("ANT (BELL test)", "ANT", 18, address(this), 0);

        verifier = new MockNestHashSig();
        assetRegistry = new MockAssetRegistry();
        calendar = new MockCalendarRegistry();
        haltRegistry = new MockHaltRegistry();
        poolManager = new MockPoolManager();
        nvdaRef = new MockAttestedRef();
        antRef = new MockAttestedRef();

        assetRegistry.admit(address(nvda), NVDA_ID);
        assetRegistry.admit(address(ant), ANT_ID);

        closeRegistry = new CloseRegistry(address(this));

        nvdaAuction = new BellClosingAuction(
            BellClosingAuction.Config({
                calendarRegistry: address(calendar),
                haltRegistry: address(haltRegistry),
                closeRegistry: address(closeRegistry),
                assetId: NVDA_ID,
                quoteToken: address(usdg),
                baseToken: address(nvda),
                poolManager: address(poolManager),
                poolId: NVDA_POOL,
                quoteIsCurrency0: true,
                referenceKind: 2,
                referenceSource: address(nvdaRef),
                referenceFeedDecimals: 0,
                maxReferenceAge: 3600,
                auctionLead: 600,
                settleTimeout: 900,
                maxOrders: 25,
                minOrderSizeQuote: 10_000, // 0.01 USDG
                minOrderSizeBase: 1e12
            })
        );

        antAuction = new BellClosingAuction(
            BellClosingAuction.Config({
                calendarRegistry: address(calendar),
                haltRegistry: address(haltRegistry),
                closeRegistry: address(closeRegistry),
                assetId: ANT_ID,
                quoteToken: address(usdg),
                baseToken: address(ant),
                poolManager: address(poolManager),
                poolId: ANT_POOL,
                quoteIsCurrency0: true,
                referenceKind: 2,
                referenceSource: address(antRef),
                referenceFeedDecimals: 0,
                maxReferenceAge: 3600,
                auctionLead: 600,
                settleTimeout: 900,
                maxOrders: 25,
                minOrderSizeQuote: 10_000,
                minOrderSizeBase: 1e12
            })
        );

        closeRegistry.bind(address(nvda), address(nvdaAuction));
        closeRegistry.bind(address(ant), address(antAuction));
        closeRegistry.lock();

        // Set mock pool sqrt prices for fallback sampling
        poolManager.setSlot0SqrtPrice(NVDA_POOL, uint160(1 << 96));
        poolManager.setSlot0SqrtPrice(ANT_POOL, uint160(1 << 96));

        factory = new NestFactory(
            address(usdg),
            address(closeRegistry),
            address(assetRegistry),
            address(verifier),
            feeRecipient,
            5_000_000_000 // 5,000 USDG cap
        );
        router = factory.ROUTER();

        // Fund specialist liquidity provider for counterparty auction orders
        usdg.mint(specialist, 1_000_000_000_000);
        nvda.mint(specialist, 10_000 ether);
        ant.mint(specialist, 10_000 ether);

        vm.startPrank(specialist);
        usdg.approve(address(nvdaAuction), type(uint256).max);
        nvda.approve(address(nvdaAuction), type(uint256).max);
        usdg.approve(address(antAuction), type(uint256).max);
        ant.approve(address(antAuction), type(uint256).max);
        vm.stopPrank();
    }

    function _price18ToQ96(uint256 price18) internal pure returns (uint160) {
        // quote raw (6 dec) per base raw (18 dec) * 2^96 = price18 * 1e6 / 1e36 * 2^96 = price18 * 2^96 / 1e30
        return uint160((price18 * Q96) / 1e30);
    }

    function _sign(bytes32 commitment, bytes32 digest, uint32 leaf) internal pure returns (bytes memory) {
        return abi.encode(commitment, digest, leaf);
    }

    function _armDay(uint64 openTs, uint64 closeTs, uint128 nvdaPrice18, uint128 antPrice18) internal {
        vm.warp(openTs + 1 hours);
        calendar.setRegularSession(NVDA_ID, openTs, closeTs);
        calendar.setRegularSession(ANT_ID, openTs, closeTs);
        nvdaRef.setPrice(nvdaPrice18, uint64(block.timestamp));
        antRef.setPrice(antPrice18, uint64(block.timestamp));
        assertTrue(nvdaAuction.armNext(), "arm nvda");
        assertTrue(antAuction.armNext(), "arm ant");
    }

    function _openWindow(uint64 closeTs, uint128 nvdaPrice18, uint128 antPrice18) internal {
        vm.warp(closeTs - 500); // inside 10-min OPEN window
        nvdaRef.setPrice(nvdaPrice18, uint64(block.timestamp));
        antRef.setPrice(antPrice18, uint64(block.timestamp));
    }

    function _setupTwoNests() internal returns (NestAccount aNest, NestAccount bNest) {
        vm.prank(alice);
        aNest = NestAccount(factory.create(aliceCommit, aliceRecovery, 64));
        vm.prank(bob);
        bNest = NestAccount(factory.create(bobCommit, bobRecovery, 64));

        // One Nest per wallet (N2)
        vm.prank(alice);
        vm.expectRevert(NestFactory.NestAlreadyExists.selector);
        factory.create(keccak256("dup"), aliceRecovery, 64);

        address[] memory assets = new address[](2);
        assets[0] = address(nvda);
        assets[1] = address(ant);
        uint16[] memory weightsA = new uint16[](2);
        weightsA[0] = 6000;
        weightsA[1] = 4000;
        uint16[] memory weightsB = new uint16[](2);
        weightsB[0] = 5000;
        weightsB[1] = 5000;

        // Queue plans (24h timelock)
        vm.prank(alice);
        aNest.queuePlan(
            NestTypes.Plan({
                contributionUsdg: 100_000_000, // 100 USDG
                cadence: NestTypes.CADENCE_WEEKLY,
                assets: assets,
                weightsBps: weightsA,
                driftBps: 500
            })
        );
        vm.prank(bob);
        bNest.queuePlan(
            NestTypes.Plan({
                contributionUsdg: 200_000_000, // 200 USDG
                cadence: NestTypes.CADENCE_WEEKLY,
                assets: assets,
                weightsBps: weightsB,
                driftBps: 500
            })
        );

        // Cannot activate before 24 hours
        vm.expectRevert(NestAccount.PlanTimelockActive.selector);
        aNest.activatePlan();

        vm.warp(block.timestamp + 24 hours);
        aNest.activatePlan();
        bNest.activatePlan();

        // Deposit USDG into personal unpooled accounts
        usdg.mint(alice, 1_000_000_000);
        usdg.mint(bob, 1_000_000_000);

        vm.startPrank(alice);
        usdg.approve(address(aNest), type(uint256).max);
        aNest.depositUsdg(1_000_000_000);
        vm.stopPrank();

        vm.startPrank(bob);
        usdg.approve(address(bNest), type(uint256).max);
        bNest.depositUsdg(1_000_000_000);
        vm.stopPrank();
    }

    function test_capEnforcedAt5000Usdg() public {
        vm.prank(alice);
        NestAccount aNest = NestAccount(factory.create(aliceCommit, aliceRecovery, 64));
        usdg.mint(alice, 6_000_000_000);
        vm.startPrank(alice);
        usdg.approve(address(aNest), type(uint256).max);
        vm.expectPartialRevert(NestAccount.AboveCap.selector);
        aNest.depositUsdg(5_000_000_001);
        aNest.depositUsdg(5_000_000_000);
        vm.stopPrank();
        assertEq(usdg.balanceOf(address(aNest)), 5_000_000_000);
    }

    function test_N2_N3_N5_aggregatedBuyAndProRataSplitAndZeroRestingBalance() public {
        (NestAccount aNest, NestAccount bNest) = _setupTwoNests();

        uint128 nvdaPx = 100e18; // $100
        uint128 antPx = 50e18; // $50
        _armDay(DAY1_OPEN, DAY1_CLOSE, nvdaPx, antPx);
        _openWindow(DAY1_CLOSE, nvdaPx, antPx);

        // Specialist supplies sell side at exact ref price
        vm.startPrank(specialist);
        nvdaAuction.submitOrder(false, 50 ether, _price18ToQ96(nvdaPx));
        antAuction.submitOrder(false, 50 ether, _price18ToQ96(antPx));
        vm.stopPrank();

        address[] memory accounts = new address[](2);
        accounts[0] = address(aNest);
        accounts[1] = address(bNest);

        // Router aggregates Alice (60 USDG NVDA, 40 USDG ANT) + Bob (100 USDG NVDA, 100 USDG ANT)
        // Total NVDA buy = 160 USDG; Total ANT buy = 140 USDG
        uint64 nvdaCycle = nvdaAuction.cycleId();
        uint64 antCycle = antAuction.cycleId();

        router.submitBatch(address(nvda), accounts, _price18ToQ96(101e18), _price18ToQ96(99e18));
        router.submitBatch(address(ant), accounts, _price18ToQ96(50.5e18), _price18ToQ96(49.5e18));

        // Close & settle
        vm.warp(DAY1_CLOSE + 5);
        nvdaAuction.settle();
        antAuction.settle();

        uint256 feeBefore = usdg.balanceOf(feeRecipient);
        router.distributeBatch(address(nvda), nvdaCycle);
        router.distributeBatch(address(ant), antCycle);

        // N2: Zero resting balance in NestCloseRouter
        assertEq(usdg.balanceOf(address(router)), 0, "router usdg zero");
        assertEq(nvda.balanceOf(address(router)), 0, "router nvda zero");
        assertEq(ant.balanceOf(address(router)), 0, "router ant zero");

        // N5: Pro-rata exact fills (Alice 60 USDG @ $100 = ~0.6 NVDA net of 5 bps USDG fee, Bob 100 USDG @ $100 = ~1.0 NVDA)
        // 5 bps fee on 300 USDG total = 0.15 USDG = 150,000 raw USDG
        uint256 feePaid = usdg.balanceOf(feeRecipient) - feeBefore;
        assertEq(feePaid, 150_000, "exact 5 bps USDG fee");

        // Alice spent 100 USDG -> 900 USDG left; Bob spent 200 USDG -> 800 USDG left
        assertEq(usdg.balanceOf(address(aNest)), 900_000_000, "alice usdg remaining");
        assertEq(usdg.balanceOf(address(bNest)), 800_000_000, "bob usdg remaining");

        // Alice NVDA = 59.97 USDG / $100 = 0.5997 NVDA; Bob NVDA = 99.95 USDG / $100 = 0.9995 NVDA
        assertApproxEqAbs(nvda.balanceOf(address(aNest)), 0.5997 ether, 1e12);
        assertApproxEqAbs(nvda.balanceOf(address(bNest)), 0.9995 ether, 1e12);
        assertApproxEqAbs(ant.balanceOf(address(aNest)), 0.7996 ether, 1e12);
        assertApproxEqAbs(ant.balanceOf(address(bNest)), 1.999 ether, 1e12);
    }

    function test_N4_fallbackAndHaltedClosesRefundFullWithZeroFee() public {
        (NestAccount aNest,) = _setupTwoNests();

        // Day 1: FALLBACK_TWAP (no counterparty sell order, so nothing crosses)
        uint128 nvdaPx = 100e18;
        uint128 antPx = 50e18;
        _armDay(DAY1_OPEN, DAY1_CLOSE, nvdaPx, antPx);
        _openWindow(DAY1_CLOSE, nvdaPx, antPx);

        // Take 3 pool samples so BellClosingAuction writes SOURCE_FALLBACK_TWAP
        nvdaAuction.sample();
        vm.warp(DAY1_CLOSE - 430);
        nvdaAuction.sample();
        vm.warp(DAY1_CLOSE - 360);
        nvdaAuction.sample();

        address[] memory accounts = new address[](1);
        accounts[0] = address(aNest);
        uint64 cycle1 = nvdaAuction.cycleId();

        uint256 usdgBefore = usdg.balanceOf(address(aNest));
        router.submitBatch(address(nvda), accounts, _price18ToQ96(101e18), _price18ToQ96(99e18));

        vm.warp(DAY1_CLOSE + 5);
        nvdaAuction.settle();
        router.distributeBatch(address(nvda), cycle1);

        // 100% refunded, 0 fee, 0 NVDA received, router holds 0
        assertEq(usdg.balanceOf(address(aNest)), usdgBefore, "fallback full refund");
        assertEq(nvda.balanceOf(address(aNest)), 0, "fallback zero fill");
        assertEq(usdg.balanceOf(feeRecipient), 0, "fallback zero fee");
        assertEq(usdg.balanceOf(address(router)), 0, "router zero");

        // Day 2: HALTED close -> also 100% refunded with 0 fee
        uint64 day2Open = DAY1_OPEN + 1 days;
        uint64 day2Close = DAY1_CLOSE + 1 days;
        _armDay(day2Open, day2Close, nvdaPx, antPx);
        _openWindow(day2Close, nvdaPx, antPx);

        vm.prank(specialist);
        nvdaAuction.submitOrder(false, 10 ether, _price18ToQ96(nvdaPx));
        uint64 cycle2 = nvdaAuction.cycleId();
        router.submitBatch(address(nvda), accounts, _price18ToQ96(101e18), _price18ToQ96(99e18));

        // Halt triggers before close
        haltRegistry.setHalted(NVDA_ID, true, day2Close - 120, day2Close + 1 hours);

        vm.warp(day2Close + 5);
        nvdaAuction.settle();
        router.distributeBatch(address(nvda), cycle2);

        assertEq(usdg.balanceOf(address(aNest)), usdgBefore, "halted full refund");
        assertEq(nvda.balanceOf(address(aNest)), 0, "halted zero fill");
        assertEq(usdg.balanceOf(feeRecipient), 0, "halted zero fee");
    }

    function test_N6_fourWeeksMultiStockAndDriftRebalance() public {
        (NestAccount aNest,) = _setupTwoNests();
        address[] memory accounts = new address[](1);
        accounts[0] = address(aNest);

        // Week 1..3 at steady prices ($100 NVDA, $50 ANT) -> 60/40 stays on target
        uint64 baseOpen = DAY1_OPEN;
        uint64 baseClose = DAY1_CLOSE;
        for (uint256 w = 0; w < 3; w++) {
            uint64 dOpen = baseOpen + uint64(w * 7 days);
            uint64 dClose = baseClose + uint64(w * 7 days);
            _armDay(dOpen, dClose, 100e18, 50e18);
            _openWindow(dClose, 100e18, 50e18);

            vm.startPrank(specialist);
            nvdaAuction.submitOrder(false, 50 ether, _price18ToQ96(100e18));
            antAuction.submitOrder(false, 50 ether, _price18ToQ96(50e18));
            vm.stopPrank();

            uint64 cN = nvdaAuction.cycleId();
            uint64 cA = antAuction.cycleId();
            router.submitBatch(address(nvda), accounts, _price18ToQ96(101e18), _price18ToQ96(99e18));
            router.submitBatch(address(ant), accounts, _price18ToQ96(50.5e18), _price18ToQ96(49.5e18));

            vm.warp(dClose + 5);
            nvdaAuction.settle();
            antAuction.settle();
            router.distributeBatch(address(nvda), cN);
            router.distributeBatch(address(ant), cA);
        }

        // Between Week 3 and Week 4, NVDA rallies sharply to $220 while ANT stays $50 -> massive drift > 500 bps!
        // First record a close print at $220 so CloseRegistry reflects the drifted official close
        uint64 driftOpen = baseOpen + 16 days;
        uint64 driftClose = baseClose + 16 days;
        _armDay(driftOpen, driftClose, 220e18, 50e18);
        _openWindow(driftClose, 220e18, 50e18);
        vm.startPrank(specialist);
        nvdaAuction.submitOrder(true, 1_000_000_000, _price18ToQ96(220e18));
        nvdaAuction.submitOrder(false, 5 ether, _price18ToQ96(220e18));
        vm.stopPrank();
        vm.warp(driftClose + 5);
        nvdaAuction.settle();

        // Week 4 close: Alice's Nest holds ~1.8 NVDA ($396) + ~2.4 ANT ($120) = $516 + $100 new contribution = $616
        // Target 60% NVDA = $369.60 (currently $396 -> SELL ~$26.40 of NVDA!), Target 40% ANT = $246.40 (currently $120 -> BUY ~$126.40 of ANT!)
        uint64 w4Open = baseOpen + 21 days;
        uint64 w4Close = baseClose + 21 days;
        _armDay(w4Open, w4Close, 220e18, 50e18);
        _openWindow(w4Close, 220e18, 50e18);

        // Specialist provides BOTH buy side for NVDA (buying Alice's rebalance sell) and sell side for ANT
        vm.startPrank(specialist);
        nvdaAuction.submitOrder(true, 10_000_000_000, _price18ToQ96(220e18));
        antAuction.submitOrder(false, 100 ether, _price18ToQ96(50e18));
        vm.stopPrank();

        uint256 nvdaBeforeW4 = nvda.balanceOf(address(aNest));
        uint256 antBeforeW4 = ant.balanceOf(address(aNest));

        uint64 cN4 = nvdaAuction.cycleId();
        uint64 cA4 = antAuction.cycleId();
        router.submitBatch(address(nvda), accounts, _price18ToQ96(222e18), _price18ToQ96(218e18));
        router.submitBatch(address(ant), accounts, _price18ToQ96(50.5e18), _price18ToQ96(49.5e18));

        vm.warp(w4Close + 5);
        nvdaAuction.settle();
        antAuction.settle();
        router.distributeBatch(address(nvda), cN4);
        router.distributeBatch(address(ant), cA4);

        // Rebalance sold NVDA and bought extra ANT!
        assertTrue(nvda.balanceOf(address(aNest)) < nvdaBeforeW4, "rebalance sold overweight NVDA");
        assertTrue(ant.balanceOf(address(aNest)) > antBeforeW4 + 2 ether, "rebalance bought underweight ANT");
        assertEq(usdg.balanceOf(address(router)), 0, "router usdg zero after rebalance");
        assertEq(nvda.balanceOf(address(router)), 0, "router nvda zero after rebalance");
    }

    function test_N7_N8_twoKeyWithdrawAndEscapeHatch() public {
        (NestAccount aNest,) = _setupTwoNests();
        address recipient = address(0x123456);
        uint256 deadline = block.timestamp + 1 hours;

        // N7: ECDSA wallet alone cannot withdraw without valid SHRINCS signature
        vm.prank(alice);
        vm.expectRevert();
        aNest.withdraw(address(usdg), 100_000_000, recipient, deadline, hex"deadbeef");

        // N8: ECDSA + valid SHRINCS signature withdraws to the signed recipient
        bytes32 params = keccak256(abi.encode(address(usdg), uint256(100_000_000)));
        bytes32 digest = aNest.actionDigest(aNest.WITHDRAW(), params, recipient, deadline);
        vm.prank(alice);
        aNest.withdraw(address(usdg), 100_000_000, recipient, deadline, _sign(aliceCommit, digest, 1));
        assertEq(usdg.balanceOf(recipient), 100_000_000);

        // 72h escape sends remaining USDG strictly to aliceRecovery
        bytes32 escDigest = aNest.actionDigest(aNest.START_ESCAPE(), bytes32(0), aliceRecovery, deadline);
        aNest.startEscape(deadline, _sign(aliceCommit, escDigest, 2));
        vm.warp(block.timestamp + 72 hours);

        address[] memory sweepAssets = new address[](1);
        sweepAssets[0] = address(usdg);
        aNest.finalizeEscape(sweepAssets);
        assertEq(usdg.balanceOf(aliceRecovery), 900_000_000);
        assertEq(usdg.balanceOf(address(aNest)), 0);
    }
}
