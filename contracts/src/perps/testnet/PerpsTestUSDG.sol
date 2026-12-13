// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Testnet collateral with an open faucet. Has no value.
contract PerpsTestUSDG is ERC20("BELL Perps Test USDG", "tUSDG") {
    uint256 public constant FAUCET_AMOUNT = 1_000e6;

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
    }

    function mint(address to, uint256 amount) external {
        require(amount <= 100_000e6, "too much");
        _mint(to, amount);
    }
}
