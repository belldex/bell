// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PerpsClearinghouse as CH} from "../../src/perps/PerpsClearinghouse.sol";
import {PerpsVault} from "../../src/perps/PerpsVault.sol";
import {SiliquaAdapter} from "../../src/perps/SiliquaAdapter.sol";
import {MockSiliquaOracle} from "../../src/perps/testnet/MockSiliquaOracle.sol";
import {PerpsTestUSDG} from "../../src/perps/testnet/PerpsTestUSDG.sol";

interface Vm {
    function warp(uint256) external;
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert() external;
    function expectRevert(bytes4) external;
    function envOr(string calldata, string calldata) external returns (string memory);
    function createSelectFork(string calldata) external returns (uint256);
    function readFile(string calldata) external view returns (string memory);
    function writeFile(string calldata, string calldata) external;
    function parseJsonUintArray(string calldata, string calldata) external pure returns (uint256[] memory);
}

/// @dev A test USDG that can refuse transfers to one address, like a frozen account.
contract FreezableUSDG is PerpsTestUSDG {
    mapping(address => bool) public frozen;

    function freeze(address who, bool value) external {
        frozen[who] = value;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!frozen[to], "frozen");
        super._update(from, to, value);
    }
}

abstract contract PerpsBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    bytes32 internal constant H100 = keccak256("GRI-H100");
    uint64 internal constant HOUR = 3600;
    uint256 internal constant T0 = 1_797_100_000 - (1_797_100_000 % 3600);

    FreezableUSDG internal usdg;
    MockSiliquaOracle internal oracle;
    SiliquaAdapter internal adapter;
    PerpsVault internal vault;
    CH internal ch;

    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant LP = address(0x1b);
    address internal constant KEEPER = address(0xEE);
    address internal constant GUARDIAN = address(0x6A);

    function assertTrue(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    function assertEq(uint256 a, uint256 b, string memory why) internal pure {
        require(a == b, why);
    }

    function config(bytes32 indexId) internal pure returns (CH.MarketConfig memory) {
        return CH.MarketConfig({
            indexId: indexId,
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
            maxAccountNotional: 1_000e6
        });
    }

    function deploy() internal {
        vm.warp(T0 + 100);
        usdg = new FreezableUSDG();
        oracle = new MockSiliquaOracle(address(this));
        adapter = new SiliquaAdapter(oracle);
        vault = new PerpsVault(IERC20(address(usdg)), 8_000);
        ch = new CH(IERC20(address(usdg)), vault, adapter, address(this), GUARDIAN);
        vault.bind(address(ch));
        ch.addMarket(config(H100));
        seedPrint();
        address[4] memory who = [ALICE, BOB, LP, KEEPER];
        for (uint256 i; i < who.length; ++i) {
            usdg.mint(who[i], 100_000e6);
            vm.startPrank(who[i]);
            usdg.approve(address(ch), type(uint256).max);
            vault.approve(address(ch), type(uint256).max);
            vm.stopPrank();
        }
    }

    /// @dev A first print, so the market is live.
    function seedPrint() internal virtual {
        oracle.publish(H100, uint64(T0 - HOUR), 4e6, 8, 3);
    }

    function slotNow() internal view returns (uint64) {
        return uint64(block.timestamp - (block.timestamp % HOUR));
    }

    /// @dev Moves to the end of `slot` and publishes it.
    function publish(uint64 slot, uint256 price) internal {
        if (block.timestamp < slot + HOUR) vm.warp(slot + HOUR + 60);
        oracle.publish(H100, slot, price, 8, 3);
    }

    /// @dev Publishes the order's own slot at `price` and executes it.
    function fill(uint256 orderId, uint256 price) internal {
        uint64 slot = ch.order(orderId).slot;
        publish(slot, price);
        vm.prank(KEEPER);
        ch.executeOrder(orderId);
    }

    function fundVault(uint256 amount) internal {
        vm.prank(LP);
        uint256 id = ch.requestDeposit(amount);
        vm.warp(ch.order(id).slot + HOUR + 60);
        ch.executeOrder(id);
    }

    function open(address who, bool isLong, uint256 margin, uint256 notional, uint256 price) internal {
        vm.prank(who);
        uint256 id = ch.requestOpen(0, isLong, margin, notional, 0);
        fill(id, price);
    }

    function close(address who, uint256 fraction, uint256 price) internal {
        vm.prank(who);
        uint256 id = ch.requestClose(0, fraction);
        fill(id, price);
    }

    function checkBooks(address[] memory holders) internal view {
        uint256 margins;
        uint256 notional;
        for (uint256 i; i < holders.length; ++i) {
            CH.Position memory p = ch.position(holders[i], 0);
            margins += p.margin;
            notional += p.notional;
        }
        (, CH.MarketState memory s) = ch.market(0);
        assertEq(s.margin, margins, "market margin");
        assertEq(s.longNotional + s.shortNotional, notional, "market notional");
        assertEq(vault.reserved(), notional + s.pendingNotional, "reserved");
        assertEq(usdg.balanceOf(address(ch)), margins + ch.escrowed() + ch.totalClaimable(), "clearinghouse balance");
        assertEq(usdg.balanceOf(address(vault)), vault.assets() + vault.insurance(), "vault balance");
    }
}
