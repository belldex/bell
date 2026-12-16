// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BellSharedHook, PoolCfg} from "./BellSharedHook.sol";
import {BellSharedOpeningAuction} from "./BellSharedOpeningAuction.sol";

interface ISharedAuctionRegistry {
    function setAuction(bytes32 poolId, address auction) external;
    function auctionFor(bytes32 poolId) external view returns (address);
}

interface ISharedFactoryHook {
    function hook() external view returns (address);
}

/// @title BellSharedAuctionModule
/// @notice Creates one Opening Bell Auction per pool of the shared hook; only the bound factory may call it.
/// @dev Port of BellAuctionFactoryModule: the pool is named by `poolId` and the hook is the factory's single hook.
contract BellSharedAuctionModule {
    error Unauthorized();
    error BadPool();
    error AlreadyEstablished();

    address public immutable factory;
    address public immutable auctionRegistry;
    address public immutable quoteToken;
    address public immutable haltRegistry;
    uint32 public immutable auctionLead;
    uint32 public immutable settleTimeout;
    uint32 public immutable maximumCycles;
    uint8 public immutable maxOrders;
    uint128 public immutable minOrderDivisor;

    constructor(
        address factory_,
        address auctionRegistry_,
        address quoteToken_,
        uint32 auctionLead_,
        uint32 settleTimeout_,
        uint32 maximumCycles_,
        uint8 maxOrders_,
        uint128 minOrderDivisor_,
        address haltRegistry_
    ) {
        if (
            factory_ == address(0) || auctionRegistry_.code.length == 0 || quoteToken_.code.length == 0
                || auctionLead_ == 0 || settleTimeout_ == 0 || maximumCycles_ == 0 || maxOrders_ == 0
                || maxOrders_ > 25 || minOrderDivisor_ == 0
                || (haltRegistry_ != address(0) && haltRegistry_.code.length == 0)
        ) revert BadPool();
        factory = factory_;
        auctionRegistry = auctionRegistry_;
        quoteToken = quoteToken_;
        haltRegistry = haltRegistry_;
        auctionLead = auctionLead_;
        settleTimeout = settleTimeout_;
        maximumCycles = maximumCycles_;
        maxOrders = maxOrders_;
        minOrderDivisor = minOrderDivisor_;
    }

    /// @notice Deploy and bind the auction of a newly seeded pool. Returns zero when the pool has no USDG side.
    function createAuction(bytes32 poolId) external returns (address auction) {
        if (msg.sender != factory) revert Unauthorized();
        if (ISharedAuctionRegistry(auctionRegistry).auctionFor(poolId) != address(0)) revert AlreadyEstablished();
        BellSharedHook hook = BellSharedHook(ISharedFactoryHook(factory).hook());
        PoolCfg memory c = hook.poolCfg(poolId);
        if (c.token0 != quoteToken && c.token1 != quoteToken) return address(0);
        bool quoteIsToken0 = c.token0 == quoteToken;
        uint128[2] memory principal = hook.seedPrincipal(poolId);
        uint128 minQuote = (quoteIsToken0 ? principal[0] : principal[1]) / minOrderDivisor;
        uint128 minBase = (quoteIsToken0 ? principal[1] : principal[0]) / minOrderDivisor;
        if (minQuote == 0) minQuote = 1;
        if (minBase == 0) minBase = 1;
        auction = address(
            new BellSharedOpeningAuction(
                factory,
                address(hook),
                poolId,
                hook.calendarRegistry(),
                quoteIsToken0 ? c.asset1 : c.asset0,
                quoteToken,
                quoteIsToken0 ? c.token1 : c.token0,
                auctionLead,
                settleTimeout,
                maximumCycles,
                minQuote,
                minBase,
                maxOrders,
                haltRegistry
            )
        );
        ISharedAuctionRegistry(auctionRegistry).setAuction(poolId, auction);
    }
}
