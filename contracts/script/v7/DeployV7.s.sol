// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BellSharedHook, SharedDeps} from "../../src/v7/BellSharedHook.sol";
import {BellSharedFactory, CreateRequestV7, CreateResultV7} from "../../src/v7/BellSharedFactory.sol";
import {BellSharedValidator} from "../../src/v7/BellSharedValidator.sol";
import {BellSharedAuctionRegistry} from "../../src/v7/BellSharedAuctionRegistry.sol";
import {BellSharedAuctionModule} from "../../src/v7/BellSharedAuctionModule.sol";
import {BellSharedRouter, SwapRequestV7} from "../../src/v7/BellSharedRouter.sol";
import {BellSharedLens} from "../../src/v7/BellSharedLens.sol";
import {BellPolicyOracleV3} from "../../src/BellPolicyOracleV3.sol";
import {BellModeEvaluator} from "../../src/BellModeEvaluator.sol";
import {PolicyView} from "../../src/types/ProtocolTypes.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LiquidityAmounts} from "../../lib/v4-periphery/src/libraries/LiquidityAmounts.sol";

interface VmV7 {
    function startBroadcast(address who) external;
    function stopBroadcast() external;
    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);
    function envAddress(string calldata name) external view returns (address);
    function computeCreateAddress(address deployer, uint256 nonce) external pure returns (address);
    function computeCreate2Address(bytes32 salt, bytes32 initCodeHash, address deployer) external pure returns (address);
    function getNonce(address who) external view returns (uint64);
    function writeFile(string calldata path, string calldata data) external;
    function exists(string calldata path) external view returns (bool);
    function toString(address value) external pure returns (string memory);
    function toString(bytes32 value) external pure returns (string memory);
    function toString(uint256 value) external pure returns (string memory);
    function deal(address who, uint256 newBalance) external;
    function store(address target, bytes32 slot, bytes32 value) external;
    function load(address target, bytes32 slot) external view returns (bytes32);
    function warp(uint256 timestamp) external;
    function startPrank(address who) external;
    function stopPrank() external;
}

/// @title DeployV7
/// @notice Installs the whole BELL v7 shared-hook stack on Robinhood Chain (4663), in order, with the hook at a CREATE2
/// address carrying the 0x2cc0 hook bits. Writes nothing to any existing contract: it only reads the live asset, calendar,
/// session and safety registries and the HaltRegistry through the new contracts.
///
/// Entry points (build with FOUNDRY_PROFILE=v7):
///   plan()       prints the order, the predicted addresses and the salt. Simulation only; never pass --broadcast.
///   rehearse()   full rehearsal on a fork (V7_REHEARSAL=fork): deploys everything from a throwaway deployer (the only
///                part recorded as transactions, so forge prints its gas and cost estimate), then, with pranks and cheatcode
///                funding that only exist on a fork, creates an NVDA/USDG pool through the factory with a 21 USDG seed,
///                swaps through the router, reads the Lens, and logs gas per step. The throwaway deployer holds no key,
///                so even --broadcast could not send anything.
///   run()        the real deployment. Refuses unless chain id is 4663, V7_BROADCAST=yes, and V7_CONFIRM carries the exact
///                phrase below. It still needs forge's --broadcast and the deployer's key; nobody has authorised it yet.
contract DeployV7 {
    VmV7 internal constant vm = VmV7(address(uint160(uint256(keccak256("hevm cheat code")))));
    event log_named_uint(string key, uint256 val);
    event log_named_address(string key, address val);
    event log_named_bytes32(string key, bytes32 val);
    event log_string(string val);

    string internal constant CONFIRM_PHRASE = "I-CONFIRM-V7-MAINNET-DEPLOY-4663";
    address internal constant CREATE2_PROXY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    // ---- existing contracts, read only ----
    address internal constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address internal constant POSITION_MANAGER = 0x58daec3116aae6D93017bAAea7749052E8a04fA7;
    address internal constant ASSET_REGISTRY = 0xb02cD68bCB8D3C624b7E3AfD3a9F48a4C64D9b18;
    address internal constant CALENDAR_REGISTRY = 0x77813F7A761bfa5722DC5ee1a6E5b4B849D49003;
    address internal constant SESSION_REGISTRY = 0xC8E425140e0967AA07333946444C8A0611058Ae8;
    address internal constant SAFETY = 0x5518541aA2D4b45531d7a2506FA81FFdFb4d505d;
    address internal constant HALT_REGISTRY = 0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B;
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address internal constant SERVICE_RECIPIENT = 0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC;
    address internal constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    bytes32 internal constant USDG_ID = 0xa10e095b46e9d8b30cd832fb710af91b7a265dcdf04d4e719938d33122c7b9f7;
    bytes32 internal constant NVDA_ID = 0x9d718288c84e1620400de986e2d65853512a357734ffcfb2565e15de427f8fe7;

    // ---- auction parameters, the ones the live stack uses ----
    uint32 internal constant AUCTION_LEAD = 600;
    uint32 internal constant SETTLE_TIMEOUT = 900;
    uint32 internal constant MAX_CYCLES = 512;
    uint8 internal constant MAX_ORDERS = 25;
    uint128 internal constant MIN_ORDER_DIVISOR = 100;

    struct Deployed {
        address deployer;
        bytes32 salt;
        BellPolicyOracleV3 oracle;
        address reader;
        BellModeEvaluator evaluator;
        BellSharedValidator validator;
        BellSharedAuctionRegistry registry;
        BellSharedAuctionModule module;
        BellSharedHook hook;
        BellSharedFactory factory;
        BellSharedRouter router;
        BellSharedLens lens;
    }

    // ------------------------------------------------------------------ entry points

    function plan() external {
        address deployer = vm.envAddress("V7_DEPLOYER");
        _assertV7Build();
        vm.startBroadcast(deployer);
        Deployed memory d = _deployAll(deployer, CREATE2_PROXY);
        vm.stopBroadcast();
        _print(d);
        emit log_string("PLAN ONLY: nothing was sent. Do not pass --broadcast to plan().");
    }

    function run() external {
        require(block.chainid == 4663, "v7 deploys on chain 4663 only");
        require(_eq(vm.envOr("V7_BROADCAST", "no"), "yes"), "set V7_BROADCAST=yes to broadcast");
        require(_eq(vm.envOr("V7_CONFIRM", ""), CONFIRM_PHRASE), "V7_CONFIRM does not carry the confirmation phrase");
        string memory manifest = "../deployments/v7/mainnet-4663.json";
        require(!vm.exists(manifest), "a mainnet manifest already exists; v7 is deployed once");
        address deployer = vm.envAddress("V7_DEPLOYER");
        _assertV7Build();
        vm.startBroadcast(deployer);
        Deployed memory d = _deployAll(deployer, CREATE2_PROXY);
        vm.stopBroadcast();
        _print(d);
        vm.writeFile(manifest, _manifest(d, block.chainid));
    }

    function rehearse() external {
        require(_eq(vm.envOr("V7_REHEARSAL", ""), "fork"), "set V7_REHEARSAL=fork (run on a fork, never with --broadcast)");
        _assertV7Build();
        address deployer = address(uint160(uint256(keccak256("bell-v7-rehearsal-deployer"))));
        address creator = address(uint160(uint256(keccak256("bell-v7-rehearsal-creator"))));
        vm.deal(deployer, 100 ether);
        vm.deal(creator, 100 ether);
        _deal(USDG, creator, 1000e6);
        _deal(NVDA, creator, 10e18);

        uint256 g = gasleft();
        vm.startBroadcast(deployer);
        Deployed memory d = _deployAll(deployer, CREATE2_PROXY);
        vm.stopBroadcast();
        emit log_named_uint("gas, whole deployment (gasleft delta)", g - gasleft());
        _print(d);

        // a test-size pool: 21 USDG seed so the measured principal clears the 20 USDG starting minimum
        vm.startPrank(creator);
        IERC20(USDG).approve(address(d.factory), type(uint256).max);
        IERC20(NVDA).approve(address(d.factory), type(uint256).max);
        CreateRequestV7 memory r = _request(d.factory, creator, 223320, 21e6, 1e18);
        g = gasleft();
        CreateResultV7 memory res = d.factory.createAndSeed(r);
        emit log_named_uint("gas, createAndSeed NVDA/USDG", g - gasleft());
        vm.stopPrank();

        d.lens.register(res.poolId);
        vm.warp(block.timestamp + 400);
        d.hook.refreshState(res.poolId);

        vm.startPrank(creator);
        IERC20(USDG).approve(address(d.router), type(uint256).max);
        PolicyView memory p = d.hook.getPolicy(res.poolId);
        SwapRequestV7 memory s = SwapRequestV7({
            hook: address(d.hook), poolId: res.poolId, zeroForOne: true, exactInput: true, amountSpecified: 0.2e6, limitAmount: 1,
            sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1, recipient: creator, nonce: d.router.nonces(creator),
            deadline: uint64(block.timestamp + 90), expectedConfigHash: p.configHash, wrapInput: false, unwrapOutput: false, unwrapRefund: false
        });
        g = gasleft();
        (uint128 amountIn, uint128 amountOut) = d.router.swap(s);
        emit log_named_uint("gas, swap through BellSharedRouter", g - gasleft());
        vm.stopPrank();
        emit log_named_uint("swap in (USDG raw)", amountIn);
        emit log_named_uint("swap out (NVDA raw)", amountOut);

        (bool ok, bytes4 reason, uint256 quoted, uint24 fee, uint256 maxIn) = d.lens.quoteExactIn(res.poolId, true, 0.2e6);
        require(ok && reason == bytes4(0), "lens says the swap is not allowed");
        emit log_named_uint("lens quote out", quoted);
        emit log_named_uint("lens fee (pips)", fee);
        emit log_named_uint("lens max in (USDG raw)", maxIn);
        emit log_named_uint("pools listed in the lens", d.lens.listPools().length);
        vm.writeFile("../deployments/v7/rehearsal-fork.json", _manifest(d, block.chainid));
    }

    // ------------------------------------------------------------------ the deployment

    /// @dev Order matters: the factory's address is fixed by the deployer's nonce, and the hook (whose address is mined) is
    /// built with it; the registry and module are built with it too. Nonces from n0: oracle, evaluator, validator, registry,
    /// module, hook (the create2 transaction), factory, router, lens.
    function _deployAll(address deployer, address create2Deployer) internal returns (Deployed memory d) {
        d.deployer = deployer;
        uint64 n0 = vm.getNonce(deployer);
        address factoryAddress = vm.computeCreateAddress(deployer, n0 + 6);

        d.oracle = new BellPolicyOracleV3(HALT_REGISTRY);
        d.reader = d.oracle.dependencyReader();
        d.evaluator = new BellModeEvaluator();
        d.validator = new BellSharedValidator(ASSET_REGISTRY, SAFETY);
        d.registry = new BellSharedAuctionRegistry(factoryAddress);
        d.module = new BellSharedAuctionModule(
            factoryAddress,
            address(d.registry),
            USDG,
            AUCTION_LEAD,
            SETTLE_TIMEOUT,
            MAX_CYCLES,
            MAX_ORDERS,
            MIN_ORDER_DIVISOR,
            HALT_REGISTRY
        );

        SharedDeps memory deps = SharedDeps({
            poolManager: POOL_MANAGER,
            positionManager: POSITION_MANAGER,
            factory: factoryAddress,
            assetRegistry: ASSET_REGISTRY,
            calendarRegistry: CALENDAR_REGISTRY,
            safetyController: SAFETY,
            sessionRegistry: SESSION_REGISTRY,
            policyOracle: d.oracle,
            modeEvaluator: d.evaluator,
            validator: d.validator,
            auctionRegistry: address(d.registry),
            templateCodeHash: keccak256(type(BellSharedHook).creationCode)
        });
        bytes32 initHash = keccak256(abi.encodePacked(type(BellSharedHook).creationCode, abi.encode(deps)));
        d.salt = _salt(initHash, create2Deployer);
        d.hook = new BellSharedHook{salt: d.salt}(deps);
        require(address(d.hook) == vm.computeCreate2Address(d.salt, initHash, create2Deployer), "hook address is not the predicted CREATE2 address");
        require(uint160(address(d.hook)) & 0x3fff == 0x2cc0, "hook address lacks the 0x2cc0 bits");

        d.factory = new BellSharedFactory(d.hook, POSITION_MANAGER, USDG, SERVICE_RECIPIENT, SAFETY, address(d.module));
        require(address(d.factory) == factoryAddress, "factory address is not the predicted nonce address");
        d.router = new BellSharedRouter(IPoolManager(POOL_MANAGER), WETH);
        d.lens = new BellSharedLens(d.hook);
        _postconditions(d);
    }

    function _postconditions(Deployed memory d) internal view {
        require(d.hook.factory() == address(d.factory) && address(d.factory.hook()) == address(d.hook), "hook and factory disagree");
        require(address(d.hook.poolManager()) == POOL_MANAGER && d.hook.positionManager() == POSITION_MANAGER, "managers");
        require(d.hook.auctionRegistry() == address(d.registry) && d.registry.auctionFactoryModule() == address(d.module), "auction wiring");
        require(d.module.haltRegistry() == HALT_REGISTRY, "halt registry on auction module");
        require(address(d.hook.policyOracle()) == address(d.oracle) && address(d.hook.modeEvaluator()) == address(d.evaluator), "oracle wiring");
        require(d.factory.serviceRecipient() == SERVICE_RECIPIENT && d.factory.serviceToken() == USDG, "fee wiring");
        require(d.factory.serviceFee() == 49e6 && d.factory.minSeedUsdg() == 20e6, "fee and minimum seed constants");
        require(d.factory.minSeedFloor() == 10e6 && d.factory.minSeedCeil() == 1000e6, "minimum seed range");
        require(address(d.factory.safetyController()) == SAFETY, "governance source");
        require(address(d.lens.hook()) == address(d.hook), "lens");
        require(WETH.code.length > 0 && d.router.canonicalWeth() == WETH, "weth wiring");
    }

    function _salt(bytes32 initHash, address create2Deployer) internal view returns (bytes32) {
        string memory given = vm.envOr("V7_HOOK_SALT", "");
        if (bytes(given).length != 0) {
            bytes32 s = bytes32(_parseUint(given));
            address a = vm.computeCreate2Address(s, initHash, create2Deployer);
            require(uint160(a) & 0x3fff == 0x2cc0, "V7_HOOK_SALT does not give a 0x2cc0 address for this build");
            return s;
        }
        for (uint256 i; i < 4_000_000; ++i) {
            address a = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), create2Deployer, bytes32(i), initHash)))));
            if (uint160(a) & 0x3fff == 0x2cc0) return bytes32(i);
        }
        revert("no salt found");
    }

    /// @dev Refuses to deploy anything that was not built with the v7 profile: every artifact must end in the 53-byte
    /// CBOR metadata carrying the ipfs hash (a default-profile build has no metadata and could never be an exact match).
    function _assertV7Build() internal pure {
        _hasMetadata(type(BellSharedHook).creationCode, "BellSharedHook");
        _hasMetadata(type(BellSharedFactory).creationCode, "BellSharedFactory");
        _hasMetadata(type(BellSharedValidator).creationCode, "BellSharedValidator");
        _hasMetadata(type(BellSharedAuctionRegistry).creationCode, "BellSharedAuctionRegistry");
        _hasMetadata(type(BellSharedAuctionModule).creationCode, "BellSharedAuctionModule");
        _hasMetadata(type(BellSharedRouter).creationCode, "BellSharedRouter");
        _hasMetadata(type(BellSharedLens).creationCode, "BellSharedLens");
        _hasMetadata(type(BellPolicyOracleV3).creationCode, "BellPolicyOracleV3");
        _hasMetadata(type(BellModeEvaluator).creationCode, "BellModeEvaluator");
    }

    function _hasMetadata(bytes memory code, string memory name) internal pure {
        uint256 n = code.length;
        require(n > 60 && code[n - 1] == 0x33 && code[n - 2] == 0x00 && code[n - 53] == 0xa2, string.concat(name, ": not built with the v7 profile (no ipfs metadata)"));
    }

    // ------------------------------------------------------------------ output

    function _print(Deployed memory d) internal {
        emit log_named_address("deployer", d.deployer);
        emit log_named_bytes32("hook salt", d.salt);
        emit log_named_address("BellPolicyOracleV3", address(d.oracle));
        emit log_named_address("BellPolicyDependencyReader (made by the oracle)", d.reader);
        emit log_named_address("BellModeEvaluator", address(d.evaluator));
        emit log_named_address("BellSharedValidator", address(d.validator));
        emit log_named_address("BellSharedAuctionRegistry", address(d.registry));
        emit log_named_address("BellSharedAuctionModule", address(d.module));
        emit log_named_address("BellSharedHook", address(d.hook));
        emit log_named_address("BellSharedFactory", address(d.factory));
        emit log_named_address("BellSharedRouter", address(d.router));
        emit log_named_address("BellSharedLens", address(d.lens));
    }

    function _entry(string memory name, address a, string memory kind, bool last) internal view returns (string memory) {
        return string.concat('    { "name": "', name, '", "artifact": "', name, '", "address": "', vm.toString(a), '", "kind": "', kind, '" }', last ? "\n" : ",\n");
    }

    /// @dev The manifest the verify script reads. Per-pool auctions are added from the registry at verify time.
    function _manifest(Deployed memory d, uint256 chainId) internal view returns (string memory) {
        return string.concat(
            '{\n  "chainId": ', vm.toString(chainId), ',\n  "deployer": "', vm.toString(d.deployer), '",\n  "hookSalt": "', vm.toString(d.salt),
            '",\n  "create2Deployer": "', vm.toString(CREATE2_PROXY), '",\n  "entries": [\n',
            _entry("BellPolicyOracleV3", address(d.oracle), "create", false),
            _entry("BellPolicyDependencyReader", d.reader, "created-by-contract", false),
            _entry("BellModeEvaluator", address(d.evaluator), "create", false),
            _entry("BellSharedValidator", address(d.validator), "create", false),
            _entry("BellSharedAuctionRegistry", address(d.registry), "create", false),
            _entry("BellSharedAuctionModule", address(d.module), "create", false),
            _entry("BellSharedHook", address(d.hook), "create2", false),
            _entry("BellSharedFactory", address(d.factory), "create", false),
            _entry("BellSharedRouter", address(d.router), "create", false),
            _entry("BellSharedLens", address(d.lens), "create", true),
            "  ]\n}\n"
        );
    }

    // ------------------------------------------------------------------ rehearsal helpers

    function _request(BellSharedFactory factory, address creator, int24 tick, uint128 usdgAmount, uint128 stockAmount)
        internal
        view
        returns (CreateRequestV7 memory r)
    {
        uint160 sqrtP = TickMath.getSqrtPriceAtTick(tick);
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtP, TickMath.getSqrtPriceAtTick(tick - 3000), TickMath.getSqrtPriceAtTick(tick + 3000), usdgAmount, stockAmount
        );
        r = CreateRequestV7({
            token0: USDG, token1: NVDA, asset0: USDG_ID, asset1: NVDA_ID, nonce: factory.nonces(creator),
            deadline: uint64(block.timestamp + 3600), recipient: creator, sqrtPriceX96: sqrtP, tickLower: tick - 3000, tickUpper: tick + 3000,
            liquidity: liquidity, amountMax: [usdgAmount * 11 / 10, stockAmount * 11 / 10], maxServiceFee: 49e6
        });
    }

    function _deal(address token, address who, uint256 amount) internal {
        for (uint256 i; i < 14; ++i) {
            if (_try(token, who, keccak256(abi.encode(who, i)), amount)) return;
        }
        bytes32 base = 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00;
        if (_try(token, who, keccak256(abi.encode(who, base)), amount)) return;
        revert("balance slot not found");
    }

    function _try(address token, address who, bytes32 slot, uint256 amount) private returns (bool) {
        bytes32 old = vm.load(token, slot);
        vm.store(token, slot, bytes32(amount));
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        if (ok && ret.length == 32 && abi.decode(ret, (uint256)) == amount) return true;
        vm.store(token, slot, old);
        return false;
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function _parseUint(string memory s) internal pure returns (uint256 v) {
        bytes memory b = bytes(s);
        for (uint256 i; i < b.length; ++i) {
            require(b[i] >= 0x30 && b[i] <= 0x39, "V7_HOOK_SALT must be a decimal number");
            v = v * 10 + (uint8(b[i]) - 48);
        }
    }
}
