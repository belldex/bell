// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PerpsBase, CH} from "./PerpsBase.sol";
import {PerpsHandler} from "./PerpsInvariant.t.sol";

/// @dev Replays the published GRI history through the contracts and checks that the books still
/// balance and that everyone can get out at the end.
contract PerpsReplayTest is PerpsBase {
    uint256 private constant ONE = 1e18;
    string private report;

    /// The replay publishes real history instead.
    function seedPrint() internal override {}

    function _replay(string memory slug) private {
        string memory json = vm.readFile(string.concat("../evidence/perps/history-", slug, ".json"));
        uint256[] memory hoursAt = vm.parseJsonUintArray(json, ".hours");
        uint256[] memory prices = vm.parseJsonUintArray(json, ".prices");

        // The history is hourly and slots are ten minutes, so time runs six times faster here.
        // It is also moved to after the deployment, since a chain's clock never runs backwards.
        uint256 first = hoursAt[0];
        for (uint256 i; i < hoursAt.length; ++i) {
            hoursAt[i] = T0 + 1 days + (hoursAt[i] - first) / 6;
        }

        deploy();
        // Start the clock just before the first recorded hour.
        vm.warp(hoursAt[0] - 2 * SLOT);
        fundVault(10e6);
        address[] memory holders = new address[](2);
        holders[0] = ALICE;
        holders[1] = BOB;

        uint256 start = usdg.balanceOf(ALICE) + usdg.balanceOf(BOB);
        uint256 trades;
        for (uint256 i; i < prices.length; ++i) {
            uint64 slot = uint64(hoursAt[i]);
            vm.warp(slot + SLOT + 60);
            oracle.publish(H100, slot, prices[i], 8, 3);

            _executeDue(ALICE);
            _executeDue(BOB);
            // Alice follows the last move, Bob fades it; each holds for a day.
            if (i > 0 && prices[i] != prices[i - 1]) {
                bool up = prices[i] > prices[i - 1];
                _flip(ALICE, up);
                _flip(BOB, !up);
                trades += _tryOpen(ALICE, up);
                trades += _tryOpen(BOB, !up);
            } else if (i % 24 == 23) {
                _tryClose(ALICE);
                _tryClose(BOB);
            }
            checkBooks(holders);
        }

        uint64 last = uint64(hoursAt[prices.length - 1]);
        for (uint256 n; n < 8; ++n) {
            _executeDue(ALICE);
            _executeDue(BOB);
            _tryClose(ALICE);
            _tryClose(BOB);
            last += SLOT;
            vm.warp(last + SLOT + 60);
            oracle.publish(H100, last, prices[prices.length - 1], 8, 3);
        }
        _executeDue(ALICE);
        _executeDue(BOB);
        checkBooks(holders);
        assertEq(vault.reserved(), 0, "everything closed");

        assertTrue(trades > 0, "history produced trades");
        uint256 end = usdg.balanceOf(ALICE) + usdg.balanceOf(BOB);
        report = string.concat(
            slug,
            ": opens=",
            _text(trades),
            " vaultAssets=",
            _text(vault.assets()),
            " insurance=",
            _text(vault.insurance()),
            " tradersPaid=",
            _text(start > end ? start - end : 0),
            " tradersWon=",
            _text(end > start ? end - start : 0)
        );
    }

    function _executeDue(address who) private {
        uint256 id = ch.pendingOrder(who, 0);
        if (id != 0 && block.timestamp >= ch.order(id).slot + SLOT) {
            // An order whose print never came is returned, as the keeper would do.
            try ch.executeOrder(id) {}
            catch {
                try ch.expireOrder(id) {} catch {}
            }
        }
    }

    function _tryOpen(address who, bool isLong) private returns (uint256) {
        CH.Position memory p = ch.position(who, 0);
        if (ch.pendingOrder(who, 0) != 0) return 0;
        if (p.units != 0) return 0;
        vm.prank(who);
        // Refused while the history has a gap: the market is stale then.
        try ch.requestOpen(0, isLong, 1e6, 2e6, 0) {
            return 1;
        } catch {
            return 0;
        }
    }

    function _flip(address who, bool wanted) private {
        CH.Position memory p = ch.position(who, 0);
        if (p.units != 0 && p.isLong != wanted) _tryClose(who);
    }

    function _tryClose(address who) private {
        if (ch.pendingOrder(who, 0) != 0 || ch.position(who, 0).units == 0) return;
        vm.prank(who);
        ch.requestClose(0, ONE);
    }

    function test_replayH100() public {
        _replay("h100");
        vm.writeFile("../evidence/perps/replay-h100.txt", report);
    }

    function test_replayB200() public {
        _replay("b200");
        vm.writeFile("../evidence/perps/replay-b200.txt", report);
    }

    function test_replay4090() public {
        _replay("4090");
        vm.writeFile("../evidence/perps/replay-4090.txt", report);
    }

    function _text(uint256 v) private pure returns (string memory) {
        if (v == 0) return "0";
        uint256 n;
        for (uint256 t = v; t != 0; t /= 10) ++n;
        bytes memory out = new bytes(n);
        for (uint256 t = v; t != 0; t /= 10) out[--n] = bytes1(uint8(48 + (t % 10)));
        return string(out);
    }
}

/// @dev Makes sure the random handler really reaches fills and liquidations.
contract PerpsHandlerReachTest {
    function test_handlerReachesTradesAndLiquidations() public {
        PerpsHandler h = new PerpsHandler();
        h.init();
        uint256 seed = 7;
        for (uint256 i; i < 1_500; ++i) {
            seed = uint256(keccak256(abi.encode(seed)));
            uint256 pick = seed % 8;
            uint256 a = seed >> 8;
            uint256 b = seed >> 40;
            if (pick == 0) h.open(a, a % 2 == 0, b, seed >> 72);
            else if (pick == 1) h.close(a, b);
            else if (pick == 2) h.deposit(b);
            else if (pick == 3) h.liquidate(a);
            else if (pick == 4) h.execute(a);
            else if (pick == 5) h.execute(b);
            else h.tick(a);
            h.books();
        }
        require(h.fills() > 50, "fills");
        require(h.liquidations() > 0, "liquidations");
    }
}
