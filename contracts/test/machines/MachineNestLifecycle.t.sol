// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {NestLifecycleTest} from "../nest/NestLifecycle.t.sol";
import {NestAccount} from "../../src/nest/NestAccount.sol";
import {NestTypes} from "../../src/nest/NestTypes.sol";
import {MachineDepositFactory} from "../../src/machines/MachineDepositFactory.sol";
import {MachineDeposit} from "../../src/machines/MachineDeposit.sol";
import {MockHephAccount, MockHephRegistry} from "./MachineDeposit.t.sol";

/// @notice Runs a machine's money through the REAL Nest contracts (NestFactory, NestAccount, NestCloseRouter, BellClosingAuction) on the
///         local harness the Nest suite uses: machine pays the deposit address, anyone sweeps, Nest buys at the close, or refunds on a
///         halted close. Only HEPH's registry and account are stand-ins here; the fork test covers the real ones.
contract MachineNestLifecycleTest is NestLifecycleTest {
    MachineDepositFactory internal machines;
    MockHephRegistry internal hephRegistry;
    MockHephAccount internal robot;
    address internal constant ADMIN = address(0xADD1);
    address internal constant KEEPER = address(0x4EE9);

    NestAccount internal aliceNest;
    MachineDeposit internal deposit;

    function _setupMachine() internal {
        hephRegistry = new MockHephRegistry();
        machines = new MachineDepositFactory(address(usdg), address(hephRegistry), address(factory), ADMIN, 1e6, 25e6, 1000e6);
        robot = new MockHephAccount(alice);
        hephRegistry.set(address(robot), alice);
        vm.prank(ADMIN);
        machines.setAllowed(alice, true);

        // Alice's own Nest: NVDA 100%, 5 USDG every trading day. She never deposits into it herself.
        vm.prank(alice);
        aliceNest = NestAccount(factory.create(aliceCommit, aliceRecovery, 64));
        address[] memory assets = new address[](1);
        assets[0] = address(nvda);
        uint16[] memory weights = new uint16[](1);
        weights[0] = 10_000;
        vm.prank(alice);
        aliceNest.setPlan(NestTypes.Plan({contributionUsdg: 5_000_000, cadence: NestTypes.CADENCE_DAILY, assets: assets, weightsBps: weights, driftBps: 0}));

        vm.prank(alice);
        deposit = MachineDeposit(machines.registerMachine(address(robot)));
        // the HEPH machine pays its deposit address with a plain USDG transfer
        usdg.mint(address(deposit), 20_000_000);
        vm.prank(KEEPER);
        require(deposit.sweep() == 20_000_000, "swept");
    }

    // claim 1 and 3: the money reaches the owner's own Nest and the stock bought at the close lands there, nowhere else
    function test_machine_claim3_stockBoughtAtTheCloseLandsInTheOwnersNest() public {
        _setupMachine();
        require(usdg.balanceOf(address(aliceNest)) == 20_000_000, "nest holds the swept USDG");

        uint128 nvdaPx = 100e18;
        uint128 antPx = 50e18;
        _armDay(DAY1_OPEN, DAY1_CLOSE, nvdaPx, antPx);
        _openWindow(DAY1_CLOSE, nvdaPx, antPx);
        vm.prank(specialist);
        nvdaAuction.submitOrder(false, 50 ether, _price18ToQ96(nvdaPx));

        address[] memory accounts = new address[](1);
        accounts[0] = address(aliceNest);
        uint64 cycle = nvdaAuction.cycleId();
        router.submitBatch(address(nvda), accounts, _price18ToQ96(101e18), _price18ToQ96(99e18));
        vm.warp(DAY1_CLOSE + 5);
        nvdaAuction.settle();
        router.distributeBatch(address(nvda), cycle);

        // 5 USDG bought at $100 less the 5 bps fee: about 0.049975 NVDA, all in Alice's Nest
        assertApproxEqAbs(nvda.balanceOf(address(aliceNest)), 0.049975 ether, 2e12);
        require(nvda.balanceOf(address(robot)) == 0, "machine holds no stock");
        require(nvda.balanceOf(address(deposit)) == 0, "deposit holds no stock");
        require(nvda.balanceOf(ADMIN) == 0 && nvda.balanceOf(KEEPER) == 0, "nobody else holds stock");
        require(usdg.balanceOf(address(aliceNest)) == 15_000_000, "only the plan's 5 USDG was spent");
        require(usdg.balanceOf(address(deposit)) == 0 && usdg.balanceOf(address(robot)) == 0, "no USDG elsewhere");
    }

    // claim 5: a halted close buys nothing and Nest refunds in full (the deposit contract never buys; Nest decides)
    function test_machine_claim5_haltedCloseBuysNothing() public {
        _setupMachine();
        uint128 nvdaPx = 100e18;
        uint128 antPx = 50e18;
        _armDay(DAY1_OPEN, DAY1_CLOSE, nvdaPx, antPx);
        _openWindow(DAY1_CLOSE, nvdaPx, antPx);
        vm.prank(specialist);
        nvdaAuction.submitOrder(false, 10 ether, _price18ToQ96(nvdaPx));

        address[] memory accounts = new address[](1);
        accounts[0] = address(aliceNest);
        uint64 cycle = nvdaAuction.cycleId();
        router.submitBatch(address(nvda), accounts, _price18ToQ96(101e18), _price18ToQ96(99e18));
        haltRegistry.setHalted(NVDA_ID, true, DAY1_CLOSE - 120, DAY1_CLOSE + 1 hours);
        vm.warp(DAY1_CLOSE + 5);
        nvdaAuction.settle();
        router.distributeBatch(address(nvda), cycle);

        require(nvda.balanceOf(address(aliceNest)) == 0, "no stock on a halted close");
        require(usdg.balanceOf(address(aliceNest)) == 20_000_000, "USDG refunded in full");
        require(usdg.balanceOf(feeRecipient) == 0, "no fee");
    }

    // a deposit below the plan's contribution waits: Nest skips the day instead of buying less (the owner sets the plan to match)
    function test_machine_smallDepositWaitsForTheNextSweep() public {
        _setupMachine();
        // spend the Nest down to below one contribution by withdrawing nothing: instead use a second Nest that only got 2 USDG
        vm.prank(bob);
        NestAccount bobNest = NestAccount(factory.create(bobCommit, bobRecovery, 64));
        address[] memory assets = new address[](1);
        assets[0] = address(nvda);
        uint16[] memory weights = new uint16[](1);
        weights[0] = 10_000;
        vm.prank(bob);
        bobNest.setPlan(NestTypes.Plan({contributionUsdg: 5_000_000, cadence: NestTypes.CADENCE_DAILY, assets: assets, weightsBps: weights, driftBps: 0}));
        usdg.mint(address(bobNest), 2_000_000); // what a 2 USDG sweep would leave there

        _armDay(DAY1_OPEN, DAY1_CLOSE, 100e18, 50e18);
        _openWindow(DAY1_CLOSE, 100e18, 50e18);
        address[] memory accounts = new address[](1);
        accounts[0] = address(bobNest);
        uint64 cycle = nvdaAuction.cycleId();
        router.submitBatch(address(nvda), accounts, _price18ToQ96(101e18), _price18ToQ96(99e18));
        vm.warp(DAY1_CLOSE + 5);
        nvdaAuction.settle();
        router.distributeBatch(address(nvda), cycle);
        require(nvda.balanceOf(address(bobNest)) == 0, "nothing bought below the plan's contribution");
        require(usdg.balanceOf(address(bobNest)) == 2_000_000, "the 2 USDG is still there");
    }
}
