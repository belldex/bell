// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PerpsClearinghouse as CH} from "../../src/perps/PerpsClearinghouse.sol";
import {PerpsVault} from "../../src/perps/PerpsVault.sol";
import {SiliquaAdapter} from "../../src/perps/SiliquaAdapter.sol";
import {ISiliquaOracle} from "../../src/perps/ISiliquaOracle.sol";

interface ForkVm {
    function prank(address) external;
    function makePersistent(address) external;
    function createSelectFork(string calldata, uint256) external returns (uint256);
    function rollFork(uint256) external;
    function envOr(string calldata, string calldata) external returns (string memory);
    function envOr(string calldata, uint256) external returns (uint256);
}

/// @notice A whole cycle on a mainnet fork: real USDG, the real Siliqua oracle and its real prints, with
/// the mainnet limits. The fork is rolled forward to let prints arrive. Skips itself without
/// BELL_ARCHIVE_RPC and BELL_FORK_BLOCKS (a start block; the next steps are BELL_FORK_STEP blocks apart).
contract PerpsForkFlowTest {
    ForkVm private constant vm = ForkVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant ORACLE = 0xB42CeA618e0fF2B964ED7919aef71B4ac8CA4f35;
    IERC20 private constant USDG = IERC20(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);
    address private constant HOLDER = 0x8366a39CC670B4001A1121B8F6A443A643e40951; // a large USDG holder
    address private constant LP = address(0x1b);
    address private constant TRADER = address(0xA11CE);

    PerpsVault private vault;
    CH private ch;
    uint256 private nextBlock;
    uint256 private step;

    function test_fullCycleWithRealPrintsAndUsdg() public {
        string memory url = vm.envOr("BELL_ARCHIVE_RPC", "");
        nextBlock = vm.envOr("BELL_FORK_BLOCKS", uint256(0));
        step = vm.envOr("BELL_FORK_STEP", uint256(0));
        if (bytes(url).length == 0 || nextBlock == 0) return;
        vm.createSelectFork(url, nextBlock);
        _deploy();
        _fund(LP, 10.04e6); // the deposit and the two execution fees
        _fund(TRADER, 5e6);

        vm.prank(LP);
        uint256 id = ch.requestDeposit(10e6);
        _fill(id);
        require(vault.assets() == 10e6, "deposit");

        vm.prank(TRADER);
        id = ch.requestOpen(0, true, 2e6, 4e6, 0);
        _fill(id);
        require(ch.position(TRADER, 0).notional == 4e6, "open");

        vm.prank(TRADER);
        id = ch.requestClose(0, 1e18);
        _fill(id);
        require(ch.position(TRADER, 0).units == 0, "close");
        require(USDG.balanceOf(TRADER) > 4.5e6, "payout");

        uint256 shares = vault.balanceOf(LP);
        vm.prank(LP);
        vault.approve(address(ch), shares);
        vm.prank(LP);
        id = ch.requestWithdraw(shares);
        // The 24 hour delay, then the hour of its print.
        for (uint256 i; i < 27; ++i) {
            _roll();
        }
        ch.executeOrder(id);
        require(USDG.balanceOf(LP) > 9.9e6, "withdraw");
        require(USDG.balanceOf(address(ch)) == ch.escrowed() + ch.totalClaimable(), "clearinghouse books");
        require(USDG.balanceOf(address(vault)) == vault.assets() + vault.insurance(), "vault books");
    }

    function _roll() private {
        nextBlock += step;
        vm.rollFork(nextBlock);
    }

    /// @dev Orders target the next hour, so two or three steps bring its print.
    function _fill(uint256 id) private {
        for (uint256 i; i < 3; ++i) {
            _roll();
        }
        ch.executeOrder(id);
    }

    function _fund(address who, uint256 amount) private {
        vm.prank(HOLDER);
        require(USDG.transfer(who, amount), "fund");
        vm.prank(who);
        USDG.approve(address(ch), type(uint256).max);
    }

    function _deploy() private {
        SiliquaAdapter adapter = new SiliquaAdapter(ISiliquaOracle(ORACLE));
        vault = new PerpsVault(USDG, 8_000);
        ch = new CH(USDG, vault, adapter, address(this), address(this));
        vault.bind(address(ch));
        ch.addMarket(_market("GRI-H100"));
        ch.addMarket(_market("GRI-B200"));
        ch.addMarket(_market("GRI-4090"));
        ch.setLimits(20_000, 100e6);
        vm.makePersistent(address(adapter));
        vm.makePersistent(address(vault));
        vm.makePersistent(address(ch));
        vm.makePersistent(address(USDG));
    }

    function _market(string memory name) private pure returns (CH.MarketConfig memory) {
        return CH.MarketConfig({
            indexId: keccak256(bytes(name)),
            maxLeverageX100: 200,
            maintenanceBps: 1_000,
            feeBps: 10,
            liquidationBps: 100,
            maxImpactBps: 50,
            maxOiShareBps: 5_000,
            maxFundingPpm: 1_000,
            borrowBasePpm: 100,
            borrowSlopePpm: 400,
            minNotional: 2e6,
            maxAccountNotional: 4e6
        });
    }
}
