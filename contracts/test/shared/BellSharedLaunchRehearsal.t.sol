// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {CreateOfficialPool} from "../../script/v7/CreateOfficialPool.s.sol";
import {CreateResultV7, BellSharedFactory} from "../../src/v7/BellSharedFactory.sol";
import {BellSharedHook} from "../../src/v7/BellSharedHook.sol";
import {BellSharedLens} from "../../src/v7/BellSharedLens.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface VmRehearsal {
    function prank(address who) external;
    function warp(uint256 newTimestamp) external;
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
}
