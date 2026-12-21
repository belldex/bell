// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {MachineDeposit} from "./MachineDeposit.sol";
import {IHephAccount, IHephMachineRegistry, INestFactoryView} from "./IMachineSources.sol";

/// @title MachineDepositFactory
/// @notice Nest for Machines, pilot. A HEPH machine's owner registers the machine here and gets one deposit address for it. The machine
///         pays plain USDG to that address (HEPH: the owner adds it as a vendor address), and `MachineDeposit.sweep()` moves it into the
///         owner's Nest, which buys the owner's plan at the close. The admin only decides which owners may register; it cannot touch money.
/// @dev Immutable, no proxy. The deposit address is fixed by (owner, machine) and can be computed before registering. Not independently
///      audited. Stock tokens are not offered to U.S. persons; the owner confirms eligibility by registering, and the pilot is an allowlist.
contract MachineDepositFactory {
    error NotAdmin();
    error NotAllowed();
    error NotMachineOwner();
    error NotRegisteredOnHeph();
    error NoNest();
    error AlreadyRegistered();
    error NotDeposit();
    error PilotCapReached();
    error BadConfig();

    event MachineRegistered(address indexed owner, address indexed machineAccount, address indexed deposit, bytes32 statementHash);
    event AllowedSet(address indexed owner, bool allowed);

    /// @notice The owner's confirmation, by hash. Registering means the owner states: not a U.S. person, not in a jurisdiction the stock
    ///         token issuer excludes, 18 or older, and the owner of this machine. The text is in the brief; the hash is in every event.
    bytes32 public constant STATEMENT_HASH = keccak256("BELL Nest for Machines v1: I am not a U.S. person, not in a prohibited or restricted jurisdiction, 18 or older, and the owner of this machine.");

    address public immutable USDG;
    IHephMachineRegistry public immutable HEPH_REGISTRY;
    INestFactoryView public immutable NEST_FACTORY;
    address public immutable ADMIN;
    address public immutable IMPLEMENTATION;
    uint256 public immutable MIN_SWEEP; // pilot: 1 USDG
    uint256 public immutable MAX_PER_DAY; // pilot: 25 USDG per machine per UTC day
    uint256 public immutable PILOT_CAP; // pilot: 1,000 USDG swept in total

    uint256 public totalSwept;
    mapping(address owner => bool) private _allowed;

    constructor(
        address usdg_,
        address hephRegistry_,
        address nestFactory_,
        address admin_,
        uint256 minSweep_,
        uint256 maxPerDay_,
        uint256 pilotCap_
    ) {
        if (
            usdg_.code.length == 0 || hephRegistry_.code.length == 0 || nestFactory_.code.length == 0 || admin_ == address(0)
                || minSweep_ == 0 || maxPerDay_ < minSweep_ || pilotCap_ < maxPerDay_
        ) revert BadConfig();
        USDG = usdg_;
        HEPH_REGISTRY = IHephMachineRegistry(hephRegistry_);
        NEST_FACTORY = INestFactoryView(nestFactory_);
        ADMIN = admin_;
        MIN_SWEEP = minSweep_;
        MAX_PER_DAY = maxPerDay_;
        PILOT_CAP = pilotCap_;
        IMPLEMENTATION = address(new MachineDeposit(address(this), usdg_, minSweep_, maxPerDay_));
    }

    // ------------------------------------------------------------------ pilot list (the only admin power)

    /// @notice Lets an owner register machines, or takes the permission away. Taking it away lets anyone refund that owner's deposits to
    ///         their machine accounts (`MachineDeposit.refundToMachine`); it never moves money by itself.
    function setAllowed(address owner, bool allowed) external {
        if (msg.sender != ADMIN) revert NotAdmin();
        _allowed[owner] = allowed;
        emit AllowedSet(owner, allowed);
    }

    function isAllowed(address owner) external view returns (bool) {
        return _allowed[owner];
    }

    // ------------------------------------------------------------------ registration

    /// @notice Where the deposit address for (owner, machine) is, or will be. Safe to give to HEPH before registering.
    function depositAddressOf(address owner, address machineAccount) public view returns (address) {
        return Clones.predictDeterministicAddress(IMPLEMENTATION, _salt(owner, machineAccount), address(this));
    }

    /// @notice The owner registers a machine. Requirements: on the pilot list, owns the HEPH machine account, the HEPH registry lists the
    ///         machine with that same owner as operator, and the owner already has a Nest.
    function registerMachine(address machineAccount) external returns (address deposit) {
        if (!_allowed[msg.sender]) revert NotAllowed();
        if (machineAccount.code.length == 0 || IHephAccount(machineAccount).owner() != msg.sender) revert NotMachineOwner();
        bytes32 id = HEPH_REGISTRY.machineIdOf(machineAccount);
        if (id == bytes32(0)) revert NotRegisteredOnHeph();
        IHephMachineRegistry.Machine memory m = HEPH_REGISTRY.getMachine(id);
        if (m.account != machineAccount || m.operator != msg.sender) revert NotRegisteredOnHeph();
        if (NEST_FACTORY.nestOf(msg.sender) == address(0)) revert NoNest();

        // The address is fixed by (owner, machine), so no list is kept: the event is the record, and a second registration finds code there.
        if (depositAddressOf(msg.sender, machineAccount).code.length != 0) revert AlreadyRegistered();
        deposit = Clones.cloneDeterministic(IMPLEMENTATION, _salt(msg.sender, machineAccount));
        MachineDeposit(deposit).init(msg.sender, machineAccount);
        emit MachineRegistered(msg.sender, machineAccount, deposit, STATEMENT_HASH);
    }

    // ------------------------------------------------------------------ views and sweep accounting

    function nestOf(address owner) external view returns (address) {
        return NEST_FACTORY.nestOf(owner);
    }

    function pilotRoom() external view returns (uint256) {
        return totalSwept >= PILOT_CAP ? 0 : PILOT_CAP - totalSwept;
    }

    /// @notice One transaction for many deposits (a keeper saves the 21,000 base gas of every extra transaction). A deposit that cannot
    ///         sweep right now is skipped, not reverted. Anyone may call, like `sweep()` itself.
    function sweepMany(address[] calldata deposits) external returns (uint256 swept) {
        for (uint256 i; i < deposits.length; ++i) {
            try MachineDeposit(deposits[i]).sweep() returns (uint256 sent) {
                swept += sent;
            } catch {}
        }
    }

    /// @dev Called by a deposit just before it sends to the owner's Nest. The caller must be the deposit address of (owner, machine).
    function recordSweep(address owner, address machineAccount, uint256 amount) external {
        if (msg.sender != depositAddressOf(owner, machineAccount)) revert NotDeposit();
        uint256 total = totalSwept + amount;
        if (total > PILOT_CAP) revert PilotCapReached();
        totalSwept = total;
    }

    function _salt(address owner, address machineAccount) private pure returns (bytes32) {
        return keccak256(abi.encode(owner, machineAccount));
    }
}
