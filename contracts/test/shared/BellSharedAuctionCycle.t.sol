// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture, SToken} from "./SharedFixture.sol";
import {BellSharedAuctionModule} from "../../src/v7/BellSharedAuctionModule.sol";
import {BellSharedOpeningAuction} from "../../src/v7/BellSharedOpeningAuction.sol";
import {BellSharedHook} from "../../src/v7/BellSharedHook.sol";
import {CalendarLeaf, Mode} from "../../src/types/ProtocolTypes.sol";
import {HaltRegistry} from "../../src/registries/HaltRegistry.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

contract MockResumeHaltRegistry {
    uint64 public constant RESUME_AUCTION_SECONDS = 300;
    mapping(bytes32 => HaltRegistry.Phase) public phases;
    mapping(bytes32 => HaltRegistry.Halt) internal _halts;

    function setResume(bytes32 assetId, uint64 haltId, uint64 resumedAt) external {
        phases[assetId] = HaltRegistry.Phase.RESUME_AUCTION;
        _halts[assetId] = HaltRegistry.Halt({
            haltId: haltId,
            startTs: resumedAt - 600,
            recordedAt: resumedAt - 600,
            expiresAt: resumedAt + 600,
            resumedAt: resumedAt,
            resumeTs: resumedAt,
            reason: keccak256("LULD"),
            active: false
        });
    }

    function phase(bytes32 assetId) external view returns (HaltRegistry.Phase) {
        return phases[assetId];
    }

    function current(bytes32 assetId) external view returns (HaltRegistry.Halt memory) {
        return _halts[assetId];
    }
}

/// @notice A complete Opening Bell Auction cycle on the shared hook: arm at the closed-to-open boundary, orders while OPEN
/// (the pool holds swaps and adds, exits stay free), the pool recovering, settle at the clearing price, claims, and the pool
/// open again. The auction and registry are the real v7 contracts; only the calendar and token contracts are mocks.
contract BellSharedAuctionCycleTest is SharedFixture {
    PoolRef internal r;
    BellSharedOpeningAuction internal auction;
    MockResumeHaltRegistry internal resumeHalt;
    address internal buyer = address(0xB0B);
    address internal seller = address(0x5E11);
    uint160 internal constant Q96 = 2 ** 96;

    function setUp() external {
        realAuctionRegistry = true;
        _baseSetup(true);
        resumeHalt = new MockResumeHaltRegistry();
        BellSharedAuctionModule module = new BellSharedAuctionModule(
            address(shim), address(realRegistry), address(usdg), 600, 900, 512, 25, 100, address(resumeHalt)
        );
        shim.bind(address(realRegistry), address(module));
        r = _newPool("auction", 1000e6, 1000e6);
        auction = BellSharedOpeningAuction(shim.create(address(module), r.id));
        require(realRegistry.auctionFor(r.id) == address(auction), "registry bound");
        require(auction.poolId() == r.id && auction.hook() == address(hook), "auction bound to the pool");
        vm.warp(block.timestamp + 400);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        // participants
        usdg.mint(buyer, 1e12);
        r.stock.mint(seller, 1e12);
        vm.prank(buyer);
        usdg.approve(address(auction), type(uint256).max);
        vm.prank(seller);
        r.stock.approve(address(auction), type(uint256).max);
    }

    function _calendar(uint8 curPhase, uint64 curStart, uint64 curEnd, uint8 nextPhase, uint64 nextEnd) internal {
        calendar.setCurrent(CalendarLeaf(r.assetId, 2026, 1, curStart, curEnd, curPhase, keccak256("c")));
        calendar.setNext(CalendarLeaf(r.assetId, 2026, 2, curEnd, nextEnd, nextPhase, keccak256("n")));
    }

    function test_fullCycleArmOrdersHoldRecoverySettleClaim() external {
        uint64 t = uint64(block.timestamp);
        uint64 openAt = t + 2000;
        // the session closes now and reopens (PRE) at openAt
        _calendar(5, t - 1000, openAt, 1, openAt + 100_000);
        hook.refreshState(r.id);
        require(hook.state(r.id).mode == uint8(Mode.CLOSED), "pool closed");
        require(auction.armNext(), "armed");
        require(auction.currentStage() == 1, "ARMED");
        require(!realRegistry.blocksSwaps(r.id), "not held before the window");

        // the order window opens `auctionLead` (600 s) before the open
        vm.warp(openAt - 500);
        _calendar(5, t - 1000, openAt, 1, openAt + 100_000);
        require(auction.currentStage() == 2, "OPEN");
        require(realRegistry.blocksSwaps(r.id), "held while OPEN");
        // while the batch is open: no swap, no liquidity add, but the exit is free
        vm.expectRevert();
        router.swap(r.key, _usdgIsToken0(r), -int256(1e6), "");
        vm.expectRevert();
        pm.modify(r.key, ModifyLiquidityParams(-120, 120, 1e12, bytes32(uint256(11))), address(this), "");
        pm.modify(r.key, ModifyLiquidityParams(-6000, 6000, -int256(uint256(r.liquidity) / 4), r.salt), address(this), "");

        // orders: buyer pays USDG up to 1.2 quote per base, seller sells stock down to 0.8
        vm.prank(buyer);
        uint32 b = auction.submitOrder(true, 100e6, uint160(uint256(Q96) * 12 / 10));
        vm.prank(seller);
        uint32 s = auction.submitOrder(false, 100e6, uint160(uint256(Q96) * 8 / 10));
        require(auction.orderCount() == 2, "two orders");

        // the batch locks at the open; the pool must recover (60 s separation) before the auction can settle
        vm.warp(openAt);
        _calendar(1, openAt, openAt + 100_000, 2, openAt + 200_000);
        require(auction.currentStage() == 3, "LOCKED");
        require(realRegistry.blocksSwaps(r.id), "held while LOCKED");
        vm.expectRevert(BellSharedOpeningAuction.PolicyHalted.selector);
        auction.settle();
        for (uint256 i; i < 4 && hook.state(r.id).mode != uint8(Mode.ACTIVE); ++i) {
            hook.refreshState(r.id);
            vm.warp(block.timestamp + 61);
            _calendar(1, openAt, openAt + 100_000, 2, openAt + 200_000);
        }
        hook.refreshState(r.id);
        require(hook.state(r.id).mode == uint8(Mode.ACTIVE), "pool recovered");
        require(block.timestamp < openAt + 900, "still inside the settle window");

        uint256 usdgBefore = usdg.balanceOf(buyer);
        uint256 stockBefore = r.stock.balanceOf(buyer);
        auction.settle();
        require(auction.currentStage() == 4, "SETTLED");
        require(!realRegistry.blocksSwaps(r.id), "released after settlement");
        (uint64 cycle,,,,,) = _summary();
        auction.claimUnfilled(cycle, b);
        auction.claimUnfilled(cycle, s);
        // conservation: the auction holds nothing and escrow counters return to zero once both claims are done
        require(usdg.balanceOf(address(auction)) == 0 && r.stock.balanceOf(address(auction)) == 0, "escrow left over");
        require(auction.quoteEscrowByCycle(cycle) == 0 && auction.baseEscrowByCycle(cycle) == 0, "escrow counters zero");
        (,, uint8 futureStage,,,) = auction.cycleSummary(cycle + 10);
        require(futureStage == 0, "future cycle reports IDLE, not REFUNDED");
        require(r.stock.balanceOf(buyer) > stockBefore, "buyer received stock");
        require(usdg.balanceOf(seller) > 0, "seller received USDG");
        require(usdg.balanceOf(buyer) < usdgBefore + 100e6, "buyer paid");

        // and the pool trades again
        _calendar(1, openAt, openAt + 100_000, 2, openAt + 200_000);
        vm.warp(block.timestamp + 400);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        _swap(r, _usdgIsToken0(r), 1e6);
    }

    function test_oneAuctionPerPoolOnlyFromTheBoundFactory() external {
        PoolRef memory other = _newPool("auction2", 1000e6, 1000e6);
        require(realRegistry.auctionFor(other.id) == address(0), "no auction for the other pool yet");
        BellSharedAuctionModule module = BellSharedAuctionModule(realRegistry.auctionFactoryModule());
        vm.expectRevert(BellSharedAuctionModule.Unauthorized.selector);
        module.createAuction(other.id);
    }

    function test_cancelFreesBookSlotsAgainstZeroCapitalDoS() external {
        uint64 t = uint64(block.timestamp);
        uint64 openAt = t + 2000;
        _calendar(5, t - 1000, openAt, 1, openAt + 100_000);
        hook.refreshState(r.id);
        require(auction.armNext(), "armed");
        vm.warp(openAt - 500);
        _calendar(5, t - 1000, openAt, 1, openAt + 100_000);
        // Submit + cancel 25 times (the full maxOrders cap) must not exhaust book slots.
        for (uint256 i; i < 25; ++i) {
            vm.prank(buyer);
            uint32 id = auction.submitOrder(true, 20e6, Q96);
            vm.prank(buyer);
            auction.cancelOrder(id);
        }
        require(auction.orderCount() == 0, "all cancelled slots freed");
        // A legitimate user can still submit an order.
        vm.prank(seller);
        auction.submitOrder(false, 20e6, Q96);
        require(auction.orderCount() == 1, "legitimate order accepted after 25 cancels");
    }

    function test_armResumeArmsHaltReopenAuction() external {
        uint64 nowTs = uint64(block.timestamp);
        resumeHalt.setResume(r.assetId, 1, nowTs);
        require(auction.armResume(), "resume auction armed");
        require(auction.currentStage() == 2, "resume window is OPEN immediately");
        require(realRegistry.blocksSwaps(r.id), "swaps held during resume auction");
        require(!auction.armResume(), "duplicate armResume rejected");
    }

    function _summary() internal view returns (uint64 cycle, uint64, uint64, uint8, uint160, uint128) {
        return (auction.cycleId(), 0, 0, 0, 0, 0);
    }
}
