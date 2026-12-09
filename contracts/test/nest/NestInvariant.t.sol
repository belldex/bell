// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {NestTestBase} from "./NestTestBase.sol";
import {CloseRegistry} from "../../src/auction/CloseRegistry.sol";
import {BellClosingAuction, IClosingHalt, IAttestedReference} from "../../src/auction/BellClosingAuction.sol";
import {CalendarLeaf} from "../../src/types/ProtocolTypes.sol";
import {TestToken} from "../../src/fixtures/TestToken.sol";
import {NestTypes} from "../../src/nest/NestTypes.sol";
import {NestFactory} from "../../src/nest/NestFactory.sol";
import {NestAccount} from "../../src/nest/NestAccount.sol";
import {NestCloseRouter} from "../../src/nest/NestCloseRouter.sol";
import {
    MockNestHashSig,
    MockAssetRegistry,
    MockCalendarRegistry,
    MockHaltRegistry,
    MockAttestedRef,
    MockPoolManager
} from "./NestLifecycle.t.sol";

contract NestInvariantTest is NestTestBase {
    uint256 internal constant Q96 = 1 << 96;

    TestToken internal usdg;
    TestToken internal nvda;
    MockNestHashSig internal verifier;
    MockAssetRegistry internal assetRegistry;
    MockCalendarRegistry internal calendar;
    MockHaltRegistry internal haltRegistry;
    MockPoolManager internal poolManager;
    MockAttestedRef internal nvdaRef;
    CloseRegistry internal closeRegistry;
    BellClosingAuction internal nvdaAuction;
    NestFactory internal factory;
    NestCloseRouter internal router;

    address internal specialist = address(0x59EC);
    address internal feeRecipient = address(0xFEE5);

    bytes32 internal constant NVDA_ID = keccak256("NVDA");
    bytes32 internal constant NVDA_POOL = keccak256("NVDA_POOL");

    function setUp() public {
        vm.warp(1796653800 - 3 days);
        usdg = new TestToken("USDG (BELL test)", "USDG", 6, address(this), 0);
        nvda = new TestToken("NVDA (BELL test)", "NVDA", 18, address(this), 0);
        verifier = new MockNestHashSig();
        assetRegistry = new MockAssetRegistry();
        calendar = new MockCalendarRegistry();
        haltRegistry = new MockHaltRegistry();
        poolManager = new MockPoolManager();
        nvdaRef = new MockAttestedRef();
        assetRegistry.admit(address(nvda), NVDA_ID);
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
                minOrderSizeQuote: 10_000,
                minOrderSizeBase: 1e12
            })
        );
        closeRegistry.bind(address(nvda), address(nvdaAuction));
        closeRegistry.lock();
        poolManager.setSlot0SqrtPrice(NVDA_POOL, uint160(1 << 96));

        factory = new NestFactory(
            address(usdg), address(closeRegistry), address(assetRegistry), address(verifier), feeRecipient, 5_000_000_000
        );
        router = factory.ROUTER();

        nvda.mint(specialist, 100_000 ether);
        usdg.mint(specialist, 10_000_000_000_000);
        vm.startPrank(specialist);
        nvda.approve(address(nvdaAuction), type(uint256).max);
        usdg.approve(address(nvdaAuction), type(uint256).max);
        vm.stopPrank();
    }

    function _pxQ96(uint256 p18) internal pure returns (uint160) {
        return uint160((p18 * Q96) / 1e30);
    }

    /// @notice Fuzz pro-rata buy split, partial fills, fee scaling, and exact zero-dust router conservation across 3 Nests.
    function testFuzz_proRataPartialFillZeroDustAndFeeConservation(
        uint32 c1Raw,
        uint32 c2Raw,
        uint32 c3Raw,
        uint16 fillPctBps
    ) public {
        // Bound contributions between 1 USDG and 1,000 USDG each (6 decimals)
        uint256 c1 = 1_000_000 + (uint256(c1Raw) % 999_000_000);
        uint256 c2 = 1_000_000 + (uint256(c2Raw) % 999_000_000);
        uint256 c3 = 1_000_000 + (uint256(c3Raw) % 999_000_000);
        uint256 fillBps = 1000 + (uint256(fillPctBps) % 9001); // 10% to 100% fill

        address[3] memory owners = [address(0x1001), address(0x1002), address(0x1003)];
        uint256[3] memory contribs = [c1, c2, c3];
        address[] memory nests = new address[](3);

        address[] memory assets = new address[](1);
        assets[0] = address(nvda);
        uint16[] memory weights = new uint16[](1);
        weights[0] = 10_000;

        uint256 totalMintedUsdg;
        for (uint256 i; i < 3; ++i) {
            vm.prank(owners[i]);
            address acct = factory.create(keccak256(abi.encode("k", i)), address(uint160(0x9000 + i)), 64);
            nests[i] = acct;

            vm.prank(owners[i]);
            NestAccount(acct).queuePlan(
                NestTypes.Plan({
                    contributionUsdg: contribs[i],
                    cadence: NestTypes.CADENCE_DAILY,
                    assets: assets,
                    weightsBps: weights,
                    driftBps: 500
                })
            );
            usdg.mint(owners[i], contribs[i]);
            totalMintedUsdg += contribs[i];
            vm.startPrank(owners[i]);
            usdg.approve(acct, contribs[i]);
            NestAccount(acct).depositUsdg(contribs[i]);
            vm.stopPrank();
        }

        vm.warp(block.timestamp + 24 hours);
        for (uint256 i; i < 3; ++i) {
            NestAccount(nests[i]).activatePlan();
        }

        uint64 openTs = 1796653800;
        uint64 closeTs = 1796677200;
        uint64 armAt = openTs + 1 hours;
        vm.warp(armAt);
        calendar.setRegularSession(NVDA_ID, openTs, closeTs);
        nvdaRef.setPrice(100e18, armAt);
        assertTrue(nvdaAuction.armNext());

        uint64 winAt = closeTs - 300;
        vm.warp(winAt);
        nvdaRef.setPrice(100e18, winAt);

        // Specialist sells `fillBps`% of total requested NVDA at $100
        uint256 totalGross = c1 + c2 + c3;
        uint256 sellBase = ((totalGross * 1e12) / 100) * fillBps / 10_000;
        if (sellBase < 1e12) sellBase = 1e12;

        uint256 specUsdgBefore = usdg.balanceOf(specialist);
        uint256 specNvdaBefore = nvda.balanceOf(specialist);

        vm.prank(specialist);
        uint32 specId = nvdaAuction.submitOrder(false, uint128(sellBase), _pxQ96(100e18));

        uint64 cycleId = nvdaAuction.cycleId();
        router.submitBatch(address(nvda), nests, _pxQ96(101e18), _pxQ96(99e18));

        vm.warp(closeTs + 5);
        nvdaAuction.settle();
        nvdaAuction.claimUnfilled(cycleId, specId);
        router.distributeBatch(address(nvda), cycleId);

        // Invariant 1: ZERO resting balance in NestCloseRouter
        assertEq(usdg.balanceOf(address(router)), 0, "router zero usdg");
        assertEq(nvda.balanceOf(address(router)), 0, "router zero nvda");

        // Invariant 2: Exact token conservation across Nests + feeRecipient + specialist
        uint256 sumNestUsdg =
            usdg.balanceOf(nests[0]) + usdg.balanceOf(nests[1]) + usdg.balanceOf(nests[2]);
        uint256 sumNestNvda =
            nvda.balanceOf(nests[0]) + nvda.balanceOf(nests[1]) + nvda.balanceOf(nests[2]);
        uint256 specUsdgGain = usdg.balanceOf(specialist) - specUsdgBefore;
        uint256 specNvdaSpent = specNvdaBefore - nvda.balanceOf(specialist);
        uint256 feePaid = usdg.balanceOf(feeRecipient);

        assertEq(sumNestUsdg + feePaid + specUsdgGain, totalMintedUsdg, "usdg conserved to the wei");
        assertEq(sumNestNvda, specNvdaSpent, "nvda conserved to the wei");

        // Invariant 3: Fee never exceeds 5 bps of filled USDG
        uint256 maxAllowedFee = (totalGross * 5) / 10_000;
        assertLe(feePaid, maxAllowedFee);
    }
}
