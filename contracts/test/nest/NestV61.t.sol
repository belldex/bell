// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {NestLifecycleTest} from "./NestLifecycle.t.sol";
import {NestFactory} from "../../src/nest/NestFactory.sol";
import {NestAccount} from "../../src/nest/NestAccount.sol";
import {NestCloseRouter} from "../../src/nest/NestCloseRouter.sol";
import {NestFactoryV61} from "../../src/nest/NestFactoryV61.sol";
import {NestCloseRouterV61} from "../../src/nest/NestCloseRouterV61.sol";
import {NestTypes} from "../../src/nest/NestTypes.sol";

/// @notice Runs every v6 lifecycle test again on the v6.1 factory and router, then the cases v6.1 exists for.
/// The keeper is this test contract.
contract NestV61Test is NestLifecycleTest {
    function setUp() public virtual override {
        super.setUp();
        // Same selectors as v6, so the inherited tests can drive it through the v6 types.
        factory = NestFactory(
            address(
                new NestFactoryV61(
                    address(usdg), address(closeRegistry), address(assetRegistry), address(verifier),
                    feeRecipient, 5_000_000_000, address(this)
                )
            )
        );
        router = NestCloseRouter(address(factory.ROUTER()));
    }

    function _plain(address owner, uint256 contribution) internal returns (NestAccount n) {
        vm.prank(owner);
        n = NestAccount(factory.create(keccak256(abi.encode(owner)), address(0x1234), 64));
        address[] memory assets = new address[](1);
        assets[0] = address(nvda);
        uint16[] memory w = new uint16[](1);
        w[0] = 10_000;
        vm.prank(owner);
        n.setPlan(
            NestTypes.Plan({
                contributionUsdg: contribution, cadence: NestTypes.CADENCE_WEEKLY, assets: assets, weightsBps: w, driftBps: 0
            })
        );
        usdg.mint(address(n), contribution);
    }

    function _threeAndSettle(uint256 a, uint256 b, uint256 c, uint256 sellSize) internal returns (address[] memory acc) {
        acc = new address[](3);
        acc[0] = address(_plain(address(0xC1), a));
        acc[1] = address(_plain(address(0xC2), b));
        acc[2] = address(_plain(address(0xC3), c));
        _armDay(DAY1_OPEN, DAY1_CLOSE, 100e18, 50e18);
        _openWindow(DAY1_CLOSE, 100e18, 50e18);
        vm.prank(specialist);
        nvdaAuction.submitOrder(false, uint128(sellSize), _price18ToQ96(100e18));
        uint64 cycle = nvdaAuction.cycleId();
        router.submitBatch(address(nvda), acc, _price18ToQ96(101e18), 0);
        vm.warp(DAY1_CLOSE + 5);
        nvdaAuction.settle();
        router.distributeBatch(address(nvda), cycle);
    }

    function _in(uint256 v, uint256 lo, uint256 hi) internal pure returns (uint256) {
        return lo + (v % (hi - lo + 1));
    }

    function test_v61_dustLastWithPartialFillDistributes() public {
        address[] memory acc = _threeAndSettle(100_000_000, 200_000_000, 1, 0.01 ether);
        assertEq(usdg.balanceOf(address(router)), 0);
        assertEq(nvda.balanceOf(address(router)), 0);
        assertLe(usdg.balanceOf(acc[2]), 1);
    }

    function testFuzz_v61_neverLocksAndKeepsNothing(uint64 a, uint64 b, uint64 c, uint64 sell) public {
        uint256 x = _in(a, 1, 500_000_000);
        uint256 y = _in(b, 1, 500_000_000);
        uint256 z = _in(c, 1, 500_000_000);
        address[] memory acc = _threeAndSettle(x, y, z, _in(sell, 1e12, 20 ether));
        assertEq(usdg.balanceOf(address(router)), 0, "usdg left");
        assertEq(nvda.balanceOf(address(router)), 0, "nvda left");
        assertLe(usdg.balanceOf(acc[0]), x);
        assertLe(usdg.balanceOf(acc[1]), y);
        assertLe(usdg.balanceOf(acc[2]), z);
    }

    function test_v61_emptyBatchReverts() public {
        _armDay(DAY1_OPEN, DAY1_CLOSE, 100e18, 50e18);
        _openWindow(DAY1_CLOSE, 100e18, 50e18);
        vm.expectRevert(NestCloseRouterV61.EmptyBatch.selector);
        router.submitBatch(address(nvda), new address[](0), 0, 0);
    }

    function test_v61_strangerWaitsForTheLastThreeMinutes() public {
        address[] memory acc = new address[](1);
        acc[0] = address(_plain(address(0xC1), 1_000_000));
        _armDay(DAY1_OPEN, DAY1_CLOSE, 100e18, 50e18);
        _openWindow(DAY1_CLOSE, 100e18, 50e18);
        uint160 limit = _price18ToQ96(101e18);

        vm.prank(address(0xBAD));
        vm.expectRevert(NestCloseRouterV61.KeeperOnly.selector);
        router.submitBatch(address(nvda), acc, limit, 0);

        vm.warp(DAY1_CLOSE - 180);
        nvdaRef.setPrice(100e18, uint64(block.timestamp));
        vm.prank(address(0xBAD));
        router.submitBatch(address(nvda), acc, limit, 0);
    }
}
