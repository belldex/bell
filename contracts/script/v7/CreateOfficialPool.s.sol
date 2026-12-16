// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BellSharedFactory, CreateRequestV7, CreateResultV7} from "../../src/v7/BellSharedFactory.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LiquidityAmounts} from "../../lib/v4-periphery/src/libraries/LiquidityAmounts.sol";

interface VmPool {
    function startBroadcast(address who) external;
    function stopBroadcast() external;
    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);
    function envAddress(string calldata name) external view returns (address);
    function envBytes32(string calldata name) external view returns (bytes32);
    function envUint(string calldata name) external view returns (uint256);
    function envInt(string calldata name) external view returns (int256);
}

/// @title CreateOfficialPool
/// @notice Creates one official pool (NVDA first, then ANT) through the v7 BellSharedFactory from the lead's wallet. It spends the
/// 49 USDG service fee and the seed, so it refuses unless chain id is 4663, V7_POOL_BROADCAST=yes and V7_POOL_CONFIRM carries the
/// phrase. Without --broadcast and the creator's key it only simulates. Not run by anyone yet.
///
/// Environment: V7_FACTORY, V7_CREATOR (the wallet), V7_STOCK (token), V7_STOCK_ID, V7_USDG_AMOUNT (raw, 6 decimals; use
/// at least 1 USDG above the factory's current minimum, because the minimum is checked on the measured principal: 21000000 for a
/// test pool while the minimum is 20 USDG, 101000000 once governance has raised it to 100), V7_STOCK_AMOUNT (raw, 18 decimals), V7_TICK
/// (multiple of 60, the pool price; tick 223320 is about 200 USDG per stock, 231780 about 85.8).
contract CreateOfficialPool {
    VmPool internal constant vm = VmPool(address(uint160(uint256(keccak256("hevm cheat code")))));
    event log_named_uint(string key, uint256 val);
    event log_named_bytes32(string key, bytes32 val);

    string internal constant CONFIRM_PHRASE = "I-CONFIRM-V7-OFFICIAL-POOL-4663";
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    bytes32 internal constant USDG_ID = 0xa10e095b46e9d8b30cd832fb710af91b7a265dcdf04d4e719938d33122c7b9f7;

    function run() external {
        require(block.chainid == 4663, "chain 4663 only");
        require(_eq(vm.envOr("V7_POOL_BROADCAST", "no"), "yes"), "set V7_POOL_BROADCAST=yes");
        require(_eq(vm.envOr("V7_POOL_CONFIRM", ""), CONFIRM_PHRASE), "V7_POOL_CONFIRM does not carry the phrase");
        BellSharedFactory factory = BellSharedFactory(vm.envAddress("V7_FACTORY"));
        address creator = vm.envAddress("V7_CREATOR");
        address stock = vm.envAddress("V7_STOCK");
        uint128 usdgAmount = uint128(vm.envUint("V7_USDG_AMOUNT"));
        uint128 stockAmount = uint128(vm.envUint("V7_STOCK_AMOUNT"));
        int24 tick = int24(vm.envInt("V7_TICK"));
        require(usdgAmount >= factory.minSeedUsdg() + 1e6, "seed under the factory's minimum plus 1 USDG: the measured principal could fall short");
        require(tick % 60 == 0, "tick must be a multiple of 60");
        // USDG must sort first for the pairs v7.0 supports (USDG 0x5fc5… sorts before NVDA and ANT)
        require(USDG < stock, "this script is for stock tokens that sort after USDG");

        uint160 sqrtP = TickMath.getSqrtPriceAtTick(tick);
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtP, TickMath.getSqrtPriceAtTick(tick - 3000), TickMath.getSqrtPriceAtTick(tick + 3000), usdgAmount, stockAmount
        );
        CreateRequestV7 memory r = CreateRequestV7({
            token0: USDG, token1: stock, asset0: USDG_ID, asset1: vm.envBytes32("V7_STOCK_ID"), nonce: factory.nonces(creator),
            deadline: uint64(block.timestamp + 1800), recipient: creator, sqrtPriceX96: sqrtP, tickLower: tick - 3000, tickUpper: tick + 3000,
            liquidity: liquidity, amountMax: [usdgAmount * 11 / 10, stockAmount * 11 / 10], maxServiceFee: 49e6
        });
        vm.startBroadcast(creator);
        IERC20(USDG).approve(address(factory), r.amountMax[0] + 49e6);
        IERC20(stock).approve(address(factory), r.amountMax[1]);
        CreateResultV7 memory res = factory.createAndSeed(r);
        vm.stopBroadcast();
        emit log_named_bytes32("poolId", res.poolId);
        emit log_named_uint("tokenId", res.tokenId);
        emit log_named_uint("seed principal USDG (raw)", res.seedPrincipal[0]);
        emit log_named_uint("seed principal stock (raw)", res.seedPrincipal[1]);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
