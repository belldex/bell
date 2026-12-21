// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {MachineDepositFactory} from "../../src/machines/MachineDepositFactory.sol";

interface VmMachines {
    function startBroadcast() external;
    function stopBroadcast() external;
    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);
    function envAddress(string calldata name) external view returns (address);
}

/// @title DeployMachines
/// @notice Deploys the Nest for Machines pilot factory (and, inside its constructor, the shared deposit implementation) on Robinhood
///         Chain (4663). It writes to no existing contract; it only reads the HEPH registry and the live Nest factory through the new one.
///
///   plan()  prints the constructor values. Simulation only.
///   run()   the real deployment. Refuses unless the chain id is 4663, MACHINES_BROADCAST=yes and MACHINES_CONFIRM carries the exact
///           phrase below. It still needs forge's --broadcast and the deployer's key; nobody has authorised it yet.
///
/// Build with FOUNDRY_PROFILE=machines. The admin (MACHINES_ADMIN) only edits the pilot allowlist; it cannot touch money.
contract DeployMachines {
    VmMachines internal constant vm = VmMachines(address(uint160(uint256(keccak256("hevm cheat code")))));

    string internal constant CONFIRM_PHRASE = "deploy nest for machines pilot to robinhood chain mainnet";

    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant HEPH_REGISTRY = 0x45A173603b6b71B307Ccf709Bd0fB0723F715b31;
    address internal constant NEST_FACTORY = 0x59962Fa1933e9A853dE86b60335a44776f4A0448;

    uint256 internal constant MIN_SWEEP = 1e6; // 1 USDG
    uint256 internal constant MAX_PER_DAY = 25e6; // 25 USDG per machine per UTC day
    uint256 internal constant PILOT_CAP = 1000e6; // 1,000 USDG swept in total

    event log_named_address(string key, address val);
    event log_named_uint(string key, uint256 val);
    event log_string(string val);

    function plan() external {
        address admin = vm.envAddress("MACHINES_ADMIN");
        emit log_string("Nest for Machines pilot: plan only, nothing is sent");
        emit log_named_address("USDG", USDG);
        emit log_named_address("HEPH MachineRegistry", HEPH_REGISTRY);
        emit log_named_address("BELL NestFactory", NEST_FACTORY);
        emit log_named_address("admin (pilot allowlist only)", admin);
        emit log_named_uint("min sweep (6 decimals)", MIN_SWEEP);
        emit log_named_uint("max per machine per day", MAX_PER_DAY);
        emit log_named_uint("pilot cap", PILOT_CAP);
    }

    function run() external returns (MachineDepositFactory factory) {
        require(block.chainid == 4663, "chain id is not 4663");
        require(_eq(vm.envOr("MACHINES_BROADCAST", ""), "yes"), "MACHINES_BROADCAST must be yes");
        require(_eq(vm.envOr("MACHINES_CONFIRM", ""), CONFIRM_PHRASE), "MACHINES_CONFIRM phrase missing or wrong");
        address admin = vm.envAddress("MACHINES_ADMIN");

        vm.startBroadcast();
        factory = new MachineDepositFactory(USDG, HEPH_REGISTRY, NEST_FACTORY, admin, MIN_SWEEP, MAX_PER_DAY, PILOT_CAP);
        vm.stopBroadcast();

        emit log_named_address("MachineDepositFactory", address(factory));
        emit log_named_address("MachineDeposit implementation", factory.IMPLEMENTATION());
        // The manifest (deployments/machines/mainnet-4663.json) is written by hand from the broadcast receipt, never from a simulation.
    }

    function _eq(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
