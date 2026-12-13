// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SiliquaAdapter} from "../../src/perps/SiliquaAdapter.sol";
import {ISiliquaOracle} from "../../src/perps/ISiliquaOracle.sol";
import {Vm} from "./PerpsBase.sol";

/// @notice Reads the live Siliqua oracle through the adapter. Skips itself without BELL_FORK_RPC.
contract PerpsForkTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant ORACLE = 0xB42CeA618e0fF2B964ED7919aef71B4ac8CA4f35;

    function test_readsTheThreeLaunchIndexes() public {
        string memory url = vm.envOr("BELL_FORK_RPC", "");
        if (bytes(url).length == 0) return;
        vm.createSelectFork(url);
        SiliquaAdapter adapter = new SiliquaAdapter(ISiliquaOracle(ORACLE));
        bytes32[3] memory ids = [keccak256("GRI-H100"), keccak256("GRI-B200"), keccak256("GRI-4090")];
        for (uint256 i; i < ids.length; ++i) {
            (bool ok, uint256 price, uint64 slot) = adapter.latest(ids[i]);
            require(ok && price > 0, "no usable print");
            require(block.timestamp < slot + 3600 + 6 hours, "oracle quiet");
            (SiliquaAdapter.Found found, uint256 again,) = adapter.priceFrom(ids[i], slot);
            require(found == SiliquaAdapter.Found.FOUND && again == price, "priceFrom");
            require(!adapter.jumped(ids[i], slot, 2_000, 3), "unexpected jump");
        }
    }
}
