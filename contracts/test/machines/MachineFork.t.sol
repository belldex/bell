// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {MachineDepositFactory} from "../../src/machines/MachineDepositFactory.sol";
import {MachineDeposit} from "../../src/machines/MachineDeposit.sol";
import {IHephAccount, IHephMachineRegistry, INestAccountView} from "../../src/machines/IMachineSources.sol";

interface ForkVm {
    function createSelectFork(string calldata) external returns (uint256);
    function envOr(string calldata, string calldata) external returns (string memory);
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert(bytes4) external;
}

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

interface IHephV3 {
    function entryPoint() external view returns (address);
    function dailyLimit() external view returns (uint256);
    function allocatedDaily() external view returns (uint256);
    function setDailyLimit(uint256 daily) external;
    function setVendor(bytes32 vendorId, uint256 perPayment, uint256 daily) external;
    function setVendorRecipient(bytes32 vendorId, address recipient, bool allowed) external;
    function pay(address recipient, uint256 amount) external;
}

interface INestFactoryLive {
    function nestOf(address owner) external view returns (address);
    function create(bytes32 pqKeyCommitment, address recoveryAddress, uint32 maxLeaves) external returns (address account);
}

interface INestAccountLive {
    struct Plan {
        uint256 contributionUsdg;
        uint8 cadence;
        address[] assets;
        uint16[] weightsBps;
        uint16 driftBps;
    }

    function setPlan(Plan calldata plan) external;
}

/// @notice Runs the sweep against the LIVE Nest on Robinhood Chain and a REAL HEPH machine account, on a fork. Nothing is sent to mainnet.
///         Skips itself when no RPC is set. USDG is moved only inside the fork.
contract MachineForkTest {
    ForkVm internal constant vm = ForkVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address constant NEST_FACTORY = 0x59962Fa1933e9A853dE86b60335a44776f4A0448;
    address constant HEPH_REGISTRY = 0x45A173603b6b71B307Ccf709Bd0fB0723F715b31;
    // A real HEPH machine (registered 140,546,723) and its owner; the owner equals the operator in HEPH's registry.
    address constant MACHINE = 0x45cb7160cAB7B85454391eDE1a5B04f4Cae08C40;
    address constant MACHINE_OWNER = 0x23155e3B47821A4cc53ec0675040ad451bf78360;
    // Holds plenty of USDG (the canonical Uniswap v4 PoolManager); on the fork it plays the machine paying its deposit address.
    address constant PAYER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant ADMIN = address(0xA11CE);

    bool internal forked;

    function setUp() public {
        // Already on a fork of Robinhood Chain (forge test --rpc-url ...): use it, so the rate-limit flags apply.
        if (block.chainid == 4663) {
            forked = true;
            return;
        }
        string memory rpc = vm.envOr("RH_MAINNET_RPC_PRIMARY", "");
        if (bytes(rpc).length == 0) rpc = vm.envOr("RH_MAINNET_RPC_SECONDARY", "");
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;
    }

    function test_fork_realMachineSweepsIntoRealNest() public {
        if (!forked) return;
        // The real HEPH data agrees with what the factory checks.
        require(IHephAccount(MACHINE).owner() == MACHINE_OWNER, "owner() changed");
        bytes32 id = IHephMachineRegistry(HEPH_REGISTRY).machineIdOf(MACHINE);
        require(id != bytes32(0), "machine not in HEPH registry");
        require(IHephMachineRegistry(HEPH_REGISTRY).getMachine(id).operator == MACHINE_OWNER, "operator differs");

        MachineDepositFactory factory = new MachineDepositFactory(USDG, HEPH_REGISTRY, NEST_FACTORY, ADMIN, 1e6, 25e6, 1000e6);
        vm.prank(ADMIN);
        factory.setAllowed(MACHINE_OWNER, true);

        // The owner needs a Nest with a plan. Use theirs if it exists; otherwise make one on the fork.
        address nest = INestFactoryLive(NEST_FACTORY).nestOf(MACHINE_OWNER);
        if (nest == address(0)) {
            vm.prank(MACHINE_OWNER);
            nest = INestFactoryLive(NEST_FACTORY).create(keccak256("machines-fork-test"), address(0xDEAD), 64);
        }
        address[] memory assets = new address[](1);
        assets[0] = NVDA;
        uint16[] memory weights = new uint16[](1);
        weights[0] = 10_000;
        vm.prank(MACHINE_OWNER);
        INestAccountLive(nest).setPlan(INestAccountLive.Plan({contributionUsdg: 5e6, cadence: 2, assets: assets, weightsBps: weights, driftBps: 0}));
        require(INestAccountView(nest).hasActivePlan(), "plan not active");

        // Register, then pay the deposit address with plain USDG like a HEPH machine does.
        vm.prank(MACHINE_OWNER);
        MachineDeposit d = MachineDeposit(factory.registerMachine(MACHINE));
        vm.prank(PAYER);
        IERC20Like(USDG).transfer(address(d), 10e6);

        uint256 before = IERC20Like(USDG).balanceOf(nest);
        uint256 valueBefore = INestAccountView(nest).accountValueUsdg();
        uint256 sent = d.sweep(); // an outside caller: this test contract
        require(sent == 10e6, "sent");
        require(IERC20Like(USDG).balanceOf(nest) == before + 10e6, "nest balance");
        require(INestAccountView(nest).accountValueUsdg() == valueBefore + 10e6, "nest values the deposit");
        require(IERC20Like(USDG).balanceOf(address(d)) == 0, "deposit empty");
    }

    /// No contract of ours in the path: the owner lists his OWN Nest account as a payment address on his HEPH account, and the machine's
    /// pay() sends USDG straight into it. Same real machine, same real Nest as above.
    function test_fork_directPaymentFromRealMachineIntoRealNest() public {
        if (!forked) return;
        address nest = INestFactoryLive(NEST_FACTORY).nestOf(MACHINE_OWNER);
        if (nest == address(0)) {
            vm.prank(MACHINE_OWNER);
            nest = INestFactoryLive(NEST_FACTORY).create(keccak256("machines-fork-direct"), address(0xDEAD), 64);
        }
        bytes32 vendor = bytes32("bell-nest"); // HEPH Fleet Pro keys a vendor as its id in text, 32 bytes
        IHephV3 acct = IHephV3(MACHINE);
        // Owner settings (two calls, plus the daily limit when the account has none left to allocate).
        vm.startPrank(MACHINE_OWNER);
        if (acct.dailyLimit() < acct.allocatedDaily() + 25e6) acct.setDailyLimit(acct.allocatedDaily() + 25e6);
        acct.setVendor(vendor, 5e6, 25e6);
        acct.setVendorRecipient(vendor, nest, true);
        vm.stopPrank();
        vm.prank(PAYER);
        IERC20Like(USDG).transfer(MACHINE, 10e6);

        uint256 before = IERC20Like(USDG).balanceOf(nest);
        uint256 valueBefore = INestAccountView(nest).accountValueUsdg();
        vm.prank(acct.entryPoint()); // what the EntryPoint does after the session key's signature checks out
        acct.pay(nest, 5e6);
        require(IERC20Like(USDG).balanceOf(nest) == before + 5e6, "nest balance");
        require(INestAccountView(nest).accountValueUsdg() == valueBefore + 5e6, "nest values the payment");
        // HEPH's own limits hold: above the per-payment limit, and to an address that is not listed, it refuses.
        vm.startPrank(acct.entryPoint());
        (bool ok,) = MACHINE.call(abi.encodeWithSelector(IHephV3.pay.selector, nest, 6e6));
        require(!ok, "above the per-payment limit");
        (ok,) = MACHINE.call(abi.encodeWithSelector(IHephV3.pay.selector, address(0xBEEF), 1e6));
        require(!ok, "unlisted address");
        vm.stopPrank();
    }

    /// The fourth real machine found has an operator that is not its owner(): the factory refuses it.
    function test_fork_machineWithMismatchedOperatorIsRefused() public {
        if (!forked) return;
        address odd = 0x76658763b5b8B5F7aC251604835d1f3eD851a356; // operator 0x37ea…ed52, owner() 0x8f8c…DbEe
        address oddOwner = IHephAccount(odd).owner();
        MachineDepositFactory factory = new MachineDepositFactory(USDG, HEPH_REGISTRY, NEST_FACTORY, ADMIN, 1e6, 25e6, 1000e6);
        vm.prank(ADMIN);
        factory.setAllowed(oddOwner, true);
        vm.prank(oddOwner);
        vm.expectRevert(MachineDepositFactory.NotRegisteredOnHeph.selector);
        factory.registerMachine(odd);
    }
}
