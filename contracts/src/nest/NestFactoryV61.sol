// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {NestAccount} from "./NestAccount.sol";
import {NestCloseRouterV61} from "./NestCloseRouterV61.sol";

/// @title NestFactoryV61
/// @notice Immutable, ownerless factory that deploys one personal, unpooled NestAccount per wallet
///         and deploys the paired immutable NestCloseRouter atomically in its constructor.
contract NestFactoryV61 {
    error BadConfig();
    error NestAlreadyExists();

    event NestCreated(
        address indexed owner,
        address indexed account,
        bytes32 pqKeyCommitment,
        address recoveryAddress,
        uint32 maxLeaves
    );

    address public immutable USDG;
    address public immutable CLOSE_REGISTRY;
    address public immutable ASSET_REGISTRY;
    address public immutable VERIFIER;
    address public immutable FEE_RECIPIENT;
    uint256 public immutable ACCOUNT_CAP_USDG;
    NestCloseRouterV61 public immutable ROUTER;

    mapping(address owner => address account) public nestOf;
    mapping(address account => bool) public isNest;
    address[] private _allNests;

    constructor(
        address usdg_,
        address closeRegistry_,
        address assetRegistry_,
        address verifier_,
        address feeRecipient_,
        uint256 accountCapUsdg_,
        address keeper_
    ) {
        if (
            usdg_.code.length == 0 || closeRegistry_.code.length == 0 || assetRegistry_.code.length == 0
                || verifier_.code.length == 0 || feeRecipient_ == address(0) || accountCapUsdg_ == 0
        ) revert BadConfig();

        USDG = usdg_;
        CLOSE_REGISTRY = closeRegistry_;
        ASSET_REGISTRY = assetRegistry_;
        VERIFIER = verifier_;
        FEE_RECIPIENT = feeRecipient_;
        ACCOUNT_CAP_USDG = accountCapUsdg_;
        ROUTER = new NestCloseRouterV61(address(this), usdg_, closeRegistry_, feeRecipient_, keeper_);
    }

    /// @notice Deploy a personal NestAccount for msg.sender, protected by ECDSA + SHRINCS two-key security. One Nest per wallet.
    function create(bytes32 pqKeyCommitment, address recoveryAddress, uint32 maxLeaves)
        external
        returns (address account)
    {
        if (nestOf[msg.sender] != address(0)) revert NestAlreadyExists();
        NestAccount nest = new NestAccount(
            msg.sender,
            address(this),
            address(ROUTER),
            USDG,
            CLOSE_REGISTRY,
            ASSET_REGISTRY,
            VERIFIER,
            pqKeyCommitment,
            recoveryAddress,
            maxLeaves,
            ACCOUNT_CAP_USDG
        );
        account = address(nest);
        nestOf[msg.sender] = account;
        isNest[account] = true;
        _allNests.push(account);
        emit NestCreated(msg.sender, account, pqKeyCommitment, recoveryAddress, maxLeaves);
    }

    function nestCount() external view returns (uint256) {
        return _allNests.length;
    }

    function nestAt(uint256 index) external view returns (address) {
        return _allNests[index];
    }
}
