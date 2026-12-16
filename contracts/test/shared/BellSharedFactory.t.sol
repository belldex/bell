// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture, SToken} from "./SharedFixture.sol";
import {BellSharedFactory} from "../../src/v7/BellSharedFactory.sol";

/// @notice Factory governance of the minimum seed: bounded, delayed, governance-only, never retroactive.
contract BellSharedFactoryTest is SharedFixture {
    BellSharedFactory internal factory;
    address internal recipient = address(0xFEE);

    function setUp() external {
        predictFactory = true;
        _baseSetup(false);
        // the factory's constructor reverts with one error for every precondition; check them here so a failure names itself
        require(vm.getNonce(address(this)) > 0, "nonce");
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        require(hook.factory() == next, "the hook was built for a different factory address than the next CREATE address");
        require(address(pm.poolManager()) == address(hook.poolManager()), "position manager and hook disagree on the pool manager");
        require(hook.positionManager() == address(pm), "hook position manager");
        require(address(usdg).code.length != 0 && address(safety).code.length != 0, "dependencies have code");
        factory = new BellSharedFactory(hook, address(pm), address(usdg), recipient, address(safety), address(0));
        require(address(factory) == hook.factory(), "factory prediction");
    }

    function test_constants() external view {
        require(factory.serviceFee() == 49e6, "fee 49 USDG");
        require(factory.minSeedUsdg() == 20e6, "start 20 USDG");
        require(factory.minSeedFloor() == 10e6 && factory.minSeedCeil() == 1000e6, "range");
        require(factory.serviceRecipient() == recipient, "recipient");
    }

    function test_onlyGovernanceCanQueueAndCancel() external {
        vm.expectRevert(BellSharedFactory.Unauthorized.selector);
        factory.queueMinSeed(200e6);
        vm.prank(governance);
        factory.queueMinSeed(200e6);
        vm.expectRevert(BellSharedFactory.Unauthorized.selector);
        factory.cancelMinSeed();
    }

    function test_rangeIsEnforcedAtTheEdges() external {
        vm.startPrank(governance);
        vm.expectRevert(BellSharedFactory.BadMinSeed.selector);
        factory.queueMinSeed(10e6 - 1);
        vm.expectRevert(BellSharedFactory.BadMinSeed.selector);
        factory.queueMinSeed(1000e6 + 1);
        vm.expectRevert(BellSharedFactory.BadMinSeed.selector);
        factory.queueMinSeed(20e6); // unchanged value
        factory.queueMinSeed(10e6);
        vm.stopPrank();
    }

    function test_delayIsTwoDaysThenAnyoneCanApply() external {
        vm.prank(governance);
        factory.queueMinSeed(250e6);
        vm.expectRevert(BellSharedFactory.MinSeedNotReady.selector);
        factory.applyMinSeed();
        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(BellSharedFactory.MinSeedNotReady.selector);
        factory.applyMinSeed();
        vm.warp(block.timestamp + 1);
        vm.prank(address(0xCAFE));
        factory.applyMinSeed();
        require(factory.minSeedUsdg() == 250e6, "applied");
        (uint128 v,,) = factory.pendingMinSeed();
        require(v == 0, "cleared");
    }

    /// @dev The planned path after launch: the minimum starts at 20 USDG and governance raises it back to 100.
    function test_governanceRaisesTheMinimumFromTwentyToOneHundredAfterTwoDays() external {
        require(factory.minSeedUsdg() == 20e6, "start");
        vm.prank(governance);
        factory.queueMinSeed(100e6);
        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(BellSharedFactory.MinSeedNotReady.selector);
        factory.applyMinSeed();
        require(factory.minSeedUsdg() == 20e6, "still 20 during the delay");
        vm.warp(block.timestamp + 1);
        factory.applyMinSeed();
        require(factory.minSeedUsdg() == 100e6, "100 after two days");
    }

    function test_cancelAndExpiry() external {
        vm.prank(governance);
        factory.queueMinSeed(300e6);
        vm.prank(governance);
        factory.cancelMinSeed();
        vm.expectRevert(BellSharedFactory.NoPendingMinSeed.selector);
        factory.applyMinSeed();

        vm.prank(governance);
        factory.queueMinSeed(300e6);
        vm.warp(block.timestamp + 2 days + 7 days + 1);
        vm.expectRevert(BellSharedFactory.MinSeedExpired.selector);
        factory.applyMinSeed();
        factory.cancelExpiredMinSeed(); // anyone clears a lapsed proposal
        require(factory.minSeedUsdg() == 20e6, "unchanged");
    }

    function test_onlyOnePendingAtATime() external {
        vm.startPrank(governance);
        factory.queueMinSeed(300e6);
        vm.expectRevert(BellSharedFactory.BadMinSeed.selector);
        factory.queueMinSeed(400e6);
        vm.stopPrank();
    }
}
