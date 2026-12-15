// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IAssetRegistry, ISafetyController} from "../interfaces/IBellProtocol.sol";
import {AssetDescriptor} from "../types/ProtocolTypes.sol";
import {AssetPolicy} from "../libraries/AssetPolicy.sol";
import {PolicyConstants} from "../libraries/PolicyConstants.sol";

interface IDecimals {
    function decimals() external view returns (uint8);
}

/// @title BellSharedValidator
/// @notice Stateless admission check for pools created through the shared hook (v7.0: SESSION_ONLY, stock/counterasset).
/// @dev Called by the hook with STATICCALL from `registerPool`. It can only answer; the hook decides. It reads the
/// existing asset registry and safety controller and writes nothing.
contract BellSharedValidator {
    error BadAsset(bytes32 reason);

    IAssetRegistry public immutable assetRegistry;
    ISafetyController public immutable safetyController;

    constructor(address assetRegistry_, address safetyController_) {
        if (assetRegistry_.code.length == 0 || safetyController_.code.length == 0) revert BadAsset("DEPENDENCY");
        assetRegistry = IAssetRegistry(assetRegistry_);
        safetyController = ISafetyController(safetyController_);
    }

    /// @return decimals0 decimals of token0, cached by the hook (an admitted asset's decimals are checked equal).
    /// @return decimals1 decimals of token1.
    function validate(address token0, address token1, bytes32 asset0, bytes32 asset1)
        external
        view
        returns (uint8 decimals0, uint8 decimals1)
    {
        (bool stock0, uint8 d0) = _side(token0, asset0);
        (bool stock1, uint8 d1) = _side(token1, asset1);
        // SESSION_ONLY: exactly one verified stock; the other side is an oracleless counterasset (checked in _side).
        if (stock0 == stock1) revert BadAsset("STOCK_COUNT");
        return (d0, d1);
    }

    function _side(address token, bytes32 id) private view returns (bool isStock, uint8 decimals_) {
        if (id == bytes32(0) || assetRegistry.descriptorIdForToken(token) != id) revert BadAsset("ASSET_ID");
        AssetDescriptor memory d = assetRegistry.descriptor(id);
        decimals_ = IDecimals(token).decimals();
        if (
            d.id != id || d.token != token || d.expectedCodeHash != token.codehash || d.evidenceHash == bytes32(0)
                || d.implementationFingerprint == bytes32(0) || d.decimals != decimals_
                || decimals_ > PolicyConstants.MAX_TOKEN_DECIMALS
        ) revert BadAsset("DESCRIPTOR");
        (bool paused,) = safetyController.pauseState(keccak256(abi.encode(uint8(2), token)));
        if (paused) revert BadAsset("ASSET_PAUSED");
        isStock = d.isStock;
        // v7.0 admits only SESSION_ONLY, so the non-stock side must be an oracleless counterasset. Otherwise the pool
        // would wait for a session health report that the v7 hook has no path to refresh.
        if (!isStock && !AssetPolicy.oraclelessCounterasset(d, 1)) revert BadAsset("COUNTERASSET");
    }
}
