// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IHephAccount, INestAccountView} from "./IMachineSources.sol";

interface IMachineDepositFactory {
    function nestOf(address owner) external view returns (address);
    function isAllowed(address owner) external view returns (bool);
    function pilotRoom() external view returns (uint256);
    function recordSweep(address owner, address machine, uint256 amount) external;
}

/// @title MachineDeposit
/// @notice One deposit address for one HEPH machine and its owner (a minimal proxy of this contract, made by `MachineDepositFactory`).
///         The machine sends plain USDG here. `sweep()`, callable by anyone, moves it into the OWNER's own Nest account; Nest then buys
///         the owner's planned stock at the close. Money can only go to the owner, the owner's Nest, or the machine account that sent it.
/// @dev No swap, no approval and no admin path exists here. Written to keep gas low: constants are immutables of the shared
///      implementation (a proxy reads them from code, not storage), each sweep reads every outside value once, the per-day total shares
///      one storage slot with its day, and the reentrancy lock lives in transient storage. Not independently audited.
contract MachineDeposit {
    using SafeERC20 for IERC20;

    error AlreadyInitialized();
    error NotFactory();
    error NotOwner();
    error NoNest();
    error NoPlan();
    error OwnerChanged();
    error BelowMinimum(uint256 amount);
    error NotRefundable();
    error NothingToRefund();
    error Reentrant();

    event Swept(address indexed owner, address indexed nest, uint256 amount, uint256 day);
    event Refunded(address indexed machine, uint256 amount);
    event Withdrawn(address indexed token, address indexed owner, uint256 amount);

    IMachineDepositFactory public immutable FACTORY;
    IERC20 public immutable USDG;
    uint256 public immutable MIN_SWEEP;
    uint256 public immutable MAX_PER_DAY;

    address public owner;
    address public machine;
    /// @dev One slot: the UTC day of the last sweep and what has been swept on that day.
    uint64 private _day;
    uint192 private _sweptToday;

    constructor(address factory_, address usdg_, uint256 minSweep_, uint256 maxPerDay_) {
        FACTORY = IMachineDepositFactory(factory_);
        USDG = IERC20(usdg_);
        MIN_SWEEP = minSweep_;
        MAX_PER_DAY = maxPerDay_;
    }

    /// @notice Called once by the factory right after it makes this proxy.
    function init(address owner_, address machine_) external {
        if (msg.sender != address(FACTORY)) revert NotFactory();
        if (owner != address(0)) revert AlreadyInitialized();
        owner = owner_;
        machine = machine_;
    }

    modifier nonReentrant() {
        bool locked;
        assembly ("memory-safe") {
            locked := tload(0)
        }
        if (locked) revert Reentrant();
        assembly ("memory-safe") {
            tstore(0, 1)
        }
        _;
        assembly ("memory-safe") {
            tstore(0, 0)
        }
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @notice USDG waiting here.
    function balance() public view returns (uint256) {
        return USDG.balanceOf(address(this));
    }

    /// @notice USDG swept so far on the current UTC day.
    function sweptToday() public view returns (uint256) {
        return _day == block.timestamp / 1 days ? _sweptToday : 0;
    }

    /// @notice How much `sweep()` would send now (0 when something blocks it).
    function sweepable() external view returns (uint256 amount) {
        bytes4 why;
        (, amount, why) = _quote();
        if (why != bytes4(0) || amount < MIN_SWEEP) return 0;
    }

    /// @notice Anyone may call. Sends what the limits allow to the owner's Nest account and leaves the rest here for the next day.
    function sweep() external nonReentrant returns (uint256 sent) {
        address nest;
        bytes4 why;
        (nest, sent, why) = _quote();
        if (why != bytes4(0)) {
            assembly ("memory-safe") {
                mstore(0x00, why)
                revert(0x00, 0x04)
            }
        }
        if (sent < MIN_SWEEP) revert BelowMinimum(sent);
        uint256 day = block.timestamp / 1 days;
        _sweptToday = uint192((_day == day ? _sweptToday : 0) + sent);
        _day = uint64(day);
        FACTORY.recordSweep(owner, machine, sent);
        USDG.safeTransfer(nest, sent);
        emit Swept(owner, nest, sent, day);
    }

    /// @notice Sends all USDG back to the machine account it came from. The owner may always do this; anyone may when the owner was
    ///         taken off the pilot list or no longer owns the machine on HEPH.
    function refundToMachine() external nonReentrant {
        address owner_ = owner;
        address machine_ = machine;
        bool allowed = msg.sender == owner_ || !FACTORY.isAllowed(owner_) || IHephAccount(machine_).owner() != owner_;
        if (!allowed) revert NotRefundable();
        uint256 amount = balance();
        if (amount == 0) revert NothingToRefund();
        USDG.safeTransfer(machine_, amount);
        emit Refunded(machine_, amount);
    }

    /// @notice The owner takes USDG or any other token sent here by mistake, to the owner's own address. USDG can only leave this way
    ///         while the owner still owns the machine on HEPH: after a HEPH ownership change the machine's USDG goes back to the machine
    ///         (`refundToMachine`), not to the owner who sold it.
    function withdraw(address token, uint256 amount) external onlyOwner nonReentrant {
        if (token == address(USDG) && IHephAccount(machine).owner() != msg.sender) revert OwnerChanged();
        IERC20(token).safeTransfer(msg.sender, amount);
        emit Withdrawn(token, msg.sender, amount);
    }

    /// @dev Reads each outside value once. `why` is the selector of the error a sweep would revert with, or 0 when nothing blocks it.
    function _quote() private view returns (address nest, uint256 amount, bytes4 why) {
        address owner_ = owner;
        nest = FACTORY.nestOf(owner_);
        if (nest == address(0)) return (nest, 0, NoNest.selector);
        if (IHephAccount(machine).owner() != owner_) return (nest, 0, OwnerChanged.selector);
        INestAccountView nestView = INestAccountView(nest);
        if (!nestView.hasActivePlan()) return (nest, 0, NoPlan.selector);

        amount = USDG.balanceOf(address(this));
        uint256 sweptNow = sweptToday();
        uint256 dayRoom = sweptNow >= MAX_PER_DAY ? 0 : MAX_PER_DAY - sweptNow;
        if (dayRoom < amount) amount = dayRoom;
        uint256 pilot = FACTORY.pilotRoom();
        if (pilot < amount) amount = pilot;
        if (amount < MIN_SWEEP) return (nest, amount, bytes4(0)); // no need to read the Nest's value
        uint256 cap = nestView.ACCOUNT_CAP_USDG();
        uint256 value = nestView.accountValueUsdg();
        uint256 nestRoom = value >= cap ? 0 : cap - value;
        if (nestRoom < amount) amount = nestRoom;
    }
}
