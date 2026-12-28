// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @dev The few functions Nest for Machines reads from HEPH (Robinhood Chain 4663, repo heph-fleet/heph) and from the live BELL Nest.
///      Declared here so this package does not import either code base. Signatures were checked against their sources on 21 Dec 2026.

/// @notice HEPH `MachineRegistry` (0x45a173603b6b71b307ccf709bd0fb0723f715b31). Anyone may register any address, so a registration only
///         counts when its `operator` is the account's own `owner()`.
interface IHephMachineRegistry {
    struct Machine {
        address account; // machine account (ERC-4337)
        address operator; // owner
        address signer; // session key or hardware signer
        bytes32 attestationHash;
        uint64 registeredAt;
        uint64 lastActiveAt;
        uint64 lastViolationAt;
        bool attestationValid;
        bool frozen;
    }

    function machineIdOf(address account) external view returns (bytes32);
    function getMachine(bytes32 machineId) external view returns (Machine memory);
}

/// @notice HEPH machine account (HephAccountV3). The machine's session key can only `pay` USDG to an address the owner enabled as a vendor address.
interface IHephAccount {
    function owner() external view returns (address);
}

/// @notice The live BELL NestFactory, v6.1 (0xc3e16189a573959ce2ac9acfc94fb77139d8b122).
interface INestFactoryView {
    function nestOf(address owner) external view returns (address);
}

/// @notice The live BELL NestAccount. Its USDG cap is only enforced in `depositUsdg`, so a plain transfer skips it; the sweep checks it itself.
interface INestAccountView {
    function hasActivePlan() external view returns (bool);
    function accountValueUsdg() external view returns (uint256);
    function ACCOUNT_CAP_USDG() external view returns (uint256);
}
