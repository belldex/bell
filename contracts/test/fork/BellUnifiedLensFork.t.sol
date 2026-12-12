// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BellUnifiedLens} from "../../src/BellUnifiedLens.sol";
import {BellHook} from "../../src/BellHook.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolConfig} from "../../src/types/ProtocolTypes.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";

interface Vm {
    function createSelectFork(string calldata) external returns (uint256);
    function createSelectFork(string calldata, uint256) external returns (uint256);
    function envString(string calldata) external view returns (string memory);
    function envOr(string calldata, uint256) external view returns (uint256);
    function readFile(string calldata) external view returns (string memory);
    function writeFile(string calldata, string calldata) external;
    function parseJsonAddress(string calldata, string calldata) external pure returns (address);
    function parseJsonBytes32(string calldata, string calldata) external pure returns (bytes32);
    function keyExistsJson(string calldata, string calldata) external view returns (bool);
    function prank(address) external;
    function warp(uint256) external;
    function snapshotState() external returns (uint256);
    function revertToState(uint256) external returns (bool);
    function toString(uint256) external pure returns (string memory);
}

interface IToken {
    function transfer(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
}

/// @dev A plain exact-input router with no slippage limit, paying from its own balance.
contract PlainSwapper is IUnlockCallback {
    IPoolManager private immutable pm;

    constructor(IPoolManager manager) {
        pm = manager;
    }

    function swap(PoolKey memory key, bool zeroForOne, uint256 amountIn) external returns (uint256) {
        return abi.decode(pm.unlock(abi.encode(key, zeroForOne, amountIn)), (uint256));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm));
        (PoolKey memory key, bool zeroForOne, uint256 amountIn) = abi.decode(data, (PoolKey, bool, uint256));
        BalanceDelta d = pm.swap(
            key,
            SwapParams(zeroForOne, -int256(amountIn), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1),
            ""
        );
        int128 spent = zeroForOne ? d.amount0() : d.amount1();
        int128 got = zeroForOne ? d.amount1() : d.amount0();
        Currency input = zeroForOne ? key.currency0 : key.currency1;
        if (spent < 0) {
            pm.sync(input);
            IToken(Currency.unwrap(input)).transfer(address(pm), uint128(-spent));
            pm.settle();
        }
        if (got > 0) pm.take(zeroForOne ? key.currency1 : key.currency0, address(this), uint128(got));
        return abi.encode(uint256(uint128(got > 0 ? got : int128(0))));
    }
}

contract BellUnifiedLensForkTest {
    using StateLibrary for IPoolManager;

    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    BellUnifiedLens private lens;
    PlainSwapper private swapper;
    bytes32[] private pools;
    uint256 private seed = uint256(keccak256("BELL_UNIFIED_LENS"));
    uint256 private quotedOk;
    uint256 private quotedBlocked;
    uint256 private maxInProbes;
    bytes32[] private funded;

    function _rand() private returns (uint256) {
        seed = uint256(keccak256(abi.encode(seed)));
        return seed;
    }

    function _setUpPools() private {
        string memory json = vm.readFile("../evidence/integrations/pools.json");
        address[] memory factories = new address[](4);
        factories[0] = 0xf677edc6346be53686E6DD42374A744cab9d0A5B;
        factories[1] = 0xcf3E5C2ae1915631055ca47aAf353f4d2743aF50;
        factories[2] = 0xF6b38e322Ce6d8F9F836921278e13aE55F525569;
        factories[3] = 0x86e770E2f2B7Fb9511bC5901DcdEC12E0b916a91;
        // Older blocks are replayed too, where the later factories and pools do not exist yet.
        uint256 present;
        for (uint256 i; i < factories.length; ++i) {
            if (factories[i].code.length != 0) factories[present++] = factories[i];
        }
        assembly ("memory-safe") {
            mstore(factories, present)
        }
        lens = new BellUnifiedLens(factories);
        for (uint256 i;; ++i) {
            string memory at = string.concat(".pools[", vm.toString(i), "]");
            if (!vm.keyExistsJson(json, at)) break;
            address hook = vm.parseJsonAddress(json, string.concat(at, ".hook"));
            if (hook.code.length != 0) {
                pools.push(lens.register(hook, vm.parseJsonBytes32(json, string.concat(at, ".salt"))));
            }
        }
        require(pools.length != 0, "pools missing");
        // A pool holds swaps as RECOVERY_PENDING after a session change until someone, anyone, refreshes it.
        for (uint256 k; k < 3; ++k) {
            for (uint256 i; i < pools.length; ++i) {
                try BellHook(lens.hookForPool(pools[i])).refreshState() {} catch {}
            }
            vm.warp(block.timestamp + 61);
        }
        swapper = new PlainSwapper(IPoolManager(IPoolManagerFinder.manager(BellHook(lens.hookForPool(pools[0])))));
    }

    function _key(address hook) private view returns (PoolKey memory) {
        PoolConfig memory c = BellHook(hook).config();
        return PoolKey(Currency.wrap(c.token0), Currency.wrap(c.token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, c.tickSpacing, IHooks(hook));
    }

    function _unwrap(bytes memory reason) private pure returns (bytes4 selector) {
        selector = bytes4(reason);
        if (selector == CustomRevert.WrappedError.selector) {
            bytes memory rest = new bytes(reason.length - 4);
            for (uint256 i; i < rest.length; ++i) rest[i] = reason[i + 4];
            (,, bytes memory inner,) = abi.decode(rest, (address, bytes4, bytes, bytes));
            selector = bytes4(inner);
        }
    }

    function _held(bytes32 poolId, bool zeroForOne) private view returns (uint256) {
        PoolKey memory key = _key(lens.hookForPool(poolId));
        return IToken(Currency.unwrap(zeroForOne ? key.currency0 : key.currency1)).balanceOf(
            IPoolManagerFinder.manager(BellHook(lens.hookForPool(poolId)))
        );
    }

    function _real(bytes32 poolId, bool zeroForOne, uint256 amountIn) private returns (bool ok, uint256 out, bytes4 why) {
        PoolKey memory key = _key(lens.hookForPool(poolId));
        address input = Currency.unwrap(zeroForOne ? key.currency0 : key.currency1);
        address holder = address(IPoolManagerFinder.manager(BellHook(lens.hookForPool(poolId))));
        uint256 state = vm.snapshotState();
        uint256 available = IToken(input).balanceOf(holder);
        require(available >= amountIn, "manager balance");
        vm.prank(holder);
        IToken(input).transfer(address(swapper), amountIn);
        try swapper.swap(key, zeroForOne, amountIn) returns (uint256 got) {
            (ok, out) = (true, got);
        } catch (bytes memory reason) {
            why = _unwrap(reason);
        }
        vm.revertToState(state);
    }

    function _run(uint256 rounds) private {
        // Four rounds in five go to a pool that has liquidity right now, so fills are compared and not only refusals.
        IPoolManager manager = IPoolManager(IPoolManagerFinder.manager(BellHook(lens.hookForPool(pools[0]))));
        for (uint256 i; i < pools.length; ++i) {
            if (manager.getLiquidity(PoolId.wrap(pools[i])) != 0) funded.push(pools[i]);
        }
        for (uint256 n; n < rounds; ++n) {
            bytes32 poolId = funded.length != 0 && n % 5 != 3 ? funded[n % funded.length] : pools[n % pools.length];
            bool zeroForOne = _rand() & 1 == 0;
            uint256 cap;
            {
                (,,,, uint256 maxIn) = lens.quoteExactIn(poolId, zeroForOne, 1);
                cap = maxIn;
            }
            PoolKey memory key = _key(lens.hookForPool(poolId));
            address input = Currency.unwrap(zeroForOne ? key.currency0 : key.currency1);
            uint256 held = IToken(input).balanceOf(address(IPoolManagerFinder.manager(BellHook(lens.hookForPool(poolId)))));
            uint256 top = cap == 0 ? held / 1000 + 1 : cap;
            // Four in five inside the current limit, one in five above it, so refusals are compared too.
            uint256 amount = n % 5 == 4 ? top + 1 + (_rand() % top) : 1 + (_rand() % top);
            if (amount > held) amount = held;
            (bool ok, bytes4 reason, uint256 quoted,,) = lens.quoteExactIn(poolId, zeroForOne, amount);
            (bool realOk, uint256 got, bytes4 why) = _real(poolId, zeroForOne, amount);
            require(ok == realOk, string.concat("admission differs at round ", vm.toString(n)));
            if (ok) {
                require(quoted == got, string.concat("output differs at round ", vm.toString(n)));
                ++quotedOk;
            } else {
                require(reason == why, string.concat("reason differs at round ", vm.toString(n)));
                ++quotedBlocked;
            }
            if (cap > 1 && cap <= held && n % 5 == 0) {
                (bool fits,,) = _real(poolId, zeroForOne, cap);
                require(fits, "maxIn does not clear");
                ++maxInProbes;
            }
        }
    }

    function testQuotesMatchRealSwaps() public {
        string memory rpc = vm.envString("BELL_FORK_RPC");
        uint256 forkBlock = vm.envOr("BELL_FORK_BLOCK", uint256(0));
        if (forkBlock == 0) vm.createSelectFork(rpc);
        else vm.createSelectFork(rpc, forkBlock);
        _setUpPools();
        _run(vm.envOr("BELL_FORK_ROUNDS", uint256(500)));
        vm.writeFile(
            string.concat("../evidence/integrations/lens-fork-", vm.toString(block.number), ".json"),
            string.concat(
                '{"block":', vm.toString(block.number), ',"timestamp":', vm.toString(block.timestamp),
                ',"pools":', vm.toString(pools.length), ',"fundedPools":', vm.toString(funded.length), ',"matchedFilled":', vm.toString(quotedOk),
                ',"matchedRefused":', vm.toString(quotedBlocked), ',"maxInCleared":', vm.toString(maxInProbes), "}\n"
            )
        );
    }
}

library IPoolManagerFinder {
    function manager(BellHook hook) internal view returns (address) {
        return hook.config().poolManager;
    }
}
