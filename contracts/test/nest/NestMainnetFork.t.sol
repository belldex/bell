// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {NestTestBase} from "./NestTestBase.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CloseRegistry} from "../../src/auction/CloseRegistry.sol";
import {NestTypes} from "../../src/nest/NestTypes.sol";
import {NestFactory} from "../../src/nest/NestFactory.sol";
import {NestAccount} from "../../src/nest/NestAccount.sol";
import {NestCloseRouter} from "../../src/nest/NestCloseRouter.sol";

/// @notice Fork test against live Robinhood Chain mainnet (chainId 4663) contracts.
/// @dev Skips cleanly if RH_MAINNET_RPC_SECONDARY is not configured in the environment.
contract NestMainnetForkTest is NestTestBase {
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address internal constant ANT = 0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373;
    address internal constant CLOSE_REGISTRY = 0x60550cab912Ec7132CeDab638d258F349f4AEa58;
    address internal constant ASSET_REGISTRY = 0xb02cD68bCB8D3C624b7E3AfD3a9F48a4C64D9b18;
    address internal constant HASH_SIG_VERIFIER = 0x0A02a186b905C9905DbA5Bba53882199821F794e;
    address internal constant FEE_RECIPIENT = 0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC;

    function test_mainnetForkCompatibilityWithLiveCloseRegistryAndVerifier() public {
        string memory rpc = vm.envOr("RH_MAINNET_RPC_SECONDARY", string(""));
        if (bytes(rpc).length == 0) return;

        vm.createSelectFork(rpc);
        assertEq(block.chainid, 4663);

        // Verify live CloseRegistry already holds NVDA's real Dec 8 auction close ($130.23)
        CloseRegistry.ClosePrint memory nvdaClose = CloseRegistry(CLOSE_REGISTRY).latestAuctionClose(NVDA);
        assertTrue(nvdaClose.price > 100e18 && nvdaClose.price < 200e18, "live NVDA auction close");
        assertEq(nvdaClose.source, CloseRegistry(CLOSE_REGISTRY).SOURCE_AUCTION());

        // Deploy immutable NestFactory + NestCloseRouter against live mainnet contracts
        NestFactory factory = new NestFactory(
            USDG, CLOSE_REGISTRY, ASSET_REGISTRY, HASH_SIG_VERIFIER, FEE_RECIPIENT, 5_000_000_000
        );
        NestCloseRouter router = factory.ROUTER();
        assertEq(router.FACTORY(), address(factory));
        assertEq(router.FEE_RECIPIENT(), FEE_RECIPIENT);

        // Open a personal Nest with a SHRINCS commitment and queue a 2-stock plan (NVDA + ANT)
        address user = address(0xA11CE4663);
        address recovery = address(0xBEEF4663);
        vm.prank(user);
        NestAccount nest = NestAccount(factory.create(keccak256("mainnet-fork-pq"), recovery, 64));

        address[] memory assets = new address[](2);
        assets[0] = NVDA;
        assets[1] = ANT;
        uint16[] memory weights = new uint16[](2);
        weights[0] = 6000;
        weights[1] = 4000;

        vm.prank(user);
        nest.queuePlan(
            NestTypes.Plan({
                contributionUsdg: 100_000_000,
                cadence: NestTypes.CADENCE_WEEKLY,
                assets: assets,
                weightsBps: weights,
                driftBps: 500
            })
        );

        vm.warp(block.timestamp + 24 hours);
        nest.activatePlan();
        assertTrue(nest.hasActivePlan());

        // Verify N7 against the REAL live HashSigVerifier on Robinhood Chain: ECDSA alone reverts
        vm.prank(user);
        vm.expectRevert();
        nest.withdraw(USDG, 1_000_000, user, block.timestamp + 1 hours, hex"1234");
    }
}
