// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {CreateOfficialPool} from "../../script/v7/CreateOfficialPool.s.sol";
import {CreateResultV7, BellSharedFactory} from "../../src/v7/BellSharedFactory.sol";
import {BellSharedHook} from "../../src/v7/BellSharedHook.sol";
import {BellSharedLens} from "../../src/v7/BellSharedLens.sol";
import {Actions} from "../../lib/v4-periphery/src/libraries/Actions.sol";
import {IPositionManager} from "../../lib/v4-periphery/src/interfaces/IPositionManager.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface VmRehearsal {
    function prank(address who) external;
    function warp(uint256 newTimestamp) external;
}

interface IERC721Owner {
    function ownerOf(uint256 tokenId) external view returns (address);
}

interface ICalView {
    function currentInterval(bytes32 assetId) external view returns (bytes32, uint16, uint32, uint64, uint64, uint8, bytes32);
}

/// @notice Mainnet-fork rehearsal of launching the official NVDA/USDG pool on the LIVE deployed BELL v7.1 stack
/// with exact wallet balances (149 USDG = 49 fee + 100 seed, ~$100 NVDA) and a concentrated ±3% (±300 tick) range.
contract BellSharedLaunchRehearsalTest {
    VmRehearsal internal constant vm = VmRehearsal(address(uint160(uint256(keccak256("hevm cheat code")))));

    address internal constant DEPLOYER = 0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399;
    address internal constant FEE_RECIPIENT = 0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC;
    address internal constant V71_FACTORY = 0x1564ebA555b7a55FFd9A475bdB609fCf21065C84;
    address internal constant V71_HOOK = 0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0;
    address internal constant V71_LENS = 0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853;
    address internal constant CALENDAR = 0x77813F7A761bfa5722DC5ee1a6E5b4B849D49003;
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    // Live Uniswap v3 NVDA/USDG pool ($1.45M TVL) used strictly as fork-only token donor.
    address internal constant FORK_WHALE = 0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3;
    bytes32 internal constant NVDA_ID = 0x9d718288c84e1620400de986e2d65853512a357734ffcfb2565e15de427f8fe7;

    function test_fork_launchNvdaExact250Budget() external {
        if (block.chainid != 4663 || V71_FACTORY.code.length == 0) return;

        // If the fork head lands right on an unrolled session boundary (e.g. 20:00:00 ET before keeper posts next leaf),
        // step back 10 minutes into the active session so the fork rehearsal is deterministic at any wall-clock time.
        (, , , , uint64 intervalEnd, , ) = ICalView(CALENDAR).currentInterval(NVDA_ID);
        if (intervalEnd == 0) vm.warp(block.timestamp - 600);

        // Exact Phase 1 budget: 149 USDG (49 fee + 100 seed) + 0.84042 NVDA (~$100 at $118.99)
        uint128 seedUsdg = 100e6;
        uint128 seedNvda = 0.84042e18;
        int24 tick = 228540; // ~$118.99 USDG per NVDA
        int24 halfRange = 300; // ±3%

        // Drain any existing deployer dust so we prove EXACT 149 USDG + 0.84042 NVDA works with zero extra buffer.
        uint256 prevUsdg = IERC20(USDG).balanceOf(DEPLOYER);
        if (prevUsdg > 0) {
            vm.prank(DEPLOYER);
            IERC20(USDG).transfer(FORK_WHALE, prevUsdg);
        }
        uint256 prevNvda = IERC20(NVDA).balanceOf(DEPLOYER);
        if (prevNvda > 0) {
            vm.prank(DEPLOYER);
            IERC20(NVDA).transfer(FORK_WHALE, prevNvda);
        }

        vm.prank(FORK_WHALE);
        IERC20(USDG).transfer(DEPLOYER, uint256(seedUsdg) + 49e6);
        vm.prank(FORK_WHALE);
        IERC20(NVDA).transfer(DEPLOYER, seedNvda);

        uint256 feeBefore = IERC20(USDG).balanceOf(FEE_RECIPIENT);

        CreateOfficialPool script = new CreateOfficialPool();
        CreateResultV7 memory res = script.rehearse(
            DEPLOYER, V71_FACTORY, V71_LENS, NVDA, NVDA_ID, seedUsdg, seedNvda, tick, halfRange
        );

        require(res.poolId != bytes32(0), "poolId nonzero");
        require(res.tokenId > 0, "tokenId nonzero");
        require(res.liquidity > 0, "liquidity nonzero");
        require(res.seedPrincipal[0] >= 99e6 && res.seedPrincipal[0] <= seedUsdg, "seedPrincipal USDG in [99, 100]");
        require(IERC20(USDG).balanceOf(FEE_RECIPIENT) - feeBefore == 49e6, "49 USDG returned to protocol fee wallet");
        require(address(BellSharedFactory(V71_FACTORY).hook()) == V71_HOOK, "canonical v7.1 hook");
        require(BellSharedHook(V71_HOOK).seedCaptured(res.poolId), "seed captured on live hook");

        bytes32[] memory listed = BellSharedLens(V71_LENS).listPools();
        require(listed.length >= 1 && listed[listed.length - 1] == res.poolId, "pool listed in BellSharedLens");
    }

    event log_named_uint(string key, uint256 val);
    event log_named_address(string key, address val);
    event log_named_bytes32(string key, bytes32 val);

    /// @notice Proves on a live Mainnet fork using ONLY the deployer's REAL live wallet balances (no cheatcode funding)
    /// that launching NVDA/USDG on v7.1 and immediately withdrawing 100% of liquidity via canonical PositionManager
    /// returns ~100% of both USDG and NVDA back to the deployer wallet.
    function test_fork_liveDeployerSeedAndFullWithdrawal() external {
        if (block.chainid != 4663 || V71_FACTORY.code.length == 0) return;
        address posm = 0x58daec3116aae6D93017bAAea7749052E8a04fA7;

        (, , , , uint64 intervalEnd, , ) = ICalView(CALENDAR).currentInterval(NVDA_ID);
        if (intervalEnd == 0) vm.warp(block.timestamp - 600);

        uint256 startUsdg = IERC20(USDG).balanceOf(DEPLOYER);
        uint256 startNvda = IERC20(NVDA).balanceOf(DEPLOYER);
        if (startUsdg < 69e6 || startNvda < 0.1e18) return; // skip if deployer wallet isn't funded on this fork block

        // Use real deployer balances: reserve 49 USDG service fee + 1 USDG buffer, seed the rest
        uint128 seedUsdg = uint128(startUsdg - 50e6);
        uint128 seedNvda = uint128(startNvda);
        int24 tick = 227820; // ~$127.76 USDG per NVDA (matches live Chainlink ~$127.51)
        int24 halfRange = 300; // ±3%

        emit log_named_uint("1_start_USDG_raw", startUsdg);
        emit log_named_uint("1_start_NVDA_wei", startNvda);

        CreateOfficialPool script = new CreateOfficialPool();
        CreateResultV7 memory res = script.rehearse(
            DEPLOYER, V71_FACTORY, V71_LENS, NVDA, NVDA_ID, seedUsdg, seedNvda, tick, halfRange
        );

        require(IERC721Owner(posm).ownerOf(res.tokenId) == DEPLOYER, "deployer owns LP NFT");
        uint256 afterSeedUsdg = IERC20(USDG).balanceOf(DEPLOYER);
        uint256 afterSeedNvda = IERC20(NVDA).balanceOf(DEPLOYER);
        emit log_named_bytes32("2_poolId", res.poolId);
        emit log_named_uint("2_tokenId", res.tokenId);
        emit log_named_uint("2_liquidity", res.liquidity);
        emit log_named_uint("2_seedPrincipal_USDG_raw", res.seedPrincipal[0]);
        emit log_named_uint("2_seedPrincipal_NVDA_wei", res.seedPrincipal[1]);
        emit log_named_uint("2_walletAfterSeed_USDG_raw", afterSeedUsdg);
        emit log_named_uint("2_walletAfterSeed_NVDA_wei", afterSeedNvda);

        // Immediately withdraw 100% of liquidity directly through canonical Uniswap v4 PositionManager
        bytes memory actions = abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(res.tokenId, uint256(res.liquidity), uint128(0), uint128(0), bytes(""));
        params[1] = abi.encode(Currency.wrap(USDG), Currency.wrap(NVDA), DEPLOYER);

        vm.prank(DEPLOYER);
        IPositionManager(posm).modifyLiquidities(abi.encode(actions, params), block.timestamp + 300);

        uint256 endUsdg = IERC20(USDG).balanceOf(DEPLOYER);
        uint256 endNvda = IERC20(NVDA).balanceOf(DEPLOYER);
        uint256 returnedUsdg = endUsdg - afterSeedUsdg;
        uint256 returnedNvda = endNvda - afterSeedNvda;
        emit log_named_uint("3_returned_USDG_raw", returnedUsdg);
        emit log_named_uint("3_returned_NVDA_wei", returnedNvda);
        emit log_named_uint("3_walletFinal_USDG_raw", endUsdg);
        emit log_named_uint("3_walletFinal_NVDA_wei", endNvda);

        require(IPositionManager(posm).getPositionLiquidity(res.tokenId) == 0, "position fully withdrawn");
        // Uniswap v4 rounds down at most 1-2 wei on mint/burn; prove 100% principal minus <= 5 wei dust returned
        require(returnedUsdg + 5 >= res.seedPrincipal[0], "full USDG principal returned");
        require(returnedNvda + 1000 >= res.seedPrincipal[1], "full NVDA principal returned");
        // Final wallet holds original balances minus ONLY the 49 USDG protocol service fee (which went to FEE_RECIPIENT)
        require(endUsdg + 49e6 + 5 >= startUsdg, "no USDG lost");
        require(endNvda + 1000 >= startNvda, "no NVDA lost");
    }
}
