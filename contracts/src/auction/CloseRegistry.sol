// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title CloseRegistry
/// @notice The onchain close of every BELL stock: one `ClosePrint` per asset and trading day, written by that asset's Closing Bell auction and readable by any contract.
/// @dev No owner and no setter. A deployer-held binder may bind each asset to its auction exactly once and then call `lock`, after which nothing can be
///      bound any more. Only the bound auction can write a print for its asset, and each trading day is written once.
///      `source` says what the price is. A reader that needs a real closing price must check `source == SOURCE_AUCTION`; `latestAuctionClose` does that.
///      Prices are quote token per whole stock token, scaled by 1e18, the same scale Upstairs uses.
contract CloseRegistry {
    uint8 public constant SOURCE_AUCTION = 0; // the book cleared: a real close
    uint8 public constant SOURCE_FALLBACK_TWAP = 1; // empty or no cross; price is the average of pool samples taken in the window. Never an auction close
    uint8 public constant SOURCE_HALTED = 2; // halted at the close; every order refunded; price is the last reference before the window
    uint8 public constant SOURCE_NO_CLOSE = 3; // nothing cleared and too few samples; price is the reference at window open, or zero

    struct ClosePrint {
        address asset;
        uint32 tradingDay; // YYYYMMDD in ET
        uint256 price; // clearing price or fallback, quote per whole stock token, 1e18
        uint256 matchedVolume; // stock token raw units matched at the clearing price
        uint256 referencePrice; // reference at window open, same scale, zero when none could be read
        uint8 source;
        uint64 settledAtBlock;
        uint8 orders; // orders in the book
        uint8 owners; // distinct wallets that placed them
        uint64 settledAt; // block timestamp, so a reader can bound how old the print is
    }

    error NotBinder();
    error Locked();
    error AlreadyBound();
    error NotAuction();
    error AlreadyRecorded();

    event Bound(address indexed asset, address indexed auction);
    event BindingLocked();
    event ClosePrinted(
        address indexed asset, uint32 indexed tradingDay, uint8 source, uint256 price, uint256 matchedVolume, uint256 referencePrice, uint8 orders, uint8 owners
    );

    address public immutable BINDER;
    bool public locked;

    mapping(address asset => address auction) public auctionOf;
    mapping(address asset => mapping(uint32 day => ClosePrint)) private _byDay;
    mapping(address asset => mapping(uint32 day => bool)) public hasClose;
    mapping(address asset => ClosePrint) private _latest;
    mapping(address asset => ClosePrint) private _latestAuction;

    constructor(address binder) {
        require(binder != address(0), "binder");
        BINDER = binder;
    }

    /// @notice Bind an asset to the one auction that may write its closes. Once per asset, and only before `lock`.
    function bind(address asset, address auction) external {
        if (msg.sender != BINDER) revert NotBinder();
        if (locked) revert Locked();
        if (asset == address(0) || auction == address(0) || auction.code.length == 0) revert NotAuction();
        if (auctionOf[asset] != address(0)) revert AlreadyBound();
        auctionOf[asset] = auction;
        emit Bound(asset, auction);
    }

    /// @notice End binding for good. After this the registry cannot be changed by anyone.
    function lock() external {
        if (msg.sender != BINDER) revert NotBinder();
        locked = true;
        emit BindingLocked();
    }

    /// @notice Write one close. Only the bound auction of the asset, once per trading day.
    function record(ClosePrint calldata p) external {
        if (auctionOf[p.asset] != msg.sender) revert NotAuction();
        if (hasClose[p.asset][p.tradingDay]) revert AlreadyRecorded();
        hasClose[p.asset][p.tradingDay] = true;
        _byDay[p.asset][p.tradingDay] = p;
        if (p.tradingDay >= _latest[p.asset].tradingDay) _latest[p.asset] = p;
        if (p.source == SOURCE_AUCTION && p.tradingDay >= _latestAuction[p.asset].tradingDay) _latestAuction[p.asset] = p;
        emit ClosePrinted(p.asset, p.tradingDay, p.source, p.price, p.matchedVolume, p.referencePrice, p.orders, p.owners);
    }

    /// @notice The most recent print of any source. Check `source` before using `price`.
    function latestClose(address asset) external view returns (ClosePrint memory) {
        return _latest[asset];
    }

    /// @notice The most recent print whose source is AUCTION, or an empty print when none exists.
    function latestAuctionClose(address asset) external view returns (ClosePrint memory) {
        return _latestAuction[asset];
    }

    /// @notice The print of one trading day, or an empty print when that day has none. Check `hasClose` first.
    function closeOn(address asset, uint32 tradingDay) external view returns (ClosePrint memory) {
        return _byDay[asset][tradingDay];
    }
}
