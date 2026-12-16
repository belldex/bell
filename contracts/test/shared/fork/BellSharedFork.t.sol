// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BellSharedHook, PoolInit, SharedDeps, PoolCfg} from "../../../src/v7/BellSharedHook.sol";
import {BellSharedFactory, CreateRequestV7, CreateResultV7} from "../../../src/v7/BellSharedFactory.sol";
import {BellSharedValidator} from "../../../src/v7/BellSharedValidator.sol";
import {BellSharedAuctionRegistry} from "../../../src/v7/BellSharedAuctionRegistry.sol";
import {BellSharedAuctionModule} from "../../../src/v7/BellSharedAuctionModule.sol";
import {BellSharedRouter, SwapRequestV7} from "../../../src/v7/BellSharedRouter.sol";
import {BellPolicyOracleV3} from "../../../src/BellPolicyOracleV3.sol";
import {BellModeEvaluator} from "../../../src/BellModeEvaluator.sol";
import {CalendarLeaf, PolicyView, PoolState, Lifecycle, Mode} from "../../../src/types/ProtocolTypes.sol";
import {PolicyConstants} from "../../../src/libraries/PolicyConstants.sol";
import {SHalt, SPlainRouter} from "../SharedFixture.sol";
import {BellPoolFactoryV3} from "../../../src/BellPoolFactoryV3.sol";
import {BellHookV3} from "../../../src/BellHookV3.sol";
import {BellHook} from "../../../src/BellHook.sol";
import {BellHookDeployerV3} from "../../../src/BellHookDeployerV3.sol";
import {BellPolicyOracleV2} from "../../../src/BellPolicyOracleV2.sol";
import {BellAuctionRegistry} from "../../../src/auction/BellAuctionRegistry.sol";
import {BellAuctionFactoryModule} from "../../../src/auction/BellAuctionFactoryModule.sol";
import {IBellHookDeployer} from "../../../src/interfaces/IBellHookDeployer.sol";
import {CreateRequest, CreateResult, PoolConfig} from "../../../src/types/ProtocolTypes.sol";
import {BellSharedOpeningAuction} from "../../../src/v7/BellSharedOpeningAuction.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Actions} from "../../../lib/v4-periphery/src/libraries/Actions.sol";
import {LiquidityAmounts} from "../../../lib/v4-periphery/src/libraries/LiquidityAmounts.sol";

interface VmFork {
    function createSelectFork(string calldata) external returns (uint256);
    function envOr(string calldata, string calldata) external view returns (string memory);
    function startPrank(address) external;
    function stopPrank() external;
    function prank(address) external;
    function store(address, bytes32, bytes32) external;
    function load(address, bytes32) external view returns (bytes32);
    function warp(uint256) external;
    function getNonce(address) external view returns (uint64);
    function setNonce(address, uint64) external;
    function setNonceUnsafe(address, uint64) external;
    function computeCreateAddress(address, uint256) external pure returns (address);
    function expectRevert() external;
    function expectRevert(bytes4) external;
    function mockCall(address, bytes calldata, bytes calldata) external;
    function clearMockedCalls() external;
    function pauseGasMetering() external;
    function resumeGasMetering() external;
    function getDeployedCode(string calldata artifactPath) external view returns (bytes memory);
    function readFile(string calldata path) external view returns (string memory);
    function parseJsonKeys(string calldata json, string calldata key) external pure returns (string[] memory);
    function parseJson(string calldata json, string calldata key) external pure returns (bytes memory);
    function parseJsonString(string calldata json, string calldata key) external pure returns (string memory);
    function parseJsonUint(string calldata json, string calldata key) external pure returns (uint256);
    function parseJsonBool(string calldata json, string calldata key) external pure returns (bool);
}

interface IPositionManagerCanonical {
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;
    function poolManager() external view returns (address);
    function nextTokenId() external view returns (uint256);
}

/// @notice Rehearsal of the v7 stack on a fork of Robinhood Chain mainnet, on Uniswap's own PoolManager and
/// PositionManager. Nothing is broadcast. It reads the live asset, calendar, session and safety registries and writes
/// to none of them. Run: forge test --profile v7 --match-path "test/shared/fork/*"  (needs RH_MAINNET_RPC_SECONDARY)
contract BellSharedForkTest {
    using StateLibrary for IPoolManager;

    VmFork internal constant vm = VmFork(address(uint160(uint256(keccak256("hevm cheat code")))));

    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant POSITION_MANAGER = 0x58daec3116aae6D93017bAAea7749052E8a04fA7;
    address constant ASSET_REGISTRY = 0xb02cD68bCB8D3C624b7E3AfD3a9F48a4C64D9b18;
    address constant CALENDAR_REGISTRY = 0x77813F7A761bfa5722DC5ee1a6E5b4B849D49003;
    address constant SESSION_REGISTRY = 0xC8E425140e0967AA07333946444C8A0611058Ae8;
    address constant SAFETY = 0x5518541aA2D4b45531d7a2506FA81FFdFb4d505d;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address constant ANT = 0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373;
    address constant SERVICE_RECIPIENT = 0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC;
    bytes32 constant USDG_ID = 0xa10e095b46e9d8b30cd832fb710af91b7a265dcdf04d4e719938d33122c7b9f7;
    bytes32 constant NVDA_ID = 0x9d718288c84e1620400de986e2d65853512a357734ffcfb2565e15de427f8fe7;
    bytes32 constant ANT_ID = 0x20c51040b2883238f3a070778b4fafe3f42bf072e07d762511ffe4380643ecea;

    event log_named_uint(string key, uint256 val);

    bool internal on;
    BellSharedHook internal hook;
    BellSharedFactory internal factory;
    BellSharedAuctionRegistry internal auctionRegistry;
    BellSharedRouter internal router;
    SPlainRouter internal plain;
    SHalt internal halt;
    address internal creatorA = address(uint160(uint256(keccak256("creator-a"))));
    address internal creatorB = address(uint160(uint256(keccak256("creator-b"))));
    address internal outsider = address(uint160(uint256(keccak256("outsider"))));

    function setUp() external {
        string memory rpc = vm.envOr("RH_MAINNET_RPC_SECONDARY", "");
        if (bytes(rpc).length == 0) return;
        on = true;
        vm.createSelectFork(rpc);
        BellPolicyOracleV3 oracle = new BellPolicyOracleV3(_haltAddress());
        BellModeEvaluator evaluator = new BellModeEvaluator();
        BellSharedValidator validator = new BellSharedValidator(ASSET_REGISTRY, SAFETY);

        uint64 n0 = vm.getNonce(address(this));
        uint64 n = n0 + 2; // registry at n0, module at n0 + 1, hook at a mined nonce, factory right after it
        while (uint160(vm.computeCreateAddress(address(this), n)) & 0x3fff != 0x2cc0) ++n;
        address factoryAddress = vm.computeCreateAddress(address(this), n + 1);
        auctionRegistry = new BellSharedAuctionRegistry(factoryAddress);
        BellSharedAuctionModule module = new BellSharedAuctionModule(
            factoryAddress, address(auctionRegistry), USDG, 600, 900, 512, 25, 100, 0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B
        );
        vm.setNonce(address(this), n);
        hook = new BellSharedHook(
            SharedDeps({
                poolManager: POOL_MANAGER,
                positionManager: POSITION_MANAGER,
                factory: factoryAddress,
                assetRegistry: ASSET_REGISTRY,
                calendarRegistry: CALENDAR_REGISTRY,
                safetyController: SAFETY,
                sessionRegistry: SESSION_REGISTRY,
                policyOracle: oracle,
                modeEvaluator: evaluator,
                validator: validator,
                auctionRegistry: address(auctionRegistry),
                templateCodeHash: keccak256("bell-shared-v7-fork")
            })
        );
        vm.setNonceUnsafe(address(this), n + 1); // the factory address was predicted at n + 1; do not depend on forge's nonce accounting
        factory = new BellSharedFactory(hook, POSITION_MANAGER, USDG, SERVICE_RECIPIENT, SAFETY, address(module));
        require(address(factory) == factoryAddress, "factory prediction");
        router = new BellSharedRouter(IPoolManager(POOL_MANAGER), 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73);
        plain = new SPlainRouter(IPoolManager(POOL_MANAGER));
        _deal(USDG, creatorA, 2000e6);
        _deal(NVDA, creatorA, 10e18);
        _deal(USDG, creatorB, 2000e6);
        _deal(ANT, creatorB, 10e18);
        _deal(USDG, outsider, 100e6);
        // the creators approve the factory; the plain router payer approvals are set per test
        vm.startPrank(creatorA);
        IERC20(USDG).approve(address(factory), type(uint256).max);
        IERC20(NVDA).approve(address(factory), type(uint256).max);
        vm.stopPrank();
        vm.startPrank(creatorB);
        IERC20(USDG).approve(address(factory), type(uint256).max);
        IERC20(ANT).approve(address(factory), type(uint256).max);
        vm.stopPrank();
    }

    /// @dev The registry the oracle reads for halts. The base test uses a mock so halts can be recorded without a hybrid signature.
    function _haltAddress() internal virtual returns (address) {
        halt = new SHalt();
        return address(halt);
    }

    // ------------------------------------------------------------ requests

    function _request(address creator, address stock, bytes32 stockId, int24 tick, uint128 usdgAmount, uint128 stockAmount)
        internal
        view
        returns (CreateRequestV7 memory r)
    {
        uint160 sqrtP = TickMath.getSqrtPriceAtTick(tick);
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtP, TickMath.getSqrtPriceAtTick(tick - 3000), TickMath.getSqrtPriceAtTick(tick + 3000), usdgAmount, stockAmount
        );
        r = CreateRequestV7({
            token0: USDG,
            token1: stock,
            asset0: USDG_ID,
            asset1: stockId,
            nonce: factory.nonces(creator),
            deadline: uint64(block.timestamp + 3600),
            recipient: creator,
            sqrtPriceX96: sqrtP,
            tickLower: tick - 3000,
            tickUpper: tick + 3000,
            liquidity: liquidity,
            amountMax: [usdgAmount * 11 / 10, stockAmount * 11 / 10],
            maxServiceFee: 49e6
        });
    }

    function _createNvda() internal returns (CreateResultV7 memory res, PoolKey memory key) {
        // 21 USDG so the measured principal clears the 20 USDG minimum; NVDA side generous so USDG is the limiting side
        CreateRequestV7 memory r = _request(creatorA, NVDA, NVDA_ID, 223320, 21e6, 1e18);
        vm.prank(creatorA);
        res = factory.createAndSeed(r);
        key = PoolKey(Currency.wrap(USDG), Currency.wrap(NVDA), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
    }

    function _createAnt() internal returns (CreateResultV7 memory res, PoolKey memory key) {
        CreateRequestV7 memory r = _request(creatorB, ANT, ANT_ID, 231780, 21e6, 2e18);
        vm.prank(creatorB);
        res = factory.createAndSeed(r);
        key = PoolKey(Currency.wrap(USDG), Currency.wrap(ANT), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
    }

    // ------------------------------------------------------------ C1 to C5 on the shared stack

    function test_F1_factoryAcceptsTheCanonicalManagers() external view {
        if (!on) return;
        require(IPositionManagerCanonical(POSITION_MANAGER).poolManager() == POOL_MANAGER, "pm");
        require(address(factory.positionManager()) == POSITION_MANAGER, "factory pm");
        require(address(hook.poolManager()) == POOL_MANAGER, "hook pm");
        require(uint160(address(hook)) & 0x3fff == 0x2cc0, "mask");
        require(factory.serviceFee() == 49e6 && factory.minSeedUsdg() == 20e6, "constants");
    }

    function test_F2_poolIsCreatedOnTheCanonicalPoolManager() external {
        if (!on) return;
        uint256 feeBefore = IERC20(USDG).balanceOf(SERVICE_RECIPIENT);
        (CreateResultV7 memory res, PoolKey memory key) = _createNvda();
        require(hook.isRegistered(res.poolId), "registered");
        (uint160 sqrtP,,,) = IPoolManager(POOL_MANAGER).getSlot0(_id(key));
        require(sqrtP != 0, "initialised on the canonical manager");
        require(res.seedPrincipal[0] >= 20e6, "principal clears the minimum");
        require(IERC20(USDG).balanceOf(SERVICE_RECIPIENT) - feeBefore == 49e6, "49 USDG fee");
        require(IERC20(USDG).balanceOf(address(factory)) == 0 && IERC20(NVDA).balanceOf(address(factory)) == 0, "factory holds nothing");
        require(IERC20(USDG).balanceOf(address(hook)) == 0, "hook holds nothing");
        uint8 lifecycle = hook.state(res.poolId).lifecycle;
        require(lifecycle == uint8(Lifecycle.LIVE) || lifecycle == uint8(Lifecycle.STAGED), "activated or staged");
        (uint128[2] memory t, uint128[2] memory w, uint128[2] memory c) = hook.derivedCaps(res.poolId);
        require(t[0] == res.seedPrincipal[0] / 10 && w[0] == res.seedPrincipal[0] * 40 / 100 && c[0] == res.seedPrincipal[0] * 5 / 100, "caps");
    }

    function test_F3_bellSharedRouterSwapsAndPlainRouterWithEmptyHookDataToo() external {
        if (!on) return;
        (CreateResultV7 memory res, PoolKey memory key) = _createNvda();
        _openForSwaps(res.poolId);
        // the shared router
        vm.startPrank(creatorA);
        IERC20(USDG).approve(address(router), type(uint256).max);
        PolicyView memory p = hook.getPolicy(res.poolId);
        SwapRequestV7 memory s = SwapRequestV7({
            hook: address(hook), poolId: res.poolId, zeroForOne: true, exactInput: true, amountSpecified: 0.5e6, limitAmount: 1,
            sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1, recipient: creatorA, nonce: router.nonces(creatorA),
            deadline: uint64(block.timestamp + 90), expectedConfigHash: p.configHash, wrapInput: false, unwrapOutput: false, unwrapRefund: false
        });
        // Dust griefing regression: 1 wei of USDG sitting on the router must never brick swaps.
        IERC20(USDG).transfer(address(router), 1);
        (uint128 amountIn, uint128 amountOut) = router.swap(s);
        require(amountIn > 0 && amountOut > 0, "router moved nothing");
        require(IERC20(USDG).balanceOf(address(router)) == 1, "router dust balance preserved");
        // a generic router with empty hookData: the property Uniswap's allowlisting asks for
        IERC20(USDG).approve(address(plain), type(uint256).max);
        BalanceDelta d = plain.swap(key, true, -int256(uint256(0.5e6)), "");
        vm.stopPrank();
        require(d.amount0() < 0 && d.amount1() > 0, "plain swap did not fill");
    }

    function test_F4_exitThroughTheCanonicalPositionManagerNeverCallsTheHook() external {
        if (!on) return;
        (CreateResultV7 memory res,) = _createNvda();
        vm.startPrank(creatorA);
        bytes memory actions = abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(res.tokenId, uint256(res.liquidity), uint128(0), uint128(0), bytes(""));
        params[1] = abi.encode(Currency.wrap(USDG), Currency.wrap(NVDA), creatorA);
        uint256 before0 = IERC20(USDG).balanceOf(creatorA);
        // even a hook-level pause (mocked) cannot stop the exit
        vm.mockCall(SAFETY, abi.encodeWithSignature("pauseState(bytes32)", keccak256(abi.encode(uint8(1), address(hook)))), abi.encode(true, uint64(1)));
        IPositionManagerCanonical(POSITION_MANAGER).modifyLiquidities(abi.encode(actions, params), block.timestamp + 600);
        vm.stopPrank();
        vm.clearMockedCalls();
        require(IERC20(USDG).balanceOf(creatorA) > before0, "no USDG came back");
    }

    // ------------------------------------------------------------ creation rules

    function test_F5_minimumSeedAndOnePoolPerPairAndNoDirectInitialize() external {
        if (!on) return;
        // below the minimum: 19 USDG, rejected for that reason and no other
        _expectSeedBelowMinimum(19e6, 20e6);
        // a good pool, then the same pair again
        (, PoolKey memory key) = _createNvda();
        CreateRequestV7 memory again = _request(creatorA, NVDA, NVDA_ID, 223320, 21e6, 1e18);
        vm.prank(creatorA);
        vm.expectRevert();
        factory.createAndSeed(again);
        // an outsider cannot initialise a pool of the hook directly
        PoolKey memory other = PoolKey(Currency.wrap(USDG), Currency.wrap(ANT), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
        vm.prank(outsider);
        vm.expectRevert();
        IPoolManager(POOL_MANAGER).initialize(other, TickMath.getSqrtPriceAtTick(231780));
        key;
    }

    function _expectSeedBelowMinimum(uint128 usdgAmount, uint128 minimum) internal {
        CreateRequestV7 memory low = _request(creatorA, NVDA, NVDA_ID, 223320, usdgAmount, 1e18);
        vm.prank(creatorA);
        try factory.createAndSeed(low) {
            revert("a seed below the minimum was accepted");
        } catch (bytes memory err) {
            require(err.length == 68, "unexpected revert shape");
            bytes4 selector;
            uint256 principal;
            uint256 required;
            assembly ("memory-safe") {
                selector := mload(add(err, 32))
                principal := mload(add(err, 36))
                required := mload(add(err, 68))
            }
            require(selector == BellSharedFactory.SeedBelowMinimum.selector, "rejected for another reason");
            require(principal < minimum && required == minimum, "measured principal and minimum in the error");
        }
    }

    function test_F9_governanceRaisesTheMinimumAndOnlyLaterPoolsFeelIt() external {
        if (!on || address(halt) == address(0)) return; // skipped in the real-halt subclass (same stack, run once)
        // governance of the live SafetyController is the controller itself; on the fork we call as it
        vm.prank(SAFETY);
        factory.queueMinSeed(100e6);
        vm.expectRevert(BellSharedFactory.MinSeedNotReady.selector);
        factory.applyMinSeed();
        _expectSeedBelowMinimum(19e6, 20e6); // still the old minimum during the delay
        vm.warp(block.timestamp + 2 days);
        _mockInterval(NVDA_ID, 2); // two days later the real interval has ended
        factory.applyMinSeed();
        require(factory.minSeedUsdg() == 100e6, "raised to 100");
        _expectSeedBelowMinimum(21e6, 100e6); // the launch-size seed no longer creates a pool
        CreateRequestV7 memory ok = _request(creatorA, NVDA, NVDA_ID, 223320, 101e6, 1e18);
        vm.prank(creatorA);
        CreateResultV7 memory res = factory.createAndSeed(ok);
        require(res.seedPrincipal[0] >= 100e6, "a pool at the new minimum is created");
        vm.clearMockedCalls();
    }

    // ------------------------------------------------------------ two pools: isolation on the canonical PoolManager

    function test_F6_pausingOnePoolLeavesTheOtherSwapping() external {
        if (!on) return;
        (CreateResultV7 memory a, PoolKey memory keyA) = _createNvda();
        (CreateResultV7 memory b, PoolKey memory keyB) = _createAnt();
        _openForSwaps(a.poolId);
        _openForSwaps(b.poolId);
        vm.prank(creatorA);
        IERC20(USDG).approve(address(plain), type(uint256).max);
        vm.prank(creatorB);
        IERC20(USDG).approve(address(plain), type(uint256).max);
        vm.mockCall(SAFETY, abi.encodeWithSignature("pauseState(bytes32)", keccak256(abi.encode(uint8(1), hook.pauseTarget(a.poolId)))), abi.encode(true, uint64(1)));
        require(!hook.getPolicy(a.poolId).canSwap, "A paused");
        require(hook.getPolicy(b.poolId).canSwap, "B open");
        vm.prank(creatorA);
        vm.expectRevert();
        plain.swap(keyA, true, -int256(uint256(0.5e6)), "");
        vm.prank(creatorB);
        BalanceDelta d = plain.swap(keyB, true, -int256(uint256(0.5e6)), "");
        require(d.amount0() < 0 && d.amount1() > 0, "B filled");
        vm.clearMockedCalls();
    }

    // ------------------------------------------------------------ ANT cycle without any oracle report

    function test_F7_antFullCycleWithEmptyHookDataAndNoReport() external {
        if (!on || address(halt) == address(0)) return;
        (CreateResultV7 memory res, PoolKey memory key) = _createAnt();
        vm.prank(creatorB);
        IERC20(USDG).approve(address(plain), type(uint256).max);
        // the ANT calendar is read from the live registry; mock only the interval answer so time can move freely
        _mockInterval(ANT_ID, 2);
        vm.warp(block.timestamp + 400);
        hook.refreshState(res.poolId);
        require(hook.state(res.poolId).mode == uint8(Mode.ACTIVE), "active, no report");
        vm.prank(creatorB);
        plain.swap(key, true, -int256(uint256(0.5e6)), "");

        // weekend / holiday closure: planned CLOSED, SESSION_ONLY needs no anchor
        _mockInterval(ANT_ID, 5);
        hook.refreshState(res.poolId);
        require(hook.state(res.poolId).mode == uint8(Mode.CLOSED), "closed without an anchor");
        vm.prank(creatorB);
        plain.swap(key, true, -int256(uint256(0.3e6)), "");

        // reopening: the checkpoint walks closed -> recovering -> candidate -> active, 61 s apart, with no report
        _mockInterval(ANT_ID, 2);
        require(_recoverToActive(res.poolId, ANT_ID) <= 4, "reopen took too many checkpoints");
        require(hook.state(res.poolId).mode == uint8(Mode.ACTIVE), _dbg("reopened without a report", res.poolId));

        // a recorded halt (mock registry in this stack) priced as CLOSED, then recovery after 60 s
        halt.setHalt(ANT_ID, uint64(block.timestamp + 300));
        hook.refreshState(res.poolId);
        require(hook.state(res.poolId).mode == uint8(Mode.CLOSED), "halt priced as closed");
        vm.warp(block.timestamp + 301);
        _mockInterval(ANT_ID, 2);
        require(_recoverToActive(res.poolId, ANT_ID) <= 4, "halt recovery took too many checkpoints");
        require(hook.state(res.poolId).mode == uint8(Mode.ACTIVE), _dbg("recovered after the halt", res.poolId));
        vm.prank(creatorB);
        plain.swap(key, true, -int256(uint256(0.2e6)), "");
        vm.clearMockedCalls();
    }

    // ------------------------------------------------------------ opening auction wiring

    function test_F8_openingAuctionIsBoundAndHoldsSwapsButNotExit() external {
        if (!on) return;
        (CreateResultV7 memory res, PoolKey memory key) = _createNvda();
        address auction = auctionRegistry.auctionFor(res.poolId);
        require(auction != address(0), "auction bound");
        require(!auctionRegistry.blocksSwaps(res.poolId), "idle auction does not hold");
        _openForSwaps(res.poolId);
        vm.prank(creatorA);
        IERC20(USDG).approve(address(plain), type(uint256).max);
        // while the batch is open the pool holds swaps and liquidity adds
        vm.mockCall(auction, abi.encodeWithSignature("blocksSwaps()"), abi.encode(true));
        require(auctionRegistry.blocksSwaps(res.poolId), "held");
        vm.prank(creatorA);
        vm.expectRevert();
        plain.swap(key, true, -int256(uint256(0.5e6)), "");
        vm.mockCall(auction, abi.encodeWithSignature("blocksSwaps()"), abi.encode(false)); // the hold ends; the mocked session stays
        vm.prank(creatorA);
        plain.swap(key, true, -int256(uint256(0.5e6)), "");
        vm.clearMockedCalls();
    }

    // ------------------------------------------------------------ E: the deployed bytecode is the v7 build

    /// @dev Rebuilds each contract's runtime from the v7 artifact (out-v7, ipfs metadata) and compares it with what the
    /// deploy produced, byte for byte outside the immutable slots. This is what Sourcify's exact match checks too.
    function test_E1_deployedBytecodeEqualsTheV7Build() external {
        if (!on) return;
        (CreateResultV7 memory res,) = _createNvda();
        address auction = auctionRegistry.auctionFor(res.poolId);
        _sameAsBuild(address(hook), "BellSharedHook");
        _sameAsBuild(address(factory), "BellSharedFactory");
        _sameAsBuild(address(hook.validator()), "BellSharedValidator");
        _sameAsBuild(address(router), "BellSharedRouter");
        _sameAsBuild(address(auctionRegistry), "BellSharedAuctionRegistry");
        _sameAsBuild(address(factory.auctionModule()), "BellSharedAuctionModule");
        _sameAsBuild(address(hook.policyOracle()), "BellPolicyOracleV3");
        _sameAsBuild(address(hook.modeEvaluator()), "BellModeEvaluator");
        _sameAsBuild(BellPolicyOracleV3(address(hook.policyOracle())).dependencyReader(), "BellPolicyDependencyReader");
        _sameAsBuild(auction, "BellSharedOpeningAuction"); // created by the module with `new`, one per pool
    }

    /// @dev Every v7 artifact was compiled with the v7 profile: ipfs metadata, cbor, optimizer runs 1, via-IR, cancun,
    /// solc 0.8.26, and no library to link.
    function test_E2_metadataSettingsAreTheV7Profile() external view {
        if (!on) return;
        string[10] memory names = [
            "BellSharedHook", "BellSharedFactory", "BellSharedValidator", "BellSharedRouter", "BellSharedAuctionRegistry",
            "BellSharedAuctionModule", "BellSharedOpeningAuction", "BellPolicyOracleV3", "BellPolicyDependencyReader", "BellModeEvaluator"
        ];
        for (uint256 i; i < names.length; ++i) {
            string memory raw = vm.parseJsonString(vm.readFile(_artifactPath(names[i])), ".rawMetadata");
            require(vm.parseJsonKeys(raw, ".settings.libraries").length == 0, "a library needs linking");
            require(vm.parseJsonUint(raw, ".settings.optimizer.runs") == 1, "optimizer runs");
            require(vm.parseJsonBool(raw, ".settings.viaIR"), "via IR");
            require(_eq(vm.parseJsonString(raw, ".settings.evmVersion"), "cancun"), "evm version");
            require(_eq(vm.parseJsonString(raw, ".settings.metadata.bytecodeHash"), "ipfs"), "bytecode hash");
            require(_startsWith(vm.parseJsonString(raw, ".compiler.version"), "0.8.26"), "solc version");
        }
    }

    struct Ref {
        uint256 length; // Foundry returns object fields in alphabetical order
        uint256 start;
    }

    function _artifactPath(string memory name) internal pure returns (string memory) {
        return string.concat("out-v7/", name, ".sol/", name, ".json");
    }

    function immutableKeys(string calldata artifact) external pure returns (string[] memory) {
        return vm.parseJsonKeys(artifact, ".deployedBytecode.immutableReferences");
    }

    function _sameAsBuild(address deployed, string memory name) internal view {
        string memory artifact = vm.readFile(_artifactPath(name));
        bytes memory built = vm.getDeployedCode(string.concat(name, ".sol:", name));
        bytes memory live = deployed.code;
        require(built.length == live.length && built.length > 53, string.concat(name, ": length differs"));
        bool[] memory masked = new bool[](built.length);
        string[] memory keys;
        // a contract without immutables has an empty reference object, which parseJsonKeys refuses
        try this.immutableKeys(artifact) returns (string[] memory found) {
            keys = found;
        } catch {}
        for (uint256 k; k < keys.length; ++k) {
            Ref[] memory refs = abi.decode(
                vm.parseJson(artifact, string.concat(".deployedBytecode.immutableReferences[\"", keys[k], "\"]")), (Ref[])
            );
            for (uint256 r; r < refs.length; ++r) {
                for (uint256 b; b < refs[r].length; ++b) masked[refs[r].start + b] = true;
            }
        }
        for (uint256 i; i < built.length; ++i) {
            if (!masked[i] && built[i] != live[i]) revert(string.concat(name, ": runtime differs from the v7 build"));
        }
        // the last 53 bytes are the CBOR metadata with the ipfs hash of the source set
        require(live[live.length - 1] == 0x33 && live[live.length - 2] == 0x00, string.concat(name, ": no metadata tail"));
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function _startsWith(string memory s, string memory prefix) internal pure returns (bool) {
        bytes memory a = bytes(s);
        bytes memory p = bytes(prefix);
        if (a.length < p.length) return false;
        for (uint256 i; i < p.length; ++i) if (a[i] != p[i]) return false;
        return true;
    }

    // ------------------------------------------------------------ D: differential against the existing stack, on the fork

    address constant LIVE_MODE_EVALUATOR = 0x9DBF787172DFBC4eAa4593768ddFD32F84C45882; // the evaluator of the live halt stack

    function _oldProfile(address factoryAddress) internal pure returns (PoolConfig memory) {
        return PoolConfig({
            token0: address(0), token1: address(0), asset0: bytes32(0), asset1: bytes32(0), poolManager: POOL_MANAGER,
            positionManager: POSITION_MANAGER, factory: factoryAddress, assetRegistry: ASSET_REGISTRY, calendarRegistry: CALENDAR_REGISTRY,
            safetyController: SAFETY, treasuryAdapter: address(0), poolClass: 1, liquidityMode: 0, referenceMode: 0, tickSpacing: 60,
            tradeCap: [uint128(10), uint128(10)], windowCap: [uint128(100), uint128(100)], closureCap: [uint128(1), uint128(1)],
            policyId: keccak256(bytes("bell-mainnet-v1")), referenceAdapter0: address(0), referenceAdapter1: address(0)
        });
    }

    /// @dev The existing per-pool stack (BellPoolFactoryV3 + BellHookDeployerV3 + BellHookV3 + auction registry and module)
    /// on the same canonical PoolManager, built the way CanonicalPoolManagerRehearsal does it. The evaluator is the live one:
    /// BellHookDeployerV3 pins the code hash of the default-profile build, which the v7 profile's metadata changes.
    function _deployOldStack() internal returns (BellPoolFactoryV3 oldFactory, BellHookDeployerV3 oldDeployer) {
        require(LIVE_MODE_EVALUATOR.codehash == 0x743105f46008f9ab255cba5b578b94473e16849d0a113c623b0eeb4e1c793b69, "live evaluator hash");
        BellPolicyOracleV2 oldOracle = BellPolicyOracleV2(address(hook.policyOracle())); // same V3 oracle code: the new stack's instance
        uint64 startNonce = vm.getNonce(address(this));
        address futureFactory = vm.computeCreateAddress(address(this), uint256(startNonce) + 3);
        BellAuctionRegistry oldRegistry = new BellAuctionRegistry(futureFactory);
        BellAuctionFactoryModule oldModule = new BellAuctionFactoryModule(futureFactory, address(oldRegistry), USDG, 600, 900, 512, 25, 100);
        oldDeployer = new BellHookDeployerV3(
            futureFactory, SESSION_REGISTRY, keccak256(type(BellHookV3).creationCode), oldOracle, BellModeEvaluator(LIVE_MODE_EVALUATOR),
            address(oldRegistry), address(oldModule)
        );
        vm.setNonceUnsafe(address(this), startNonce + 3); // registry, module, deployer took three; pin the factory's nonce
        oldFactory = new BellPoolFactoryV3(_oldProfile(futureFactory), IBellHookDeployer(address(oldDeployer)), USDG, SERVICE_RECIPIENT);
        require(address(oldFactory) == futureFactory, "old factory prediction");
    }

    function _mineOld(BellHookDeployerV3 oldDeployer, BellPoolFactoryV3 oldFactory, CreateRequest memory r, address creator) internal returns (bytes32) {
        vm.pauseGasMetering();
        PoolKey memory k = PoolKey(Currency.wrap(r.config.token0), Currency.wrap(r.config.token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(0)));
        bytes32 initHash = oldDeployer.initCodeHash(r.config, k);
        bytes memory ns = abi.encode(block.chainid, address(oldFactory), creator, r.nonce, bytes32(0));
        bytes memory cp = abi.encodePacked(bytes1(0xff), address(oldDeployer), bytes32(0), initHash);
        for (uint256 i; i < 400000; ++i) {
            bytes32 digest;
            assembly ("memory-safe") {
                mstore(add(ns, 160), i)
                let sl := keccak256(add(ns, 32), 160)
                mstore(add(cp, 53), sl)
                digest := keccak256(add(cp, 32), 85)
            }
            if (uint160(uint256(digest)) & 0x3fff == 0x2cc0) {
                vm.resumeGasMetering();
                return bytes32(i);
            }
        }
        revert("no salt");
    }

    /// @dev The same NVDA/USDG seed on both stacks (the old pool takes the caps the shared hook derived), then the same swaps
    /// in whatever session the real calendar is in right now. Nothing is mocked except the one pause read in the last step.
    function test_D1_sameSwapsSameFeesSameBudgetsAsTheExistingStackOnTheFork() external {
        if (!on || address(halt) == address(0)) return; // skipped in the real-halt subclass (same stack, run once)
        (CreateResultV7 memory nw, PoolKey memory nwKey) = _createNvda();
        (uint128[2] memory t, uint128[2] memory w, uint128[2] memory c) = hook.derivedCaps(nw.poolId);

        (BellPoolFactoryV3 oldFactory, BellHookDeployerV3 oldDeployer) = _deployOldStack();
        // the old factory takes the same creator, with its own allowance
        vm.startPrank(creatorA);
        IERC20(USDG).approve(address(oldFactory), type(uint256).max);
        IERC20(NVDA).approve(address(oldFactory), type(uint256).max);
        vm.stopPrank();
        CreateRequest memory orq = _oldRequest(oldFactory, creatorA, t, w, c);
        orq.salt = _mineOld(oldDeployer, oldFactory, orq, creatorA);
        vm.prank(creatorA);
        CreateResult memory old = oldFactory.createAndSeed(orq);
        BellHook oldHook = BellHook(old.hook);
        PoolKey memory oldKey = PoolKey(Currency.wrap(USDG), Currency.wrap(NVDA), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(old.hook));
        require(old.seedPrincipal[0] == nw.seedPrincipal[0] && old.seedPrincipal[1] == nw.seedPrincipal[1], "same measured seed");

        vm.startPrank(creatorA);
        IERC20(USDG).approve(address(plain), type(uint256).max);
        IERC20(NVDA).approve(address(plain), type(uint256).max);
        vm.stopPrank();

        _compareFork(oldHook, nw.poolId, "after creation");
        // the 300 s bell guard and the 60 s recovery separation: move 400 s, which stays inside the current real interval
        // unless it ends within 400 s (then this test says so instead of passing on a stale calendar)
        CalendarLeaf memory leaf = _liveInterval(NVDA_ID);
        if (leaf.end <= block.timestamp + 500) {
            // The real calendar only holds the interval that is active now. Within 500 s of its end the 400 s move below would leave it,
            // and the pool would stop for a missing calendar on both stacks alike, which compares nothing. Say so and do not pass silently.
            emit log_named_uint("D1 SKIPPED: the real NVDA interval ends in (s)", leaf.end - block.timestamp);
            return;
        }
        vm.warp(block.timestamp + 400);
        try oldHook.refreshState() {} catch {}
        try hook.refreshState(nw.poolId) {} catch {}
        _compareFork(oldHook, nw.poolId, "after the opening guard");

        PolicyView memory pv = hook.getPolicy(nw.poolId);
        uint256 usdgCap = pv.effectiveTradeCap[0];
        uint256 div = pv.phase == 2 ? 1 : (pv.phase == 1 || pv.phase == 3) ? 2 : pv.phase == 4 ? 4 : 5;
        uint256 phaseCap = usdgCap / div;
        uint256[5] memory amounts = [phaseCap / 5, phaseCap / 2, phaseCap, phaseCap + 1, usdgCap + 1];
        uint256 filled;
        uint256 rejected;
        for (uint256 i; i < amounts.length; ++i) {
            (bool okO, bytes4 rO, int128 inO, int128 outO) = _tryPlain(oldKey, creatorA, amounts[i]);
            (bool okN, bytes4 rN, int128 inN, int128 outN) = _tryPlain(nwKey, creatorA, amounts[i]);
            require(okO == okN && rO == rN && inO == inN && outO == outN, string.concat("swap differs at step ", _d(i)));
            if (okN) ++filled; else ++rejected;
            _compareFork(oldHook, nw.poolId, "after swap");
        }
        // the other direction
        {
            vm.prank(creatorA);
            BalanceDelta dO = _swapBack(oldKey);
            vm.prank(creatorA);
            BalanceDelta dN = _swapBack(nwKey);
            require(dO.amount0() == dN.amount0() && dO.amount1() == dN.amount1(), "reverse swap differs");
        }
        _compareFork(oldHook, nw.poolId, "after the reverse swap");
        emit log_named_uint("D1 compared swaps: filled", filled);
        emit log_named_uint("D1 compared swaps: rejected", rejected);
        require(filled >= 3, "the scenario must include fills");

        // pause: each hook's own target, as the guardian would set it (a mocked read of the live SafetyController)
        vm.mockCall(SAFETY, abi.encodeWithSignature("pauseState(bytes32)", keccak256(abi.encode(uint8(1), old.hook))), abi.encode(true, uint64(1)));
        vm.mockCall(SAFETY, abi.encodeWithSignature("pauseState(bytes32)", keccak256(abi.encode(uint8(1), hook.pauseTarget(nw.poolId)))), abi.encode(true, uint64(1)));
        _compareFork(oldHook, nw.poolId, "paused");
        (bool pO, bytes4 prO,,) = _tryPlain(oldKey, creatorA, 0.5e6);
        (bool pN, bytes4 prN,,) = _tryPlain(nwKey, creatorA, 0.5e6);
        require(!pO && !pN && prO == prN, "both stacks reject while paused, with the same reason");
        vm.clearMockedCalls();
    }

    function _oldRequest(BellPoolFactoryV3 oldFactory, address creator, uint128[2] memory t, uint128[2] memory w, uint128[2] memory c)
        internal
        view
        returns (CreateRequest memory r)
    {
        CreateRequestV7 memory n = _request(creator, NVDA, NVDA_ID, 223320, 21e6, 1e18);
        PoolConfig memory cfg = _oldProfile(address(oldFactory));
        cfg.token0 = USDG; cfg.token1 = NVDA; cfg.asset0 = USDG_ID; cfg.asset1 = NVDA_ID;
        cfg.tradeCap = t; cfg.windowCap = w; cfg.closureCap = c;
        r = CreateRequest({
            config: cfg, salt: bytes32(0), nonce: oldFactory.nonces(creator), deadline: n.deadline, recipient: creator,
            sqrtPriceX96: n.sqrtPriceX96, tickLower: n.tickLower, tickUpper: n.tickUpper, liquidity: n.liquidity,
            amountMax: n.amountMax, maxServiceFee: 49e6
        });
    }

    function _tryPlain(PoolKey memory key, address payer, uint256 amount) internal returns (bool ok, bytes4 reason, int128 a, int128 b) {
        vm.prank(payer);
        try plain.swap(key, true, -int256(amount), "") returns (BalanceDelta d) {
            return (true, bytes4(0), d.amount0(), d.amount1());
        } catch (bytes memory err) {
            return (false, _innerSelector(err), 0, 0);
        }
    }

    function _swapBack(PoolKey memory key) internal returns (BalanceDelta) {
        // sell a little NVDA back for USDG
        return plain.swap(key, false, -int256(uint256(1e15)), "");
    }

    function _innerSelector(bytes memory err) internal pure returns (bytes4 sel) {
        if (err.length < 4) return bytes4(0);
        bytes4 outer;
        assembly ("memory-safe") { outer := mload(add(err, 32)) }
        if (outer != 0x90bfb865) return outer; // not a WrappedError: a core error
        bytes memory body = new bytes(err.length - 4);
        for (uint256 i; i < body.length; ++i) body[i] = err[i + 4];
        (, , bytes memory reasonData,) = abi.decode(body, (address, bytes4, bytes, bytes));
        if (reasonData.length < 4) return bytes4(0);
        assembly ("memory-safe") { sel := mload(add(reasonData, 32)) }
    }

    function _liveInterval(bytes32 assetId) internal view returns (CalendarLeaf memory leaf) {
        (bool ok, bytes memory ret) = CALENDAR_REGISTRY.staticcall(abi.encodeWithSignature("currentInterval(bytes32)", assetId));
        require(ok, "calendar read");
        leaf = abi.decode(ret, (CalendarLeaf));
    }

    function _compareFork(BellHook oldHook, bytes32 id, string memory where) internal view {
        PolicyView memory o = oldHook.getPolicy();
        PolicyView memory n = hook.getPolicy(id);
        _forkReq(o.canSwap == n.canSwap && o.mode == n.mode && o.phase == n.phase && o.flags == n.flags, "canSwap/mode/phase/flags", where);
        _forkReq(o.reasonBits == n.reasonBits && o.lpFeeUnits == n.lpFeeUnits && o.bandBps == n.bandBps, "reasons/fee", where);
        _forkReq(o.effectiveTradeCap[0] == n.effectiveTradeCap[0] && o.effectiveTradeCap[1] == n.effectiveTradeCap[1]
            && o.effectiveWindowCap[0] == n.effectiveWindowCap[0] && o.effectiveWindowCap[1] == n.effectiveWindowCap[1], "effective caps", where);
        _forkReq(o.rollingRemaining[0] == n.rollingRemaining[0] && o.rollingRemaining[1] == n.rollingRemaining[1]
            && o.closureRemaining[0] == n.closureRemaining[0] && o.closureRemaining[1] == n.closureRemaining[1], "remaining budgets", where);
        _forkReq(o.validUntil == n.validUntil && o.closureNonce == n.closureNonce, "validity/nonce", where);
        PoolState memory so = oldHook.state();
        PoolState memory sn = hook.state(id);
        _forkReq(so.lifecycle == sn.lifecycle && so.mode == sn.mode && so.closedLatched == sn.closedLatched && so.closureNonce == sn.closureNonce, "state", where);
        _forkReq(so.reopenCandidateAt == sn.reopenCandidateAt && so.oldValidUntil == sn.oldValidUntil && so.pauseNonce == sn.pauseNonce, "state times", where);
        _forkReq(keccak256(abi.encode(oldHook.buckets())) == keccak256(abi.encode(hook.buckets(id))), "buckets", where);
    }

    function _forkReq(bool ok, string memory what, string memory where) internal pure {
        if (!ok) revert(string.concat("fork differential differs: ", what, " @ ", where));
    }

    // ------------------------------------------------------------ A: opening auction cycle on the fork

    /// @dev What the real calendar allows right now, said plainly: arm only when the live NVDA interval is CLOSED and the next is
    /// PRE or OVERNIGHT. Otherwise `armNext` must return false and the auction stays idle.
    function test_A1_theRealCalendarArmsTheAuctionOnlyAtAClosedToOpenBoundary() external {
        if (!on || address(halt) == address(0)) return; // skipped in the real-halt subclass (same stack, run once)
        (CreateResultV7 memory res,) = _createNvda();
        BellSharedOpeningAuction auction = BellSharedOpeningAuction(auctionRegistry.auctionFor(res.poolId));
        CalendarLeaf memory cur = _liveInterval(NVDA_ID);
        (bool ok, bytes memory ret) = CALENDAR_REGISTRY.staticcall(abi.encodeWithSignature("nextInterval(bytes32)", NVDA_ID));
        require(ok, "next read");
        CalendarLeaf memory nxt = abi.decode(ret, (CalendarLeaf));
        bool canArm = cur.phase == 5 && cur.end == nxt.start && (nxt.phase == 1 || nxt.phase == 4) && cur.end > block.timestamp;
        bool armed = auction.armNext();
        emit log_named_uint("real calendar: current phase", cur.phase);
        emit log_named_uint("real calendar: next phase", nxt.phase);
        emit log_named_uint("real calendar: armed (1 = yes)", armed ? 1 : 0);
        require(armed == canArm, "arming does not follow the real calendar");
        require(auction.currentStage() == (armed ? 1 : 0), "stage");
        require(!auctionRegistry.blocksSwaps(res.poolId), "no hold before the order window");
    }

    /// @dev The complete cycle against the canonical PoolManager and PositionManager, with the real v7 factory, module, registry
    /// and auction. The calendar answers are mocked (the real calendar only holds the interval that is active now, and moving time
    /// does not create the next interval), everything else is real. This is the cycle test of BellSharedAuctionCycle on the fork.
    function test_A2_fullAuctionCycleOnTheForkWithAMockedCalendar() external {
        if (!on || address(halt) == address(0)) return; // skipped in the real-halt subclass (same stack, run once)
        (CreateResultV7 memory res, PoolKey memory key) = _createNvda();
        BellSharedOpeningAuction auction = BellSharedOpeningAuction(auctionRegistry.auctionFor(res.poolId));
        address buyer = address(uint160(uint256(keccak256("fork-buyer"))));
        address seller = address(uint160(uint256(keccak256("fork-seller"))));
        _deal(USDG, buyer, 1000e6);
        _deal(NVDA, seller, 5e18);
        vm.prank(buyer);
        IERC20(USDG).approve(address(auction), type(uint256).max);
        vm.prank(seller);
        IERC20(NVDA).approve(address(auction), type(uint256).max);
        vm.prank(creatorA);
        IERC20(USDG).approve(address(plain), type(uint256).max);

        uint64 t = uint64(block.timestamp);
        uint64 openAt = t + 2000;
        // settled in the closed session: the pool is CLOSED, the next interval is PRE
        _mockCal(NVDA_ID, 5, t - 1000, openAt, 1, openAt + 100_000);
        hook.refreshState(res.poolId);
        require(hook.state(res.poolId).mode == uint8(Mode.CLOSED), "pool closed");
        require(auction.armNext() && auction.currentStage() == 1, "armed");

        vm.warp(openAt - 500);
        _mockCal(NVDA_ID, 5, t - 1000, openAt, 1, openAt + 100_000);
        require(auction.currentStage() == 2 && auctionRegistry.blocksSwaps(res.poolId), "OPEN and held");
        vm.prank(creatorA);
        vm.expectRevert();
        plain.swap(key, true, -int256(uint256(0.5e6)), "");

        // price in quote per base, Q96: the pool's own price, then a buyer 20% above and a seller 20% below
        (uint160 sqrtP,,,) = IPoolManager(POOL_MANAGER).getSlot0(PoolIdLibrary.toId(key));
        uint256 t1PerT0 = FullMath.mulDiv(sqrtP, sqrtP, 1 << 96); // NVDA raw per USDG raw, Q96
        uint256 mid = FullMath.mulDiv(1 << 96, 1 << 96, t1PerT0); // USDG raw per NVDA raw, Q96
        vm.prank(buyer);
        uint32 b = auction.submitOrder(true, 50e6, uint160(mid * 12 / 10));
        vm.prank(seller);
        uint32 s = auction.submitOrder(false, 0.25e18, uint160(mid * 8 / 10));

        vm.warp(openAt);
        _mockCal(NVDA_ID, 1, openAt, openAt + 100_000, 2, openAt + 200_000);
        require(auction.currentStage() == 3, "LOCKED");
        for (uint256 i; i < 5 && hook.state(res.poolId).mode != uint8(Mode.ACTIVE); ++i) {
            hook.refreshState(res.poolId);
            vm.warp(block.timestamp + 61);
            _mockCal(NVDA_ID, 1, openAt, openAt + 100_000, 2, openAt + 200_000);
        }
        hook.refreshState(res.poolId);
        require(hook.state(res.poolId).mode == uint8(Mode.ACTIVE), "pool recovered");
        auction.settle();
        require(auction.currentStage() == 4, "SETTLED");
        uint64 cycle = auction.cycleId();
        auction.claimUnfilled(cycle, b);
        auction.claimUnfilled(cycle, s);
        require(IERC20(USDG).balanceOf(address(auction)) == 0 && IERC20(NVDA).balanceOf(address(auction)) == 0, "escrow left over");
        require(IERC20(NVDA).balanceOf(buyer) > 0 && IERC20(USDG).balanceOf(seller) > 0, "both sides were paid");
        require(!auctionRegistry.blocksSwaps(res.poolId), "released");
        vm.clearMockedCalls();
    }

    function _mockCal(bytes32 assetId, uint8 curPhase, uint64 curStart, uint64 curEnd, uint8 nextPhase, uint64 nextEnd) internal {
        CalendarLeaf memory cur = CalendarLeaf(assetId, 2026, 1, curStart, curEnd, curPhase, keccak256("fork-cur"));
        CalendarLeaf memory nxt = CalendarLeaf(assetId, 2026, 2, curEnd, nextEnd, nextPhase, keccak256("fork-next"));
        vm.mockCall(CALENDAR_REGISTRY, abi.encodeWithSignature("currentInterval(bytes32)", assetId), abi.encode(cur));
        vm.mockCall(CALENDAR_REGISTRY, abi.encodeWithSignature("nextInterval(bytes32)", assetId), abi.encode(nxt));
    }

    // ------------------------------------------------------------ helpers

    /// @dev Runs permissionless checkpoints, 61 s apart, until the pool is ACTIVE. Returns how many it took.
    function _recoverToActive(bytes32 poolId, bytes32 assetId) internal returns (uint256 steps) {
        _mockInterval(assetId, 2);
        hook.refreshState(poolId);
        while (hook.state(poolId).mode != uint8(Mode.ACTIVE) && steps < 6) {
            ++steps;
            vm.warp(block.timestamp + 61);
            _mockInterval(assetId, 2);
            hook.refreshState(poolId);
        }
    }

    function _dbg(string memory what, bytes32 poolId) internal view returns (string memory) {
        PoolState memory st = hook.state(poolId);
        PolicyView memory p = hook.getPolicy(poolId);
        return string(abi.encodePacked(what, " mode=", _d(st.mode), " latched=", _d(st.closedLatched ? 1 : 0), " viewMode=", _d(p.mode), " canSwap=", _d(p.canSwap ? 1 : 0), " reasons=", _d(p.reasonBits), " cand=", _d(st.reopenCandidateAt), " now=", _d(block.timestamp)));
    }

    function _d(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        uint256 t = v; uint256 n;
        while (t != 0) { ++n; t /= 10; }
        bytes memory b = new bytes(n);
        while (v != 0) { b[--n] = bytes1(uint8(48 + v % 10)); v /= 10; }
        return string(b);
    }

    function _id(PoolKey memory key) internal pure returns (PoolId) {
        return PoolIdLibrary.toId(key);
    }

    /// @dev Brings a freshly created pool to ACTIVE in a REGULAR session whatever the real calendar was at creation: the pool
    /// is activated in the real session of the moment (HALTED or CLOSED at night and on holidays), and moving to a mocked REGULAR
    /// session then takes a few permissionless checkpoints, 61 s apart. The interval answer is mocked so time can move freely.
    function _openForSwaps(bytes32 poolId) internal {
        PoolCfg memory c = hook.poolCfg(poolId);
        bytes32 stockId = c.asset0 == USDG_ID ? c.asset1 : c.asset0;
        _mockInterval(stockId, 2);
        vm.warp(block.timestamp + 400);
        require(_recoverToActive(poolId, stockId) <= 5, "the pool did not reach ACTIVE within five checkpoints");
    }

    function _mockInterval(bytes32 assetId, uint8 phase) internal {
        CalendarLeaf memory leaf = CalendarLeaf({
            assetId: assetId, year: 2026, index: 1, start: uint64(block.timestamp - 100_000),
            end: uint64(block.timestamp + 1_000_000), phase: phase, provenanceHash: keccak256("fork-mock")
        });
        vm.mockCall(CALENDAR_REGISTRY, abi.encodeWithSignature("currentInterval(bytes32)", assetId), abi.encode(leaf));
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
}

/// @notice The same stack with the oracle pointed at the LIVE HaltRegistry (read only): the oracle's `haltedUntil(bytes32)`
/// staticcall against the real contract, a pool that is not halted trades, and a halt answer (mocked response of that same
/// call) prices the pool as closed. Nothing is written to the registry.
contract BellSharedForkRealHaltTest is BellSharedForkTest {
    address constant LIVE_HALT_REGISTRY = 0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B;

    function _haltAddress() internal pure override returns (address) {
        return LIVE_HALT_REGISTRY;
    }

    function test_R1_theOracleReadsTheLiveHaltRegistryWithoutAnyWrite() external {
        if (!on) return;
        require(LIVE_HALT_REGISTRY.code.length > 0, "the live registry has code");
        // the live registry answers the oracle's selector with one word, and ANT is not halted right now
        (bool ok, bytes memory ret) = LIVE_HALT_REGISTRY.staticcall(abi.encodeWithSignature("haltedUntil(bytes32)", ANT_ID));
        require(ok && ret.length == 32, "live registry answers haltedUntil");
        uint256 liveUntil = abi.decode(ret, (uint256));
        require(liveUntil < block.timestamp, "ANT has no live halt");

        (CreateResultV7 memory res, PoolKey memory key) = _createAnt();
        vm.prank(creatorB);
        IERC20(USDG).approve(address(plain), type(uint256).max);
        _openForSwaps(res.poolId);
        require(hook.getPolicy(res.poolId).canSwap, "not halted, so it trades");
        vm.prank(creatorB);
        plain.swap(key, true, -int256(uint256(0.5e6)), "");

        // a halt answer from the registry (the response of the very same read) prices the pool as closed
        vm.mockCall(LIVE_HALT_REGISTRY, abi.encodeWithSignature("haltedUntil(bytes32)", ANT_ID), abi.encode(uint64(block.timestamp + 300)));
        hook.refreshState(res.poolId);
        require(hook.state(res.poolId).mode == uint8(Mode.CLOSED), "halt priced as closed");
        vm.clearMockedCalls();
    }
}
