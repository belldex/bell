// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BellSharedHook, PoolInit, SharedDeps} from "../../src/v7/BellSharedHook.sol";
import {BellSharedValidator} from "../../src/v7/BellSharedValidator.sol";
import {BellSharedAuctionRegistry} from "../../src/v7/BellSharedAuctionRegistry.sol";
import {BellPolicyOracleV3} from "../../src/BellPolicyOracleV3.sol";
import {BellModeEvaluator} from "../../src/BellModeEvaluator.sol";
import {AssetDescriptor, CalendarLeaf, PolicyView, PoolState, Buckets} from "../../src/types/ProtocolTypes.sol";
import {PolicyConstants} from "../../src/libraries/PolicyConstants.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LiquidityAmounts} from "../../lib/v4-periphery/src/libraries/LiquidityAmounts.sol";

interface Vm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function warp(uint256 newTimestamp) external;
    function roll(uint256 newHeight) external;
    function store(address target, bytes32 slot, bytes32 value) external;
    function load(address target, bytes32 slot) external view returns (bytes32);
    function getNonce(address account) external view returns (uint64);
    function setNonce(address account, uint64 nonce) external;
    function setNonceUnsafe(address account, uint64 nonce) external;
    function computeCreateAddress(address deployer, uint256 nonce) external pure returns (address);
    function expectRevert() external;
    function expectRevert(bytes calldata revertData) external;
    function expectRevert(bytes4 selector) external;
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function record() external;
    function accesses(address target) external returns (bytes32[] memory reads, bytes32[] memory writes);
    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory);
}

contract SToken {
    uint8 public immutable decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(uint8 d) {
        decimals = d;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        if (a != type(uint256).max) allowance[from][msg.sender] = a - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract SDummy {}

contract SAssets {
    mapping(bytes32 => AssetDescriptor) private _d;
    mapping(address => bytes32) private _idForToken;

    function set(AssetDescriptor calldata d) external {
        _d[d.id] = d;
        _idForToken[d.token] = d.id;
    }

    function descriptor(bytes32 id) external view returns (AssetDescriptor memory) {
        return _d[id];
    }

    function descriptorIdForToken(address token) external view returns (bytes32) {
        return _idForToken[token];
    }
}

contract SCalendar {
    mapping(bytes32 => CalendarLeaf) private _cur;

    function setCurrent(CalendarLeaf calldata leaf) external {
        _cur[leaf.assetId] = leaf;
    }

    function currentInterval(bytes32 id) external view returns (CalendarLeaf memory) {
        return _cur[id];
    }

    mapping(bytes32 => CalendarLeaf) private _nxt;

    function setNext(CalendarLeaf calldata leaf) external {
        _nxt[leaf.assetId] = leaf;
    }

    function nextInterval(bytes32 id) external view returns (CalendarLeaf memory) {
        return _nxt[id];
    }
}

contract SSafety {
    mapping(bytes32 => bool) public paused;
    mapping(bytes32 => uint64) public nonce;
    address public governance;

    constructor(address governance_) {
        governance = governance_;
    }

    function setPause(bytes32 target, bool value) external {
        paused[target] = value;
        if (value) nonce[target] += 1;
    }

    function pauseState(bytes32 target) external view returns (bool, uint64) {
        return (paused[target], nonce[target]);
    }
}

contract SHalt {
    mapping(bytes32 => uint64) public until;

    function setHalt(bytes32 id, uint64 value) external {
        until[id] = value;
    }

    function haltedUntil(bytes32 id) external view returns (uint64) {
        return until[id];
    }
}

/// @dev Stands in for the factory in auction tests: reports the hook and is the caller the registry and module trust.
contract SFactoryShim {
    address public hook;

    function setHook(address h) external {
        hook = h;
    }

    function bind(address registry, address module) external {
        (bool ok,) = registry.call(abi.encodeWithSignature("setAuctionFactoryModule(address)", module));
        require(ok, "bind");
    }

    function create(address module, bytes32 poolId) external returns (address auction) {
        (bool ok, bytes memory ret) = module.call(abi.encodeWithSignature("createAuction(bytes32)", poolId));
        require(ok, "create");
        auction = abi.decode(ret, (address));
    }
}

contract SAuctionRegistry {
    mapping(bytes32 => bool) public blocked;

    function setBlocked(bytes32 id, bool v) external {
        blocked[id] = v;
    }

    function blocksSwaps(bytes32 id) external view returns (bool) {
        return blocked[id];
    }

    function auctionFor(bytes32) external pure returns (address) {
        return address(0);
    }
}

/// @dev Stands in for the canonical PositionManager: it is the locker the hook sees as `sender`, and reports the
/// pranked caller through `msgSender()` like the real one does.
contract SMiniPositionManager is IUnlockCallback {
    IPoolManager public immutable pm;
    address private _who;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    function poolManager() external view returns (address) {
        return address(pm);
    }

    function permit2() external view returns (address) {
        return address(this);
    }

    function msgSender() external view returns (address) {
        return _who;
    }

    function modify(PoolKey memory key, ModifyLiquidityParams memory params, address payer, bytes memory hookData)
        external
        returns (BalanceDelta delta)
    {
        _who = msg.sender;
        delta = abi.decode(pm.unlock(abi.encode(key, params, payer, hookData)), (BalanceDelta));
        _who = address(0);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm), "pm only");
        (PoolKey memory key, ModifyLiquidityParams memory params, address payer, bytes memory hookData) =
            abi.decode(data, (PoolKey, ModifyLiquidityParams, address, bytes));
        (BalanceDelta delta,) = pm.modifyLiquidity(key, params, hookData);
        _settle(key.currency0, payer, delta.amount0());
        _settle(key.currency1, payer, delta.amount1());
        return abi.encode(delta);
    }

    function _settle(Currency c, address payer, int128 amount) private {
        if (amount < 0) {
            pm.sync(c);
            SToken(Currency.unwrap(c)).transferFrom(payer, address(pm), uint128(-amount));
            pm.settle();
        } else if (amount > 0) {
            pm.take(c, payer, uint128(amount));
        }
    }
}

/// @dev What a generic router does: PoolManager.swap with empty hookData, paid by `payer`.
contract SPlainRouter is IUnlockCallback {
    IPoolManager public immutable pm;

    constructor(IPoolManager p) {
        pm = p;
    }

    function swap(PoolKey memory k, bool zeroForOne, int256 amountSpecified, bytes memory hookData)
        external
        returns (BalanceDelta d)
    {
        d = abi.decode(pm.unlock(abi.encode(msg.sender, k, zeroForOne, amountSpecified, hookData)), (BalanceDelta));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm), "pm only");
        (address payer, PoolKey memory k, bool z, int256 a, bytes memory hookData) =
            abi.decode(data, (address, PoolKey, bool, int256, bytes));
        BalanceDelta d = pm.swap(k, SwapParams(z, a, z ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1), hookData);
        _settle(k.currency0, payer, d.amount0());
        _settle(k.currency1, payer, d.amount1());
        return abi.encode(d);
    }

    function _settle(Currency c, address payer, int128 amount) private {
        if (amount < 0) {
            pm.sync(c);
            SToken(Currency.unwrap(c)).transferFrom(payer, address(pm), uint128(-amount));
            pm.settle();
        } else if (amount > 0) {
            pm.take(c, payer, uint128(amount));
        }
    }
}

/// @dev Shared setup for the shared-hook tests. The test contract itself plays the factory.
abstract contract SharedFixture {
    using PoolIdLibrary for PoolKey;

    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint160 internal constant HOOK_FLAG_MASK = 0x3fff;
    uint160 internal constant EXPECTED_HOOK_FLAGS = 0x2cc0;
    uint8 internal constant PHASE_REGULAR = 2;
    uint8 internal constant PHASE_CLOSED = 5;
    uint256 internal constant T0 = 1_700_000_000;

    PoolManager internal manager;
    SToken internal usdg;
    bytes32 internal usdgId = keccak256("USDG");
    SAssets internal assets;
    SCalendar internal calendar;
    SSafety internal safety;
    SHalt internal halt;
    SDummy internal sessions;
    SMiniPositionManager internal pm;
    SPlainRouter internal router;
    BellSharedHook internal hook;
    BellPolicyOracleV3 internal oracle;
    BellModeEvaluator internal evaluator;
    BellSharedValidator internal validator;
    SAuctionRegistry internal auctions;
    address internal governance = address(uint160(uint256(keccak256("governance"))));
    /// @dev When set, the hook binds the factory CREATE address that follows the hook's own (a real factory is deployed next).
    bool internal predictFactory;
    /// @dev When set (with `withAuctionRegistry`), the hook gets the real BellSharedAuctionRegistry, owned by `shim`.
    bool internal realAuctionRegistry;
    SFactoryShim internal shim;
    BellSharedAuctionRegistry internal realRegistry;

    struct PoolRef {
        bytes32 id;
        bytes32 assetId;
        SToken stock;
        PoolKey key;
        uint128 liquidity;
        bytes32 salt;
    }

    function _baseSetup(bool withAuctionRegistry) internal {
        vm.warp(T0);
        manager = new PoolManager(address(this));
        usdg = new SToken(6);
        assets = new SAssets();
        calendar = new SCalendar();
        safety = new SSafety(governance);
        halt = new SHalt();
        sessions = new SDummy();
        pm = new SMiniPositionManager(IPoolManager(address(manager)));
        router = new SPlainRouter(IPoolManager(address(manager)));
        oracle = new BellPolicyOracleV3(address(halt));
        evaluator = new BellModeEvaluator();
        validator = new BellSharedValidator(address(assets), address(safety));
        if (withAuctionRegistry && realAuctionRegistry) {
            shim = new SFactoryShim();
            realRegistry = new BellSharedAuctionRegistry(address(shim));
        } else if (withAuctionRegistry) {
            auctions = new SAuctionRegistry();
        }
        assets.set(_descriptor(usdgId, address(usdg), false, 0));
        hook = _deployHook(!withAuctionRegistry ? address(0) : realAuctionRegistry ? address(realRegistry) : address(auctions));
        if (address(shim) != address(0)) shim.setHook(address(hook));
        usdg.mint(address(this), 1e30);
        usdg.approve(address(pm), type(uint256).max);
        usdg.approve(address(router), type(uint256).max);
    }

    function _descriptor(bytes32 id, address token, bool isStock, uint8 mask) internal view returns (AssetDescriptor memory d) {
        d.id = id;
        d.token = token;
        d.isStock = isStock;
        d.decimals = SToken(token).decimals();
        d.capabilityMask = mask;
        d.expectedCodeHash = token.codehash;
        d.implementationFingerprint = keccak256("impl");
        d.evidenceHash = keccak256("evidence");
    }

    function _deployHook(address auctionRegistry) internal returns (BellSharedHook) {
        SharedDeps memory deps = SharedDeps({
            poolManager: address(manager),
            positionManager: address(pm),
            factory: address(this),
            assetRegistry: address(assets),
            calendarRegistry: address(calendar),
            safetyController: address(safety),
            sessionRegistry: address(sessions),
            policyOracle: oracle,
            modeEvaluator: evaluator,
            validator: validator,
            auctionRegistry: auctionRegistry,
            templateCodeHash: keccak256("template")
        });
        uint64 nonce = vm.getNonce(address(this));
        while (uint160(vm.computeCreateAddress(address(this), nonce)) & HOOK_FLAG_MASK != EXPECTED_HOOK_FLAGS) ++nonce;
        vm.setNonce(address(this), nonce);
        if (predictFactory) deps.factory = vm.computeCreateAddress(address(this), nonce + 1);
        BellSharedHook created = new BellSharedHook(deps);
        // The factory address was predicted as the CREATE address at nonce + 1. Do not rely on how a given Foundry version
        // counts the nonce around `new` (CI runs a different forge than a laptop): pin it, so the next creation is that address.
        if (predictFactory) vm.setNonceUnsafe(address(this), nonce + 1);
        return created;
    }

    function _setSession(bytes32 assetId, uint8 phase) internal {
        calendar.setCurrent(
            CalendarLeaf({
                assetId: assetId,
                year: 2026,
                index: 1,
                start: uint64(block.timestamp - 1000),
                end: uint64(block.timestamp + 100_000),
                phase: phase,
                provenanceHash: keccak256("prov")
            })
        );
    }

    /// @dev A new stock/USDG pool, registered, seeded and activated, all as the factory (this contract).
    function _newPool(string memory name, uint128 usdgAmount, uint128 stockAmount) internal returns (PoolRef memory r) {
        r.stock = new SToken(18);
        r.assetId = keccak256(bytes(name));
        assets.set(_descriptor(r.assetId, address(r.stock), true, 0x1e));
        _setSession(r.assetId, PHASE_REGULAR);
        r.stock.mint(address(this), 1e30);
        r.stock.approve(address(pm), type(uint256).max);
        r.stock.approve(address(router), type(uint256).max);

        bool usdgIs0 = address(usdg) < address(r.stock);
        (address t0, address t1) = usdgIs0 ? (address(usdg), address(r.stock)) : (address(r.stock), address(usdg));
        (bytes32 a0, bytes32 a1) = usdgIs0 ? (usdgId, r.assetId) : (r.assetId, usdgId);
        (uint128 amt0, uint128 amt1) = usdgIs0 ? (usdgAmount, stockAmount) : (stockAmount, usdgAmount);

        int24 lower = -6000;
        int24 upper = 6000;
        uint160 sqrtP = TickMath.getSqrtPriceAtTick(0);
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtP, TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), amt0, amt1
        );
        bytes32 salt = bytes32(uint256(keccak256(bytes(name))));
        bytes32 requestHash = keccak256(abi.encode("request", name));
        r.liquidity = liquidity;
        r.salt = salt;
        r.id = hook.registerPool(
            PoolInit({
                token0: t0,
                token1: t1,
                asset0: a0,
                asset1: a1,
                poolClass: 1,
                requestHash: requestHash,
                tickLower: lower,
                tickUpper: upper,
                salt: salt,
                liquidity: liquidity
            })
        );
        r.key = PoolKey(Currency.wrap(t0), Currency.wrap(t1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
        manager.initialize(r.key, sqrtP);
        pm.modify(r.key, ModifyLiquidityParams(lower, upper, int256(uint256(liquidity)), salt), address(this), "");
        hook.activatePool(r.id, requestHash, 1);
    }

    function _swap(PoolRef memory r, bool zeroForOne, uint256 exactIn) internal returns (BalanceDelta) {
        return router.swap(r.key, zeroForOne, -int256(exactIn), "");
    }

    function _usdgIsToken0(PoolRef memory r) internal view returns (bool) {
        return Currency.unwrap(r.key.currency0) == address(usdg);
    }
}
