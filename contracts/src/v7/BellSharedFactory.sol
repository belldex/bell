// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BellSharedHook, PoolInit} from "./BellSharedHook.sol";
import {PolicyView, Lifecycle, PoolClass} from "../types/ProtocolTypes.sol";
import {ISafetyController} from "../interfaces/IBellProtocol.sol";
import {IBellEvents} from "../interfaces/ProtocolEvents.sol";
import {PositionReceipt, IPositionReceiptManager} from "../libraries/PositionReceipt.sol";
import {PolicyConstants} from "../libraries/PolicyConstants.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IPositionManager} from "../../lib/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "../../lib/v4-periphery/src/libraries/Actions.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IPositionManagerPermit2 {
    function permit2() external view returns (IAllowanceTransfer);
}

/// @notice Optional per-pool opening-auction wiring; zero address disables it (the hook hold then never triggers).
interface IBellSharedAuctionModule {
    function createAuction(bytes32 poolId) external returns (address auction);
}

interface ISharedRegistryBinding {
    function setAuctionFactoryModule(address module) external;
}

/// @notice Public pool creation request for the shared hook (v7.0: stock/USDG, SESSION_ONLY, PUBLIC liquidity).
struct CreateRequestV7 {
    address token0;
    address token1;
    bytes32 asset0;
    bytes32 asset1;
    uint64 nonce;
    uint64 deadline;
    address recipient;
    uint160 sqrtPriceX96;
    int24 tickLower;
    int24 tickUpper;
    uint128 liquidity;
    uint128[2] amountMax;
    uint128 maxServiceFee;
}

struct CreateResultV7 {
    bytes32 poolId;
    uint256 tokenId;
    bytes32 positionKey;
    uint128 liquidity;
    uint128[2] seedPrincipal;
}

/// @title BellSharedFactory
/// @notice Creates pools on Uniswap's PoolManager for the one shared hook, in a single atomic transaction.
/// @dev No owner and no setter. The only mutable parameter is the minimum USDG-side seed, changeable through the
/// existing governance with a 2-day delay inside a fixed range, and it only ever applies to pools created later.
contract BellSharedFactory is IBellEvents {
    using SafeERC20 for IERC20;

    error InvalidConfiguration();
    error InvalidRequest();
    error BalanceMismatch();
    error ReentrantRequest();
    error SeedBelowMinimum(uint128 principal, uint128 minimum);
    error Unauthorized();
    error BadMinSeed();
    error NoPendingMinSeed();
    error MinSeedNotReady();
    error MinSeedExpired();

    event MinSeedQueued(uint128 value, uint64 eta, uint64 expiry);
    event MinSeedApplied(uint128 value);
    event MinSeedCancelled();

    uint32 public constant MIN_SEED_DELAY = 172_800; // 2 days
    uint32 public constant MIN_SEED_EXPIRY = 604_800; // 7 days to apply once matured
    uint128 public constant MIN_SEED_FLOOR_UNITS = 10; // USDG whole units
    uint128 public constant MIN_SEED_CEIL_UNITS = 1000;
    uint128 public constant MIN_SEED_START_UNITS = 100;

    BellSharedHook public immutable hook;
    IPoolManager public immutable poolManager;
    IPositionManager public immutable positionManager;
    IAllowanceTransfer public immutable permit2;
    ISafetyController public immutable safetyController;
    IBellSharedAuctionModule public immutable auctionModule;
    address public immutable serviceToken;
    address public immutable serviceRecipient;
    uint128 public immutable serviceFee;
    uint128 public immutable minSeedFloor;
    uint128 public immutable minSeedCeil;

    mapping(address => uint64) public nonces;
    bool private _entered;

    struct PendingMinSeed {
        uint128 value;
        uint64 eta;
        uint64 expiry;
    }

    uint128 public minSeedUsdg;
    PendingMinSeed public pendingMinSeed;

    constructor(
        BellSharedHook hook_,
        address positionManager_,
        address usdg,
        address recipient,
        address safetyController_,
        address auctionModule_
    ) {
        if (
            address(hook_).code.length == 0 || hook_.factory() != address(this) || positionManager_.code.length == 0
                || usdg.code.length == 0 || recipient == address(0) || recipient == address(this)
                || safetyController_.code.length == 0
                || (auctionModule_ != address(0) && auctionModule_.code.length == 0)
        ) revert InvalidConfiguration();
        IPositionManager pm = IPositionManager(positionManager_);
        if (address(pm.poolManager()) != address(hook_.poolManager()) || hook_.positionManager() != positionManager_) {
            revert InvalidConfiguration();
        }
        IAllowanceTransfer p2 = IPositionManagerPermit2(positionManager_).permit2();
        if (address(p2).code.length == 0) revert InvalidConfiguration();
        uint8 decimals = IERC20Metadata(usdg).decimals();
        if (decimals > 18) revert InvalidConfiguration();
        hook = hook_;
        poolManager = hook_.poolManager();
        positionManager = pm;
        permit2 = p2;
        serviceToken = usdg;
        serviceRecipient = recipient;
        serviceFee = uint128(49 * 10 ** uint256(decimals));
        minSeedFloor = uint128(uint256(MIN_SEED_FLOOR_UNITS) * 10 ** uint256(decimals));
        minSeedCeil = uint128(uint256(MIN_SEED_CEIL_UNITS) * 10 ** uint256(decimals));
        minSeedUsdg = uint128(uint256(MIN_SEED_START_UNITS) * 10 ** uint256(decimals));
        safetyController = ISafetyController(safetyController_);
        auctionModule = IBellSharedAuctionModule(auctionModule_);
        if (auctionModule_ != address(0)) {
            address registry = hook_.auctionRegistry();
            if (registry == address(0)) revert InvalidConfiguration();
            ISharedRegistryBinding(registry).setAuctionFactoryModule(auctionModule_);
        }
    }

    // -------------------------------------------------------------------------
    // Pool creation
    // -------------------------------------------------------------------------

    function predict(CreateRequestV7 calldata request) public view returns (bytes32 poolId, bytes32 requestHash) {
        poolId = hook.poolIdFor(request.token0, request.token1);
        bytes32 cfg = hook.configHashFor(request.token0, request.token1, request.asset0, request.asset1, uint8(PoolClass.SESSION_ONLY));
        requestHash = keccak256(abi.encode(block.chainid, address(this), msg.sender, request.nonce, request.deadline, cfg, request));
    }

    function createAndSeed(CreateRequestV7 calldata request) external returns (CreateResultV7 memory result) {
        if (_entered) revert ReentrantRequest();
        _entered = true;
        _validate(request);
        nonces[msg.sender] = request.nonce + 1;
        (bytes32 id, bytes32 requestHash) = predict(request);
        PoolKey memory key = PoolKey(
            Currency.wrap(request.token0), Currency.wrap(request.token1), LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook))
        );

        uint256 tokenId = positionManager.nextTokenId();
        if (tokenId == 0) revert InvalidRequest();
        hook.registerPool(
            PoolInit({
                token0: request.token0,
                token1: request.token1,
                asset0: request.asset0,
                asset1: request.asset1,
                poolClass: uint8(PoolClass.SESSION_ONLY),
                requestHash: requestHash,
                tickLower: request.tickLower,
                tickUpper: request.tickUpper,
                salt: bytes32(tokenId),
                liquidity: request.liquidity
            })
        );
        emit PoolCreated(address(hook), id, hook.configHash(id), msg.sender, request.recipient);
        poolManager.initialize(key, request.sqrtPriceX96);

        uint256[2] memory starting = [IERC20(request.token0).balanceOf(address(this)), IERC20(request.token1).balanceOf(address(this))];
        _fund(request.token0, request.amountMax[0], request.deadline);
        _fund(request.token1, request.amountMax[1], request.deadline);
        _mint(request, key);
        _clear(request.token0);
        _clear(request.token1);
        PositionReceipt.verifyPublicPosition(
            IPositionReceiptManager(address(positionManager)), tokenId, request.recipient, key, request.tickLower, request.tickUpper, request.liquidity
        );
        if (positionManager.nextTokenId() != tokenId + 1 || !hook.seedCaptured(id)) revert InvalidRequest();
        uint128[2] memory principal = hook.seedPrincipal(id);
        _verifySpent(request.token0, starting[0], request.amountMax[0], principal[0]);
        _verifySpent(request.token1, starting[1], request.amountMax[1], principal[1]);
        _checkMinimumSeed(request, principal);
        bytes32 positionKey = keccak256(abi.encodePacked(address(positionManager), request.tickLower, request.tickUpper, bytes32(tokenId)));
        hook.activatePool(id, requestHash, tokenId);
        if (hook.state(id).lifecycle == uint8(Lifecycle.STAGED)) {
            emit PoolStaged(id, tokenId, positionKey);
        } else {
            emit PoolActivated(id, tokenId, positionKey);
            if (hook.getPolicy(id).phase == PolicyConstants.PHASE_CLOSED) hook.refreshState(id);
        }
        if (address(auctionModule) != address(0)) auctionModule.createAuction(id);
        _transferExact(serviceToken, msg.sender, serviceRecipient, serviceFee);
        emit ServiceFeePaid(msg.sender, serviceToken, serviceFee, serviceRecipient);
        _refund(request.token0, starting[0], request.amountMax[0] - principal[0]);
        _refund(request.token1, starting[1], request.amountMax[1] - principal[1]);
        result = CreateResultV7(id, tokenId, positionKey, request.liquidity, principal);
        _entered = false;
    }

    function _checkMinimumSeed(CreateRequestV7 calldata r, uint128[2] memory principal) private view {
        uint128 usdgPrincipal = r.token0 == serviceToken ? principal[0] : principal[1];
        if (usdgPrincipal < minSeedUsdg) revert SeedBelowMinimum(usdgPrincipal, minSeedUsdg);
    }

    function _validate(CreateRequestV7 calldata r) private view {
        // v7.0: stock/USDG pairs only; the USDG side is the one the minimum seed applies to.
        if (r.token0 != serviceToken && r.token1 != serviceToken) revert InvalidRequest();
        if (
            msg.sender == serviceRecipient || block.timestamp > r.deadline || r.nonce != nonces[msg.sender]
                || r.nonce == type(uint64).max || r.deadline > type(uint48).max || r.recipient <= address(2)
                || r.recipient == address(this) || r.recipient == address(positionManager) || r.liquidity == 0
                || r.tickLower >= r.tickUpper || r.tickLower < TickMath.MIN_TICK || r.tickUpper > TickMath.MAX_TICK
                || r.tickLower % 60 != 0 || r.tickUpper % 60 != 0 || r.amountMax[0] == 0 || r.amountMax[1] == 0
                || r.maxServiceFee < serviceFee
        ) revert InvalidRequest();
        if (
            r.sqrtPriceX96 <= TickMath.getSqrtPriceAtTick(r.tickLower)
                || r.sqrtPriceX96 >= TickMath.getSqrtPriceAtTick(r.tickUpper)
        ) revert InvalidRequest();
    }

    // -------------------------------------------------------------------------
    // Minimum seed (bounded, delayed, governance only)
    // -------------------------------------------------------------------------

    modifier onlyGovernance() {
        if (msg.sender != safetyController.governance()) revert Unauthorized();
        _;
    }

    function queueMinSeed(uint128 value) external onlyGovernance {
        if (value < minSeedFloor || value > minSeedCeil || value == minSeedUsdg) revert BadMinSeed();
        PendingMinSeed memory current = pendingMinSeed;
        if (current.value != 0 && block.timestamp <= current.expiry) revert BadMinSeed();
        uint64 eta = uint64(block.timestamp + MIN_SEED_DELAY);
        uint64 expiry = eta + MIN_SEED_EXPIRY;
        pendingMinSeed = PendingMinSeed(value, eta, expiry);
        emit MinSeedQueued(value, eta, expiry);
    }

    function applyMinSeed() external {
        PendingMinSeed memory current = pendingMinSeed;
        if (current.value == 0) revert NoPendingMinSeed();
        if (block.timestamp < current.eta) revert MinSeedNotReady();
        if (block.timestamp > current.expiry) revert MinSeedExpired();
        minSeedUsdg = current.value;
        delete pendingMinSeed;
        emit MinSeedApplied(current.value);
    }

    function cancelMinSeed() external onlyGovernance {
        if (pendingMinSeed.value == 0) revert NoPendingMinSeed();
        delete pendingMinSeed;
        emit MinSeedCancelled();
    }

    /// @notice Clears a pending change that was never applied before it expired, so the queue is not locked.
    function cancelExpiredMinSeed() external {
        PendingMinSeed memory current = pendingMinSeed;
        if (current.value == 0 || block.timestamp <= current.expiry) revert NoPendingMinSeed();
        delete pendingMinSeed;
        emit MinSeedCancelled();
    }

    // -------------------------------------------------------------------------
    // Funding helpers (same as BellPoolFactory)
    // -------------------------------------------------------------------------

    function _mint(CreateRequestV7 calldata r, PoolKey memory key) private {
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(key, r.tickLower, r.tickUpper, uint256(r.liquidity), r.amountMax[0], r.amountMax[1], r.recipient, bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1);
        positionManager.modifyLiquidities(abi.encode(abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR)), params), r.deadline);
    }

    function _fund(address token, uint128 amount, uint64 deadline) private {
        _transferExact(token, msg.sender, address(this), amount);
        IERC20(token).forceApprove(address(permit2), amount);
        permit2.approve(token, address(positionManager), amount, uint48(deadline));
    }

    function _clear(address token) private {
        permit2.approve(token, address(positionManager), 0, 0);
        IERC20(token).forceApprove(address(permit2), 0);
    }

    function _verifySpent(address token, uint256 start, uint128 maximum, uint128 principal) private view {
        uint256 current = IERC20(token).balanceOf(address(this));
        if (principal > maximum || current < start || current - start != uint256(maximum) - principal) revert BalanceMismatch();
    }

    function _refund(address token, uint256 start, uint128 refund) private {
        uint256 current = IERC20(token).balanceOf(address(this));
        if (current < start || current - start != refund) revert BalanceMismatch();
        if (refund != 0) _transferExact(token, address(this), msg.sender, refund);
        if (IERC20(token).balanceOf(address(this)) != start) revert BalanceMismatch();
    }

    function _transferExact(address token, address from, address to, uint256 amount) private {
        uint256 debit = IERC20(token).balanceOf(from);
        uint256 credit = IERC20(token).balanceOf(to);
        if (from == address(this)) IERC20(token).safeTransfer(to, amount);
        else IERC20(token).safeTransferFrom(from, to, amount);
        if (IERC20(token).balanceOf(from) != debit - amount || IERC20(token).balanceOf(to) != credit + amount) revert BalanceMismatch();
    }
}
