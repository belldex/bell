// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title PerpsVault
/// @notice The single counterparty of every BELL Perps position. LP shares are claims on `assets`;
/// `insurance` is a separate bucket that pays trader profits first and belongs to no LP.
/// Only the clearinghouse moves money in or out.
contract PerpsVault is ERC20 {
    using SafeERC20 for IERC20;

    error NotClearinghouse();
    error NotBinder();
    error AlreadyBound();
    error BadReserveBps();

    uint256 private constant VIRTUAL_SHARES = 1e12;

    IERC20 public immutable usdg;
    /// @notice Share of assets plus insurance that open positions may reserve.
    uint256 public immutable reserveBps;
    address private immutable binder;

    address public clearinghouse;
    uint256 public assets;
    uint256 public insurance;
    uint256 public reserved;

    modifier onlyClearinghouse() {
        if (msg.sender != clearinghouse) revert NotClearinghouse();
        _;
    }

    constructor(IERC20 usdg_, uint256 reserveBps_) ERC20("BELL Perps Vault", "bpUSDG") {
        if (reserveBps_ == 0 || reserveBps_ > 9_000) revert BadReserveBps();
        usdg = usdg_;
        reserveBps = reserveBps_;
        binder = msg.sender;
    }

    function bind(address clearinghouse_) external {
        if (msg.sender != binder) revert NotBinder();
        if (clearinghouse != address(0)) revert AlreadyBound();
        clearinghouse = clearinghouse_;
    }

    /// @notice Most that may be reserved right now.
    function capacity() public view returns (uint256) {
        return ((assets + insurance) * reserveBps) / 10_000;
    }

    function canReserve(uint256 amount) external view returns (bool) {
        return reserved + amount <= capacity();
    }

    function reserve(uint256 amount) external onlyClearinghouse {
        reserved += amount;
    }

    function release(uint256 amount) external onlyClearinghouse {
        reserved -= amount;
    }

    /// @dev The clearinghouse transfers the USDG before calling.
    function credit(uint256 toAssets, uint256 toInsurance) external onlyClearinghouse {
        assets += toAssets;
        insurance += toInsurance;
    }

    /// @notice Pays a trader's profit to the clearinghouse, insurance first.
    function pay(uint256 amount) external onlyClearinghouse {
        uint256 fromInsurance = amount > insurance ? insurance : amount;
        insurance -= fromInsurance;
        assets -= amount - fromInsurance;
        usdg.safeTransfer(clearinghouse, amount);
    }

    function deposit(address owner, uint256 amount, uint256 nav) external onlyClearinghouse returns (uint256 shares) {
        shares = (amount * (totalSupply() + VIRTUAL_SHARES)) / (nav + 1);
        assets += amount;
        _mint(owner, shares);
    }

    /// @notice Burns shares held by the clearinghouse. Returns false, changing nothing, when the
    /// withdrawal would leave open positions under-reserved.
    function withdraw(address to, uint256 shares, uint256 nav) external onlyClearinghouse returns (bool, uint256 out) {
        out = (shares * (nav + 1)) / (totalSupply() + VIRTUAL_SHARES);
        if (out > assets) return (false, 0);
        if (reserved > ((assets - out + insurance) * reserveBps) / 10_000) return (false, 0);
        assets -= out;
        _burn(clearinghouse, shares);
        usdg.safeTransfer(to, out);
        return (true, out);
    }
}
