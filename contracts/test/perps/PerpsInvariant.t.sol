// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PerpsBase, CH} from "./PerpsBase.sol";

/// @dev Random traders, LPs, keepers and prices. Every action is guarded so the handler never reverts.
contract PerpsHandler is PerpsBase {
    uint256 public price = 4e6;
    address[] public traders;
    uint256[] private pending;
    uint256 public fills;
    uint256 public liquidations;

    function init() external {
        deploy();
        fundVault(2_000e6);
        traders.push(ALICE);
        traders.push(BOB);
    }

    function books() external view {
        checkBooks(traders);
    }

    function core() external view returns (CH, uint256) {
        return (ch, vault.reserved());
    }

    function capacityNow() external view returns (uint256) {
        return vault.capacity();
    }

    function open(uint256 who, bool isLong, uint256 margin, uint256 notional) external {
        address t = traders[who % traders.length];
        if (ch.pendingOrder(t, 0) != 0) return;
        CH.Position memory p = ch.position(t, 0);
        if (p.units != 0) isLong = p.isLong;
        notional = 2e6 + (notional % 600e6);
        margin = (notional + 1) / 2 + (margin % notional);
        vm.prank(t);
        try ch.requestOpen(0, isLong, margin, notional, 0) returns (uint256 id) {
            pending.push(id);
        } catch {}
    }

    function close(uint256 who, uint256 fraction) external {
        address t = traders[who % traders.length];
        if (ch.pendingOrder(t, 0) != 0 || ch.position(t, 0).units == 0) return;
        vm.prank(t);
        pending.push(ch.requestClose(0, 1 + (fraction % 1e18)));
    }

    function removeMargin(uint256 who, uint256 amount) external {
        address t = traders[who % traders.length];
        CH.Position memory p = ch.position(t, 0);
        if (ch.pendingOrder(t, 0) != 0 || p.units == 0 || p.margin == 0) return;
        vm.prank(t);
        pending.push(ch.requestRemoveMargin(0, 1 + (amount % p.margin)));
    }

    function addMargin(uint256 who, uint256 amount) external {
        address t = traders[who % traders.length];
        if (ch.position(t, 0).units == 0) return;
        vm.prank(t);
        try ch.addMargin(0, 1 + (amount % 50e6)) {} catch {}
    }

    function deposit(uint256 amount) external {
        vm.prank(LP);
        pending.push(ch.requestDeposit(1 + (amount % 500e6)));
    }

    function withdraw(uint256 amount) external {
        uint256 held = vault.balanceOf(LP);
        if (held == 0) return;
        vm.prank(LP);
        pending.push(ch.requestWithdraw(1 + (amount % held)));
    }

    /// @dev One hour passes and a print is published, moving at most 19% so the breaker stays quiet
    /// often enough, sometimes more.
    function tick(uint256 move) external {
        uint256 pct = 70 + (move % 61);
        price = (price * pct) / 100;
        if (price < 1e5) price = 1e5;
        if (price > 1e9) price = 1e9;
        uint64 slot = slotNow();
        vm.warp(slot + HOUR + 60);
        oracle.publish(H100, slot, price, 8, 3);
    }

    function cancel(uint256 index) external {
        if (pending.length == 0) return;
        uint256 id = pending[index % pending.length];
        address owner = ch.order(id).owner;
        if (owner == address(0)) return;
        vm.prank(owner);
        try ch.cancelOrder(id) {} catch {}
    }

    function execute(uint256 index) external {
        if (pending.length == 0) return;
        uint256 i = index % pending.length;
        uint256 id = pending[i];
        CH.Order memory o = ch.order(id);
        if (o.owner != address(0)) {
            try ch.executeOrder(id) {
                ++fills;
            } catch {
                return;
            }
        }
        pending[i] = pending[pending.length - 1];
        pending.pop();
    }

    function liquidate(uint256 who) external {
        address t = traders[who % traders.length];
        if (ch.position(t, 0).units == 0) return;
        try ch.liquidate(t, 0) {
            ++liquidations;
        } catch {}
    }

    function closeCapped(uint256 who) external {
        address t = traders[who % traders.length];
        if (ch.position(t, 0).units == 0) return;
        try ch.closeCapped(t, 0) {} catch {}
    }
}

contract PerpsInvariantTest is PerpsBase {
    PerpsHandler private handler;

    function setUp() public {
        handler = new PerpsHandler();
        handler.init();
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(handler);
    }

    function targetSelectors() public view returns (FuzzSelector[] memory s) {
        s = new FuzzSelector[](1);
        bytes4[] memory f = new bytes4[](11);
        f[0] = PerpsHandler.open.selector;
        f[1] = PerpsHandler.close.selector;
        f[2] = PerpsHandler.removeMargin.selector;
        f[3] = PerpsHandler.addMargin.selector;
        f[4] = PerpsHandler.deposit.selector;
        f[5] = PerpsHandler.withdraw.selector;
        f[6] = PerpsHandler.tick.selector;
        f[7] = PerpsHandler.execute.selector;
        f[8] = PerpsHandler.liquidate.selector;
        f[9] = PerpsHandler.closeCapped.selector;
        f[10] = PerpsHandler.cancel.selector;
        s[0] = FuzzSelector(address(handler), f);
    }

    struct FuzzSelector {
        address addr;
        bytes4[] selectors;
    }

    /// Escrow, margins and claims are all there; vault balance matches its books; reserve matches
    /// open notional.
    function invariant_booksBalance() public view {
        handler.books();
    }
}
