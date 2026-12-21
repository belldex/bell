// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {MachineDepositFactory} from "../../src/machines/MachineDepositFactory.sol";
import {MachineDeposit} from "../../src/machines/MachineDeposit.sol";
import {IHephMachineRegistry} from "../../src/machines/IMachineSources.sol";

interface Vm {
    function warp(uint256) external;
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert(bytes4) external;
    function expectPartialRevert(bytes4) external;
}

contract MockUsdg is ERC20 {
    constructor() ERC20("USDG", "USDG") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockStock is ERC20 {
    constructor() ERC20("NVDA", "NVDA") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockHephAccount {
    address public owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function setOwner(address owner_) external {
        owner = owner_;
    }
}

contract MockHephRegistry {
    mapping(address => bytes32) public machineIdOf;
    mapping(bytes32 => IHephMachineRegistry.Machine) private _m;

    function set(address account, address operator) external {
        bytes32 id = keccak256(abi.encode(account));
        machineIdOf[account] = id;
        _m[id] = IHephMachineRegistry.Machine(account, operator, address(0xBEEF), bytes32(0), 1, 1, 0, true, false);
    }

    function getMachine(bytes32 id) external view returns (IHephMachineRegistry.Machine memory) {
        return _m[id];
    }
}

contract MockNestAccount {
    ERC20 public immutable usdg;
    bool public hasActivePlan = true;
    uint256 public ACCOUNT_CAP_USDG = 5_000e6;

    constructor(ERC20 usdg_) {
        usdg = usdg_;
    }

    function setPlan(bool on) external {
        hasActivePlan = on;
    }

    function setCap(uint256 cap) external {
        ACCOUNT_CAP_USDG = cap;
    }

    function accountValueUsdg() external view returns (uint256) {
        return usdg.balanceOf(address(this));
    }
}

contract MockNestFactory {
    mapping(address => address) public nestOf;

    function set(address owner, address nest) external {
        nestOf[owner] = nest;
    }
}

contract MachineDepositTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    MockUsdg usdg;
    MockHephRegistry registry;
    MockNestFactory nests;
    MachineDepositFactory factory;
    MockNestAccount budiNest;
    MockHephAccount robot;

    address constant ADMIN = address(0xA11CE);
    address constant BUDI = address(0xB001);
    address constant EVE = address(0xE7E);
    address constant KEEPER = address(0xCEEF);
    address constant STRANGER = address(0x57A9);

    function setUp() public {
        usdg = new MockUsdg();
        registry = new MockHephRegistry();
        nests = new MockNestFactory();
        factory = new MachineDepositFactory(address(usdg), address(registry), address(nests), ADMIN, 1e6, 25e6, 1000e6);
        budiNest = new MockNestAccount(usdg);
        nests.set(BUDI, address(budiNest));
        robot = new MockHephAccount(BUDI);
        registry.set(address(robot), BUDI);
        vm.prank(ADMIN);
        factory.setAllowed(BUDI, true);
        vm.warp(clock);
    }

    // Time is kept in storage: with via_ir the compiler may reuse an earlier `block.timestamp` across a `vm.warp`.
    uint256 internal clock = 1_800_000_000;

    function _nextDay() internal {
        clock += 1 days;
        vm.warp(clock);
    }

    function _register() internal returns (MachineDeposit d) {
        vm.prank(BUDI);
        d = MachineDeposit(factory.registerMachine(address(robot)));
    }

    function _fund(MachineDeposit d, uint256 amount) internal {
        // what the HEPH machine does: a plain USDG transfer to the address
        usdg.mint(address(d), amount);
    }

    function _eq(uint256 a, uint256 b, string memory m) internal pure {
        require(a == b, m);
    }

    // ---------------------------------------------------------------- claim 1: a plain transfer is credited to the right owner

    function test_claim1_plainTransferGoesToOwnersNest() public {
        MachineDeposit d = _register();
        _fund(d, 10e6);
        vm.prank(KEEPER);
        uint256 sent = d.sweep();
        _eq(sent, 10e6, "sent");
        _eq(usdg.balanceOf(address(budiNest)), 10e6, "nest got it");
        _eq(usdg.balanceOf(address(d)), 0, "deposit empty");
        _eq(usdg.balanceOf(address(robot)), 0, "machine holds none");
        _eq(usdg.balanceOf(ADMIN), 0, "admin holds none");
        _eq(usdg.balanceOf(address(factory)), 0, "factory holds none");
    }

    function test_claim1_depositAddressIsKnownBeforeRegistering() public {
        address predicted = factory.depositAddressOf(BUDI, address(robot));
        // money can arrive before the address exists
        usdg.mint(predicted, 5e6);
        MachineDeposit d = _register();
        _eq(uint256(uint160(address(d))), uint256(uint160(predicted)), "same address");
        vm.prank(STRANGER);
        _eq(d.sweep(), 5e6, "early money still swept");
    }

    // ---------------------------------------------------------------- claim 2: the binding cannot change

    function test_claim2_registerTwiceReverts() public {
        _register();
        vm.prank(BUDI);
        vm.expectRevert(MachineDepositFactory.AlreadyRegistered.selector);
        factory.registerMachine(address(robot));
    }

    function test_claim2_initOnlyOnce() public {
        MachineDeposit d = _register();
        vm.prank(EVE);
        vm.expectRevert(MachineDeposit.NotFactory.selector);
        d.init(EVE, address(robot));
        vm.prank(address(factory));
        vm.expectRevert(MachineDeposit.AlreadyInitialized.selector);
        d.init(EVE, address(robot));
    }

    function test_claim2_otherOwnerCannotRegisterSomeoneElsesMachine() public {
        vm.prank(ADMIN);
        factory.setAllowed(EVE, true);
        MockNestAccount eveNest = new MockNestAccount(usdg);
        nests.set(EVE, address(eveNest));
        vm.prank(EVE);
        vm.expectRevert(MachineDepositFactory.NotMachineOwner.selector);
        factory.registerMachine(address(robot));
    }

    function test_claim2_hephRegistrationByAnotherOperatorIsRefused() public {
        // anyone can register any address on HEPH; only the owner's own registration counts
        registry.set(address(robot), EVE);
        vm.prank(BUDI);
        vm.expectRevert(MachineDepositFactory.NotRegisteredOnHeph.selector);
        factory.registerMachine(address(robot));
    }

    function test_claim2_unregisteredMachineIsRefused() public {
        MockHephAccount other = new MockHephAccount(BUDI);
        vm.prank(BUDI);
        vm.expectRevert(MachineDepositFactory.NotRegisteredOnHeph.selector);
        factory.registerMachine(address(other));
    }

    function test_claim2_depositAddressDependsOnOwnerAndMachine() public view {
        address a = factory.depositAddressOf(BUDI, address(robot));
        address b = factory.depositAddressOf(EVE, address(robot));
        require(a != b, "owner is part of the address");
    }

    // ---------------------------------------------------------------- claim 3: stock buys stay in the owner's own Nest

    function test_claim3_needsANestAtRegistration() public {
        nests.set(BUDI, address(0));
        vm.prank(BUDI);
        vm.expectRevert(MachineDepositFactory.NoNest.selector);
        factory.registerMachine(address(robot));
    }

    function test_claim3_noPlanMeansNothingMoves() public {
        MachineDeposit d = _register();
        _fund(d, 10e6);
        budiNest.setPlan(false);
        vm.expectRevert(MachineDeposit.NoPlan.selector);
        d.sweep();
        _eq(usdg.balanceOf(address(d)), 10e6, "still here");
        _eq(d.sweepable(), 0, "sweepable is 0");
    }

    // ---------------------------------------------------------------- claim 4: ineligible or changed owner is refunded in full

    function test_claim4_notOnPilotListCannotRegister() public {
        MockHephAccount eveRobot = new MockHephAccount(EVE);
        registry.set(address(eveRobot), EVE);
        nests.set(EVE, address(new MockNestAccount(usdg)));
        vm.prank(EVE);
        vm.expectRevert(MachineDepositFactory.NotAllowed.selector);
        factory.registerMachine(address(eveRobot));
    }

    function test_claim4_delistedOwnerIsRefundedByAnyone() public {
        MachineDeposit d = _register();
        _fund(d, 12e6);
        vm.prank(STRANGER);
        vm.expectRevert(MachineDeposit.NotRefundable.selector);
        d.refundToMachine();
        vm.prank(ADMIN);
        factory.setAllowed(BUDI, false);
        vm.prank(STRANGER);
        d.refundToMachine();
        _eq(usdg.balanceOf(address(robot)), 12e6, "back to the machine");
        _eq(usdg.balanceOf(address(d)), 0, "deposit empty");
    }

    function test_claim4_ownerChangeOnHephStopsSweepAndAllowsRefund() public {
        MachineDeposit d = _register();
        _fund(d, 8e6);
        robot.setOwner(EVE);
        vm.expectRevert(MachineDeposit.OwnerChanged.selector);
        d.sweep();
        vm.prank(STRANGER);
        d.refundToMachine();
        _eq(usdg.balanceOf(address(robot)), 8e6, "refunded to the machine");
        _eq(usdg.balanceOf(address(budiNest)), 0, "old owner's Nest got nothing");
    }

    function test_claim4_ownerCanAlwaysRefundToMachine() public {
        MachineDeposit d = _register();
        _fund(d, 3e6);
        vm.prank(BUDI);
        d.refundToMachine();
        _eq(usdg.balanceOf(address(robot)), 3e6, "refunded");
    }

    // ---------------------------------------------------------------- claim 5: this contract never buys

    function test_claim5_depositHasNoApprovalsAndNoSwap() public {
        MachineDeposit d = _register();
        _fund(d, 10e6);
        vm.prank(KEEPER);
        d.sweep();
        _eq(usdg.allowance(address(d), address(budiNest)), 0, "no allowance to the Nest");
        _eq(usdg.allowance(address(d), KEEPER), 0, "no allowance to anyone");
        // Buying happens only inside the owner's Nest, at the close, and Nest itself refuses CLOSED and halted days (Nest suite).
    }

    // ---------------------------------------------------------------- claim 6: the limits hold

    function test_claim6_belowMinimumIsNotSwept() public {
        MachineDeposit d = _register();
        _fund(d, 0.5e6);
        vm.expectPartialRevert(MachineDeposit.BelowMinimum.selector);
        d.sweep();
        _eq(usdg.balanceOf(address(d)), 0.5e6, "waits");
    }

    function test_claim6_dailyCapSplitsAcrossDays() public {
        MachineDeposit d = _register();
        _fund(d, 60e6);
        _eq(d.sweep(), 25e6, "day 1");
        vm.expectPartialRevert(MachineDeposit.BelowMinimum.selector);
        d.sweep();
        _nextDay();
        _eq(d.sweep(), 25e6, "day 2");
        _nextDay();
        _eq(d.sweep(), 10e6, "day 3");
        _eq(usdg.balanceOf(address(budiNest)), 60e6, "all arrived");
    }

    function test_claim6_pilotCapStopsNewSweeps() public {
        MachineDepositFactory small = new MachineDepositFactory(address(usdg), address(registry), address(nests), ADMIN, 1e6, 25e6, 30e6);
        vm.prank(ADMIN);
        small.setAllowed(BUDI, true);
        vm.prank(BUDI);
        MachineDeposit d = MachineDeposit(small.registerMachine(address(robot)));
        _fund(d, 50e6);
        _eq(d.sweep(), 25e6, "first");
        _nextDay();
        _eq(d.sweep(), 5e6, "only what is left of the pilot cap");
        _nextDay();
        vm.expectPartialRevert(MachineDeposit.BelowMinimum.selector);
        d.sweep();
        _eq(small.pilotRoom(), 0, "pilot full");
        _eq(usdg.balanceOf(address(d)), 20e6, "rest stays and can be refunded or withdrawn");
    }

    function test_claim6_nestCapIsRespectedEvenThoughTransfersSkipIt() public {
        budiNest.setCap(20e6);
        usdg.mint(address(budiNest), 15e6);
        MachineDeposit d = _register();
        _fund(d, 25e6);
        _eq(d.sweep(), 5e6, "only the room under the Nest cap");
        _eq(usdg.balanceOf(address(budiNest)), 20e6, "at the cap");
        _eq(usdg.balanceOf(address(d)), 20e6, "rest waits");
    }

    // ---------------------------------------------------------------- random sequences: the limits and the money trail always hold

    /// @dev Each step is one of: fund, sweep, next day, refund by the owner. After every step: the deposit never swept more than
    ///      MAX_PER_DAY in a day, the Nest never holds more than its cap, the pilot total never passes PILOT_CAP, and no USDG is
    ///      created or lost (deposit + Nest + machine + owner = everything minted).
    function testFuzz_randomStepsKeepEveryLimitAndLoseNoMoney(uint8[12] memory kinds, uint32[12] memory amounts) public {
        budiNest.setCap(60e6);
        MachineDeposit d = _register();
        uint256 minted;
        uint256 dayStartNest = usdg.balanceOf(address(budiNest));
        for (uint256 i = 0; i < 12; i++) {
            uint8 k = kinds[i] % 4;
            if (k == 0) {
                uint256 a = uint256(amounts[i]) % 80e6;
                _fund(d, a);
                minted += a;
            } else if (k == 1) {
                try d.sweep() {} catch {}
            } else if (k == 2) {
                _nextDay();
                dayStartNest = usdg.balanceOf(address(budiNest));
            } else {
                vm.prank(BUDI);
                try d.refundToMachine() {} catch {}
            }
            uint256 nestBal = usdg.balanceOf(address(budiNest));
            require(nestBal <= 60e6, "Nest above its cap");
            require(nestBal - dayStartNest <= 25e6, "more than the daily limit in one day");
            require(factory.pilotRoom() + nestBal == 1000e6, "pilot total drifted");
            require(
                usdg.balanceOf(address(d)) + nestBal + usdg.balanceOf(address(robot)) + usdg.balanceOf(BUDI) == minted,
                "USDG created or lost"
            );
        }
    }

    function testFuzz_strangerNeverMovesMoneyAnywhereButNestOrMachine(address who, uint96 amount) public {
        MachineDeposit d = _register();
        uint256 a = uint256(amount) % 100e6;
        _fund(d, a);
        if (who == BUDI || who == address(0)) return;
        vm.startPrank(who);
        try d.withdraw(address(usdg), a) {
            revert("stranger withdrew");
        } catch {}
        try d.refundToMachine() {
            revert("stranger refunded while owner is fine");
        } catch {}
        vm.stopPrank();
        _eq(usdg.balanceOf(address(d)), a, "nothing moved");
    }

    // ---------------------------------------------------------------- claim 7: the owner can always take money out

    function test_claim7_ownerWithdrawsUsdgAndOtherTokens() public {
        MachineDeposit d = _register();
        _fund(d, 7e6);
        MockStock stock = new MockStock();
        stock.mint(address(d), 1e18);
        vm.startPrank(BUDI);
        d.withdraw(address(usdg), 7e6);
        d.withdraw(address(stock), 1e18);
        vm.stopPrank();
        _eq(usdg.balanceOf(BUDI), 7e6, "owner got USDG");
        _eq(stock.balanceOf(BUDI), 1e18, "owner got the stray token");
    }

    function test_claim7_oldOwnerCannotWithdrawUsdgAfterHephOwnerChange() public {
        MachineDeposit d = _register();
        _fund(d, 6e6);
        MockStock stock = new MockStock();
        stock.mint(address(d), 1e18);
        robot.setOwner(EVE);
        vm.startPrank(BUDI);
        vm.expectRevert(MachineDeposit.OwnerChanged.selector);
        d.withdraw(address(usdg), 6e6);
        d.withdraw(address(stock), 1e18); // a stray non-USDG token is still the old owner's to take
        vm.stopPrank();
        vm.prank(STRANGER);
        d.refundToMachine();
        _eq(usdg.balanceOf(address(robot)), 6e6, "USDG went back to the machine");
        _eq(usdg.balanceOf(BUDI), 0, "old owner got no USDG");
    }

    function test_claim7_strangerCannotWithdraw() public {
        MachineDeposit d = _register();
        _fund(d, 7e6);
        vm.prank(STRANGER);
        vm.expectRevert(MachineDeposit.NotOwner.selector);
        d.withdraw(address(usdg), 7e6);
    }

    // ---------------------------------------------------------------- claim 8: no admin path to money

    function test_claim8_adminCannotWithdrawRefundOrSweepElsewhere() public {
        MachineDeposit d = _register();
        _fund(d, 9e6);
        vm.prank(ADMIN);
        vm.expectRevert(MachineDeposit.NotOwner.selector);
        d.withdraw(address(usdg), 9e6);
        vm.prank(ADMIN);
        vm.expectRevert(MachineDeposit.NotRefundable.selector);
        d.refundToMachine();
        _eq(usdg.balanceOf(address(d)), 9e6, "untouched");
    }

    function test_claim8_onlyDepositsMayRecordSweeps() public {
        vm.prank(ADMIN);
        vm.expectRevert(MachineDepositFactory.NotDeposit.selector);
        factory.recordSweep(BUDI, address(robot), 1e6);
    }

    function test_claim8_onlyAdminSetsTheList() public {
        vm.prank(STRANGER);
        vm.expectRevert(MachineDepositFactory.NotAdmin.selector);
        factory.setAllowed(STRANGER, true);
    }

    function test_claim8_moneyOnlyEverEndsAtOwnerNestOrMachine() public {
        MachineDeposit d = _register();
        _fund(d, 40e6);
        d.sweep();
        _nextDay();
        vm.prank(ADMIN);
        factory.setAllowed(BUDI, false);
        d.refundToMachine();
        uint256 total = usdg.balanceOf(address(budiNest)) + usdg.balanceOf(address(robot)) + usdg.balanceOf(BUDI) + usdg.balanceOf(address(d));
        _eq(total, 40e6, "all USDG is with the owner side or the machine");
    }

    // ---------------------------------------------------------------- claim 9: any caller gets the same result

    function test_claim9_keeperAndStrangerSweepTheSame() public {
        MockHephAccount robot2 = new MockHephAccount(BUDI);
        registry.set(address(robot2), BUDI);
        MachineDeposit d1 = _register();
        vm.prank(BUDI);
        MachineDeposit d2 = MachineDeposit(factory.registerMachine(address(robot2)));
        _fund(d1, 11e6);
        _fund(d2, 11e6);
        vm.prank(KEEPER);
        uint256 a = d1.sweep();
        vm.prank(STRANGER);
        uint256 b = d2.sweep();
        _eq(a, b, "same amount");
        _eq(usdg.balanceOf(address(budiNest)), 22e6, "same destination");
    }

    // ---------------------------------------------------------------- gas design

    function test_gas_sweepManyHandlesManyDepositsAndSkipsTheOnesThatCannotSweep() public {
        MockHephAccount robot2 = new MockHephAccount(BUDI);
        MockHephAccount robot3 = new MockHephAccount(BUDI);
        registry.set(address(robot2), BUDI);
        registry.set(address(robot3), BUDI);
        MachineDeposit d1 = _register();
        vm.startPrank(BUDI);
        MachineDeposit d2 = MachineDeposit(factory.registerMachine(address(robot2)));
        MachineDeposit d3 = MachineDeposit(factory.registerMachine(address(robot3)));
        vm.stopPrank();
        _fund(d1, 10e6);
        _fund(d2, 0.2e6); // below the minimum: skipped, not reverted
        _fund(d3, 15e6);
        address[] memory list = new address[](3);
        list[0] = address(d1);
        list[1] = address(d2);
        list[2] = address(d3);
        vm.prank(KEEPER);
        uint256 swept = factory.sweepMany(list);
        _eq(swept, 25e6, "two swept, one skipped");
        _eq(usdg.balanceOf(address(budiNest)), 25e6, "arrived");
        _eq(usdg.balanceOf(address(d2)), 0.2e6, "the small one waits");
    }

    function test_gas_dayTotalAccumulatesAndResetsInOneSlot() public {
        MachineDeposit d = _register();
        _fund(d, 10e6);
        d.sweep();
        _fund(d, 8e6);
        d.sweep();
        _eq(d.sweptToday(), 18e6, "same day adds up");
        _nextDay();
        _eq(d.sweptToday(), 0, "next day starts at zero");
        _fund(d, 4e6);
        d.sweep();
        _eq(d.sweptToday(), 4e6, "new day total");
    }

    function test_gas_registrationKeepsNoList() public {
        MachineDeposit d = _register();
        // A second try finds code at the fixed address and is refused without any stored list.
        vm.prank(BUDI);
        vm.expectRevert(MachineDepositFactory.AlreadyRegistered.selector);
        factory.registerMachine(address(robot));
        require(address(d).code.length != 0, "deposit exists");
    }
}
