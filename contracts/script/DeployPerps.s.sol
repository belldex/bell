// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {PerpsClearinghouse as CH} from "../src/perps/PerpsClearinghouse.sol";
import {PerpsVault} from "../src/perps/PerpsVault.sol";
import {SiliquaAdapter} from "../src/perps/SiliquaAdapter.sol";
import {SiliquaFastOracle, ISiliquaOperators} from "../src/perps/SiliquaFastOracle.sol";
import {OperatorList} from "../src/perps/testnet/OperatorList.sol";
import {PerpsTestUSDG} from "../src/perps/testnet/PerpsTestUSDG.sol";

interface Vm {
    function envUint(string calldata) external view returns (uint256);
    function addr(uint256) external pure returns (address);
    function startBroadcast(uint256) external;
    function stopBroadcast() external;
}

/// @notice Deploys BELL Perps on Siliqua's fast values. On testnet it also deploys a copy of the operator
/// list and the faucet token; the reports themselves are the same ones mainnet accepts.
contract DeployPerps {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private constant MAINNET_ORACLE = 0xB42CeA618e0fF2B964ED7919aef71B4ac8CA4f35;
    address private constant MAINNET_USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    function run() external {
        uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(key);
        bool mainnet = block.chainid == 4663;
        require(mainnet || block.chainid == 46630, "wrong chain");

        vm.startBroadcast(key);
        address usdg = mainnet ? MAINNET_USDG : address(new PerpsTestUSDG());
        address operators = mainnet ? MAINNET_ORACLE : address(new OperatorList(_operators()));
        SiliquaFastOracle oracle = new SiliquaFastOracle(ISiliquaOperators(operators), _siliquaDomain());
        SiliquaAdapter adapter = new SiliquaAdapter(oracle);
        PerpsVault vault = new PerpsVault(IERC20(usdg), 8_000);
        CH ch = new CH(IERC20(usdg), vault, adapter, deployer, deployer);
        vault.bind(address(ch));

        uint96 perAccount = mainnet ? 4e6 : 1_000e6;
        ch.addMarket(_market("GRI-H100", perAccount));
        ch.addMarket(_market("GRI-B200", perAccount));
        ch.addMarket(_market("GRI-4090", perAccount));
        if (mainnet) {
            // A small deposit cap for the first weeks, then every parameter change waits 24 hours.
            ch.setLimits(20_000, 100e6);
            address[] memory operators = new address[](1);
            operators[0] = deployer;
            TimelockController timelock = new TimelockController(24 hours, operators, operators, address(0));
            ch.setRoles(address(timelock), deployer);
        }
        vm.stopBroadcast();
    }

    function _operators() private pure returns (address[] memory list) {
        list = new address[](3);
        list[0] = 0x1DEFE68b4b385D0d1b49363842fA2289cAFdFFEE;
        list[1] = 0x410885b7d802D0823a0391da7F9A5609F01851aF;
        list[2] = 0x7a324b340da9ea8c3EcF8F40e2E057CE4c7C9D62;
    }

    /// @dev Operators sign fast values in the domain of Siliqua's mainnet oracle.
    function _siliquaDomain() private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("SiliquaOracle"),
                keccak256("1"),
                uint256(4663),
                MAINNET_ORACLE
            )
        );
    }

    function _market(string memory name, uint96 perAccount) private pure returns (CH.MarketConfig memory) {
        return CH.MarketConfig({
            indexId: keccak256(bytes(name)),
            maxLeverageX100: 200,
            maintenanceBps: 1_000,
            feeBps: 10,
            liquidationBps: 100,
            maxImpactBps: 50,
            maxOiShareBps: 5_000,
            maxFundingPpm: 1_000,
            borrowBasePpm: 100,
            borrowSlopePpm: 400,
            minNotional: 2e6,
            maxAccountNotional: perAccount
        });
    }
}
