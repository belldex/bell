// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PerpsBase, CH} from "./PerpsBase.sol";

contract PerpsTest is PerpsBase {
    uint256 private constant ONE = 1e18;
    uint256 private constant P = 4e6;

    function setUp() public {
        deploy();
        fundVault(1_000e6);
    }

    function _holders() private pure returns (address[] memory h) {
        h = new address[](2);
        h[0] = ALICE;
        h[1] = BOB;
    }

    // ---- two-step execution

    function test_orderFillsOnlyAtAPrintThatStartsAfterIt() public {
        uint64 current = slotNow();
        vm.prank(ALICE);
        uint256 id = ch.requestOpen(0, true, 10e6, 20e6, 0);
        uint64 slot = ch.order(id).slot;
        assertTrue(slot > block.timestamp + 59 && slot > current, "slot after request");

        vm.expectRevert(CH.NotYet.selector);
        ch.executeOrder(id);

        publish(slot, P);
        ch.executeOrder(id);
        // Alone on the long side, so the fill is pushed up by the impact.
        uint256 cap = (vault.capacity() * 5_000) / 10_000;
        CH.Position memory pos = ch.position(ALICE, 0);
        assertTrue(pos.units < (20e6 * ONE) / P, "impact applied");
        assertTrue(pos.units > (20e6 * ONE) / (P + (P * 50) / 10_000), "impact bounded");
        assertTrue(cap > 0, "cap");
        checkBooks(_holders());
    }

    function test_cancelOnlyBeforeTheSlotStarts() public {
        vm.prank(ALICE);
        uint256 id = ch.requestOpen(0, true, 10e6, 20e6, 0);
        uint256 before = usdg.balanceOf(ALICE);
        vm.prank(ALICE);
        ch.cancelOrder(id);
        assertEq(usdg.balanceOf(ALICE), before + 10e6 + 0.02e6, "margin and fee back, execution fee kept");
        assertEq(vault.reserved(), 0, "capacity freed");
        checkBooks(_holders());

        vm.prank(ALICE);
        id = ch.requestOpen(0, true, 10e6, 20e6, 0);
        vm.warp(ch.order(id).slot);
        vm.prank(ALICE);
        vm.expectRevert(CH.NotCancellable.selector);
        ch.cancelOrder(id);
    }

    function test_oneOrderPerAccountAndMarket() public {
        vm.startPrank(ALICE);
        ch.requestOpen(0, true, 10e6, 20e6, 0);
        vm.expectRevert(CH.OrderPending.selector);
        ch.requestOpen(0, true, 10e6, 20e6, 0);
        vm.stopPrank();
    }

    function test_missingPrintRollsToTheNextOne() public {
        vm.prank(ALICE);
        uint256 id = ch.requestOpen(0, true, 10e6, 20e6, 0);
        uint64 slot = ch.order(id).slot;
        vm.warp(slot + 2 * SLOT);
        oracle.publish(H100, slot + SLOT, P, 8, 3);
        // The order's own slot can still be published.
        vm.expectRevert(CH.PriceUnavailable.selector);
        ch.executeOrder(id);
        vm.warp(slot + 2 * SLOT + 1);
        ch.executeOrder(id);
        assertTrue(ch.position(ALICE, 0).units != 0, "filled at the next print");
    }

    function test_expiresWhenNothingPublishes() public {
        vm.prank(ALICE);
        uint256 id = ch.requestOpen(0, true, 10e6, 20e6, 0);
        uint64 slot = ch.order(id).slot;
        vm.warp(slot + 10 * SLOT);
        vm.expectRevert(CH.NotYet.selector);
        ch.expireOrder(id);
        uint256 before = usdg.balanceOf(ALICE);
        vm.warp(slot + 30 * SLOT);
        vm.prank(KEEPER);
        ch.expireOrder(id);
        assertEq(usdg.balanceOf(ALICE), before + 10e6 + 0.02e6, "margin and fee returned");
        checkBooks(_holders());
    }

    function test_limitAndCapsRefundInsteadOfFilling() public {
        vm.prank(ALICE);
        uint256 id = ch.requestOpen(0, true, 10e6, 20e6, P);
        uint256 before = usdg.balanceOf(ALICE);
        fill(id, P + 1e5);
        assertEq(ch.position(ALICE, 0).units, 0, "limit");
        assertEq(usdg.balanceOf(ALICE), before + 10e6 + 0.02e6, "refunded");

        vm.prank(ALICE);
        vm.expectRevert(CH.CapReached.selector);
        ch.requestOpen(0, true, 450e6, 900e6, 0);
        checkBooks(_holders());
    }

    function test_pendingOrdersHoldCapacity() public {
        // Half the capacity of a 1,000 vault is 400 per market.
        vm.prank(ALICE);
        ch.requestOpen(0, true, 150e6, 300e6, 0);
        assertEq(vault.reserved(), 300e6, "held at request");
        vm.prank(BOB);
        vm.expectRevert(CH.CapReached.selector);
        ch.requestOpen(0, false, 100e6, 200e6, 0);
    }

    function test_noMarginTopUpWhileAnIncreaseIsPending() public {
        open(ALICE, true, 10e6, 20e6, P);
        vm.startPrank(ALICE);
        ch.requestOpen(0, true, 10e6, 20e6, 0);
        vm.expectRevert(CH.OrderPending.selector);
        ch.addMargin(0, 1e6);
        vm.stopPrank();
    }

    function test_noNewOrderWhileStale() public {
        vm.warp(block.timestamp + 1 days);
        vm.prank(ALICE);
        vm.expectRevert(CH.PriceUnavailable.selector);
        ch.requestOpen(0, true, 10e6, 20e6, 0);
    }

    function test_breakerRefusesOpensAfterAJump() public {
        open(ALICE, true, 10e6, 20e6, P);
        vm.prank(BOB);
        uint256 id = ch.requestOpen(0, false, 10e6, 20e6, 0);
        fill(id, (P * 130) / 100);
        assertEq(ch.position(BOB, 0).units, 0, "refused");
    }

    // ---- money

    function test_longProfitPaysExactly() public {
        open(ALICE, true, 10e6, 20e6, P);
        CH.Position memory pos = ch.position(ALICE, 0);
        uint256 before = usdg.balanceOf(ALICE);
        uint256 exit = (P * 110) / 100;
        close(ALICE, ONE, exit);
        (, CH.MarketState memory s) = ch.market(0);
        uint256 borrow = (pos.notional * (s.cumBorrow - pos.borrowCheckpoint) + ONE - 1) / ONE;
        int256 funding = (int256(pos.notional) * (s.cumFundingLong - pos.fundingCheckpoint)) / int256(ONE);
        // Closing a lone long narrows the gap, so it fills at the print.
        int256 pnl = int256((pos.units * exit) / ONE) - int256(pos.notional);
        uint256 gross = uint256(int256(pos.margin) + pnl - funding - int256(borrow));
        uint256 fee = (pos.notional * 10) / 10_000;
        // The order's execution fee was taken at request.
        assertEq(usdg.balanceOf(ALICE), before + gross - fee - 0.02e6, "payout");
        assertEq(ch.position(ALICE, 0).units, 0, "closed");
        assertEq(vault.reserved(), 0, "reserve released");
        checkBooks(_holders());
    }

    function test_shortProfitAndLongLossGoThroughTheVault() public {
        open(ALICE, true, 10e6, 20e6, P);
        open(BOB, false, 10e6, 20e6, P);
        uint256 alice = usdg.balanceOf(ALICE);
        uint256 bob = usdg.balanceOf(BOB);
        close(ALICE, ONE, (P * 90) / 100);
        close(BOB, ONE, (P * 90) / 100);
        assertTrue(usdg.balanceOf(ALICE) - alice < 10e6 - 1.9e6, "long lost about 2");
        assertTrue(usdg.balanceOf(BOB) - bob > 10e6 + 1.8e6, "short won about 2");
        checkBooks(_holders());
    }

    function test_partialCloseAndIncrease() public {
        open(ALICE, true, 10e6, 20e6, P);
        open(ALICE, true, 10e6, 20e6, P);
        CH.Position memory pos = ch.position(ALICE, 0);
        assertEq(pos.notional, 40e6, "increased");
        close(ALICE, ONE / 4, P);
        assertEq(ch.position(ALICE, 0).notional, 30e6, "a quarter closed");
        // Leaving less than the minimum closes everything.
        close(ALICE, (ONE * 95) / 100, P);
        assertEq(ch.position(ALICE, 0).units, 0, "dust closed");
        checkBooks(_holders());
    }

    function test_marginAddAndRemove() public {
        open(ALICE, true, 10e6, 20e6, P);
        vm.prank(ALICE);
        ch.addMargin(0, 5e6);
        assertEq(ch.position(ALICE, 0).margin, 15e6, "added");

        vm.prank(ALICE);
        uint256 id = ch.requestRemoveMargin(0, 5.5e6);
        fill(id, P);
        assertEq(ch.position(ALICE, 0).margin, 15e6, "beyond the excess is refused");

        vm.prank(ALICE);
        id = ch.requestRemoveMargin(0, 4e6);
        fill(id, P);
        assertEq(ch.position(ALICE, 0).margin, 11e6, "excess removed");
        checkBooks(_holders());
    }

    function test_profitStopsAtTheCap() public {
        open(ALICE, true, 10e6, 20e6, P);
        vm.expectRevert(CH.NotCapped.selector);
        ch.closeCapped(ALICE, 0);
        // Walk up in steps under the breaker until the position doubled.
        uint256 price = P;
        while (price < P * 2 + P / 10) {
            price = (price * 118) / 100;
            publish(slotNow(), price);
        }
        uint256 before = usdg.balanceOf(ALICE);
        vm.prank(KEEPER);
        ch.closeCapped(ALICE, 0);
        uint256 got = usdg.balanceOf(ALICE) - before;
        assertTrue(got <= 30e6 - 0.02e6 && got > 29.9e6, "margin plus notional less fee");
        checkBooks(_holders());
    }

    // ---- funding and borrow

    function test_heavySidePaysAndLightSideReceives() public {
        open(ALICE, true, 100e6, 200e6, P);
        open(BOB, false, 10e6, 20e6, P);
        (, CH.MarketState memory a) = ch.market(0);
        vm.warp(block.timestamp + 1 hours);
        publish(slotNow() - SLOT, P);
        ch.accrue(0);
        (, CH.MarketState memory b) = ch.market(0);
        assertTrue(b.cumFundingLong > a.cumFundingLong, "long pays");
        assertTrue(b.cumFundingShort < a.cumFundingShort, "short receives");
        assertTrue(b.cumBorrow > a.cumBorrow, "borrow grows");
        // At most 0.10% a day of funding.
        assertTrue(uint256(b.cumFundingLong - a.cumFundingLong) * 24 <= (1e18 * 1_000) / 1e6 * 3, "bounded");
    }

    function test_noAccrualWhileStale() public {
        open(ALICE, true, 10e6, 20e6, P);
        vm.warp(block.timestamp + 10 hours);
        (, CH.MarketState memory a) = ch.market(0);
        ch.accrue(0);
        (, CH.MarketState memory b) = ch.market(0);
        assertEq(a.cumBorrow, b.cumBorrow, "stopped");
    }

    // ---- liquidation

    function test_longLiquidatesNearMinus44PercentAndGetsTheRest() public {
        open(ALICE, true, 10e6, 20e6, P);
        publish(slotNow(), (P * 85) / 100);
        publish(slotNow(), (P * 72) / 100);
        publish(slotNow(), (P * 60) / 100);
        vm.expectRevert(CH.Healthy.selector);
        ch.liquidate(ALICE, 0);
        publish(slotNow(), (P * 55) / 100);
        uint256 before = usdg.balanceOf(ALICE);
        uint256 keeper = usdg.balanceOf(KEEPER);
        vm.prank(KEEPER);
        ch.liquidate(ALICE, 0);
        assertEq(usdg.balanceOf(KEEPER) - keeper, 0.1e6, "keeper half of 1%");
        assertTrue(usdg.balanceOf(ALICE) > before, "remainder returned");
        assertEq(ch.position(ALICE, 0).units, 0, "gone");
        checkBooks(_holders());
    }

    function test_shortLiquidatesAndCancelsItsPendingOrder() public {
        open(BOB, false, 10e6, 20e6, P);
        vm.prank(BOB);
        uint256 id = ch.requestClose(0, ONE);
        publish(slotNow(), (P * 118) / 100);
        publish(slotNow(), (P * 139) / 100);
        ch.liquidate(BOB, 0);
        assertEq(ch.pendingOrder(BOB, 0), 0, "order cancelled");
        vm.expectRevert(CH.NoOrder.selector);
        ch.executeOrder(id);
        checkBooks(_holders());
    }

    function test_noLiquidationOnAJumpUntilConfirmed() public {
        open(ALICE, true, 10e6, 20e6, P);
        publish(slotNow(), P / 2);
        vm.expectRevert(CH.PriceUnavailable.selector);
        ch.liquidate(ALICE, 0);
        publish(slotNow(), P / 2);
        ch.liquidate(ALICE, 0);
    }

    function test_noLiquidationWhenStale() public {
        open(ALICE, true, 10e6, 20e6, P);
        publish(slotNow(), (P * 82) / 100);
        publish(slotNow(), (P * 67) / 100);
        publish(slotNow(), (P * 55) / 100);
        vm.warp(block.timestamp + 5 hours);
        vm.expectRevert(CH.PriceUnavailable.selector);
        ch.liquidate(ALICE, 0);
    }

    function test_settlementReturnsMarginAfterSevenSilentDays() public {
        open(ALICE, true, 10e6, 20e6, P);
        vm.expectRevert(CH.NotYet.selector);
        ch.triggerSettlement(0);
        vm.warp(block.timestamp + 8 days);
        ch.triggerSettlement(0);
        uint256 before = usdg.balanceOf(ALICE);
        ch.closeSettled(ALICE, 0);
        assertTrue(usdg.balanceOf(ALICE) - before > 9.9e6, "margin less borrow");
        vm.prank(ALICE);
        vm.expectRevert(CH.MarketClosed.selector);
        ch.requestOpen(0, true, 10e6, 20e6, 0);
        checkBooks(_holders());
    }

    function test_frozenRecipientDoesNotBlockLiquidation() public {
        open(ALICE, true, 10e6, 20e6, P);
        publish(slotNow(), (P * 82) / 100);
        publish(slotNow(), (P * 67) / 100);
        publish(slotNow(), (P * 55) / 100);
        usdg.freeze(ALICE, true);
        ch.liquidate(ALICE, 0);
        uint256 owed = ch.claimable(ALICE);
        assertTrue(owed > 0, "held for later");
        checkBooks(_holders());
        usdg.freeze(ALICE, false);
        vm.prank(ALICE);
        ch.claim();
        assertEq(ch.totalClaimable(), 0, "claimed");
    }

    // ---- vault

    function test_withdrawalWaitsADayAndCannotBeCancelled() public {
        uint256 shares = vault.balanceOf(LP);
        vm.prank(LP);
        uint256 id = ch.requestWithdraw(shares / 2);
        assertTrue(ch.order(id).slot >= block.timestamp + 24 hours, "a day");
        vm.prank(LP);
        vm.expectRevert(CH.NotCancellable.selector);
        ch.cancelOrder(id);
        vm.warp(ch.order(id).slot + SLOT + 1);
        uint256 before = usdg.balanceOf(LP);
        ch.executeOrder(id);
        assertEq(usdg.balanceOf(LP) - before, 500e6, "half back");
    }

    function test_reservedLiquidityCannotBeWithdrawn() public {
        open(ALICE, true, 150e6, 300e6, P);
        uint256 shares = vault.balanceOf(LP);
        vm.prank(LP);
        uint256 id = ch.requestWithdraw(shares);
        fill(id, P);
        assertEq(vault.balanceOf(LP), shares, "shares returned");
        assertTrue(vault.assets() >= 1_000e6, "nothing left the vault");
    }

    function test_navCountsOpenProfitAtTheOrdersPrint() public {
        open(ALICE, true, 50e6, 100e6, P);
        vm.prank(BOB);
        uint256 id = ch.requestDeposit(1_000e6);
        fill(id, (P * 110) / 100);
        // Traders are up about 10 USDG, so a newcomer gets more than one share per USDG of book.
        assertTrue(vault.balanceOf(BOB) > 1_000e18, "priced net of open profit");
        checkBooks(_holders());
    }

    // ---- roles

    function test_guardianPausesOpensButNotCloses() public {
        open(ALICE, true, 10e6, 20e6, P);
        vm.prank(GUARDIAN);
        ch.setOpenPaused(true);
        vm.prank(BOB);
        vm.expectRevert(CH.MarketClosed.selector);
        ch.requestOpen(0, false, 10e6, 20e6, 0);
        close(ALICE, ONE, P);
        vm.prank(GUARDIAN);
        vm.expectRevert(CH.NotGuardian.selector);
        ch.setOpenPaused(false);
    }

    function test_parameterBounds() public {
        CH.MarketConfig memory c = config(keccak256("GRI-B200"));
        c.maxLeverageX100 = 301;
        vm.expectRevert(CH.BadParam.selector);
        ch.addMarket(c);
        vm.prank(ALICE);
        vm.expectRevert(CH.NotAdmin.selector);
        ch.addMarket(config(keccak256("GRI-B200")));
    }
}
