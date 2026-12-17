// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BellSharedFactory, CreateRequestV7, CreateResultV7} from "../../src/v7/BellSharedFactory.sol";
import {BellSharedHook} from "../../src/v7/BellSharedHook.sol";
import {BellSharedLens} from "../../src/v7/BellSharedLens.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LiquidityAmounts} from "../../lib/v4-periphery/src/libraries/LiquidityAmounts.sol";

interface VmPool {
    function startBroadcast(address who) external;
    function stopBroadcast() external;
    function startPrank(address who) external;
    function stopPrank() external;
    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);
    function envOr(string calldata name, int256 defaultValue) external view returns (int256);
    function envOr(string calldata name, address defaultValue) external view returns (address);
    function envAddress(string calldata name) external view returns (address);
    function envBytes32(string calldata name) external view returns (bytes32);
    function envUint(string calldata name) external view returns (uint256);
    function envInt(string calldata name) external view returns (int256);
}

/// @title CreateOfficialPool
/// @notice Creates one official pool (NVDA first, then ANT) through the v7.1 BellSharedFactory from the lead's wallet. It spends the
/// 49 USDG service fee and the seed, so it refuses unless chain id is 4663, V7_POOL_BROADCAST=yes and V7_POOL_CONFIRM carries the
/// phrase. Without --broadcast and the creator's key it only simulates.
///
/// Environment:
///   V7_FACTORY           deployed BellSharedFactory (default v7.1 mainnet: 0x1564ebA555b7a55FFd9A475bdB609fCf21065C84)
///   V7_CREATOR           creator wallet (e.g. deployer 0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399)
///   V7_STOCK             stock token address (NVDA: 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC)
///   V7_STOCK_ID          asset registry bytes32 id for the stock
///   V7_USDG_AMOUNT       raw 6-dec USDG seed (e.g. 100000000 = 100 USDG; total USDG pulled is V7_USDG_AMOUNT + 49000000)
///   V7_STOCK_AMOUNT      raw 18-dec stock seed (roughly equal USD value to V7_USDG_AMOUNT)
///   V7_TICK              multiple of 60 near current spot price (e.g. for NVDA ~$119: tick ~228480)
///   V7_HALF_RANGE_TICKS  half-width in ticks, multiple of 60 (default 300 ≈ ±3%; 240 ≈ ±2.4%; 480 ≈ ±4.9%)
contract CreateOfficialPool {
    VmPool internal constant vm = VmPool(address(uint160(uint256(keccak256("hevm cheat code")))));
    event log_named_uint(string key, uint256 val);
    event log_named_int(string key, int256 val);
    event log_named_bytes32(string key, bytes32 val);
    event log_named_address(string key, address val);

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
        int24 halfRange = int24(vm.envOr("V7_HALF_RANGE_TICKS", int256(300)));
        address lensAddr = vm.envOr("V7_LENS", address(0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853));

        CreateRequestV7 memory r = _buildRequest(factory, creator, stock, vm.envBytes32("V7_STOCK_ID"), usdgAmount, stockAmount, tick, halfRange);
        vm.startBroadcast(creator);
        IERC20(USDG).approve(address(factory), r.amountMax[0] + factory.serviceFee());
        IERC20(stock).approve(address(factory), r.amountMax[1]);
        CreateResultV7 memory res = factory.createAndSeed(r);
        if (lensAddr != address(0)) BellSharedLens(lensAddr).register(res.poolId);
        vm.stopBroadcast();
        _logResult(factory, res, tick, halfRange);
    }

    /// @notice Fork-only dry run: simulates creating the pool against live mainnet v7.1 contracts using balances already dealt
    /// or pranked on a fork, then verifies the pool in BellSharedHook and BellSharedLens. Never broadcasts.
    function rehearse(address creator, address factoryAddr, address lensAddr, address stock, bytes32 stockId, uint128 usdgAmount, uint128 stockAmount, int24 tick, int24 halfRange) external returns (CreateResultV7 memory res) {
        require(block.chainid == 4663, "chain 4663 fork only");
        BellSharedFactory factory = BellSharedFactory(factoryAddr);
        CreateRequestV7 memory r = _buildRequest(factory, creator, stock, stockId, usdgAmount, stockAmount, tick, halfRange);
        vm.startPrank(creator);
        IERC20(USDG).approve(address(factory), r.amountMax[0] + factory.serviceFee());
        IERC20(stock).approve(address(factory), r.amountMax[1]);
        res = factory.createAndSeed(r);
        if (lensAddr != address(0)) BellSharedLens(lensAddr).register(res.poolId);
        vm.stopPrank();
        _logResult(factory, res, tick, halfRange);
        if (lensAddr != address(0)) {
            BellSharedLens lens = BellSharedLens(lensAddr);
            (bool ok, bytes4 reason, uint256 out, uint24 feePips, uint256 maxIn) = lens.quoteExactIn(res.poolId, true, 1e6);
            emit log_named_uint("lens quote 1 USDG ok", ok ? 1 : 0);
            emit log_named_bytes32("lens reason", bytes32(reason));
            emit log_named_uint("lens amountOut", out);
            emit log_named_uint("lens feePips", feePips);
            emit log_named_uint("lens maxIn USDG (raw)", maxIn);
        }
    }

    function _buildRequest(
        BellSharedFactory factory,
        address creator,
        address stock,
        bytes32 stockId,
        uint128 usdgAmount,
        uint128 stockAmount,
        int24 tick,
        int24 halfRange
    ) internal view returns (CreateRequestV7 memory r) {
        require(usdgAmount >= factory.minSeedUsdg() + 1e6, "seed under the factory's minimum plus 1 USDG");
        require(stockAmount > 1e12, "stock seed too small");
        require(tick % 60 == 0, "tick must be a multiple of 60");
        require(halfRange >= 60 && halfRange <= 6000 && halfRange % 60 == 0, "halfRange must be 60..6000 multiple of 60");
        // USDG must sort first for the pairs v7 supports (USDG 0x5fc5... sorts before NVDA and ANT)
        require(USDG < stock, "this script is for stock tokens that sort after USDG");

        uint160 sqrtP = TickMath.getSqrtPriceAtTick(tick);
        int24 tickLower = tick - halfRange;
        int24 tickUpper = tick + halfRange;
        // Leave 10 wei / 1e12 wei rounding margin inside amountMax so exact wallet balances (seed + 49 USDG) never over-pull.
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtP, TickMath.getSqrtPriceAtTick(tickLower), TickMath.getSqrtPriceAtTick(tickUpper), usdgAmount - 10, stockAmount - 1e12
        );
        r = CreateRequestV7({
            token0: USDG,
            token1: stock,
            asset0: USDG_ID,
            asset1: stockId,
            nonce: factory.nonces(creator),
            deadline: uint64(block.timestamp + 1800),
            recipient: creator,
            sqrtPriceX96: sqrtP,
            tickLower: tickLower,
            tickUpper: tickUpper,
            liquidity: liquidity,
            amountMax: [usdgAmount, stockAmount],
            maxServiceFee: factory.serviceFee()
        });
    }

    function _logResult(BellSharedFactory factory, CreateResultV7 memory res, int24 tick, int24 halfRange) internal {
        BellSharedHook hook = factory.hook();
        emit log_named_bytes32("poolId", res.poolId);
        emit log_named_uint("tokenId", res.tokenId);
        emit log_named_uint("liquidity", res.liquidity);
        emit log_named_int("tickLower", tick - halfRange);
        emit log_named_int("tickUpper", tick + halfRange);
        emit log_named_uint("seed principal USDG (raw)", res.seedPrincipal[0]);
        emit log_named_uint("seed principal stock (raw)", res.seedPrincipal[1]);
        emit log_named_address("hook", address(hook));
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
