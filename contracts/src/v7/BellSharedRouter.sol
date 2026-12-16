// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {BellSharedHook} from "./BellSharedHook.sol";

/// @notice Swap request for the shared hook: names the pool, carries no oracle updates (hookData is empty).
struct SwapRequestV7 {
    address hook;
    bytes32 poolId;
    bool zeroForOne;
    bool exactInput;
    uint128 amountSpecified;
    uint128 limitAmount;
    uint160 sqrtPriceLimitX96;
    address recipient;
    uint64 nonce;
    uint64 deadline;
    bytes32 expectedConfigHash;
    bool wrapInput;
    bool unwrapOutput;
    bool unwrapRefund;
}

interface IWETH is IERC20 {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

/// @notice Direct swap router for BELL pools on the shared hook (v7). Ported from BellRouter; empty hookData.
/// Single-transaction, zero-custody swap settlement against pinned Uniswap v4 PoolManager.
/// Enforces caller=payer, per-payer nonces, deadline, slippage bounds, and canonical WETH wrapping.
contract BellSharedRouter is IUnlockCallback {
    using PoolIdLibrary for PoolKey;
    using SafeERC20 for IERC20;

    IPoolManager public immutable poolManager;
    address public immutable canonicalWeth;
    mapping(address => uint64) public nonces;
    bool private _entered;

    error Unauthorized();
    error ReentrantCall();
    error InvalidRecipient();
    error DeadlineExpired(uint64 deadline);
    error InvalidNonce(uint64 expected, uint64 actual);
    error ConfigMismatch(bytes32 expected, bytes32 actual);
    error SlippageExceeded(uint128 expected, uint128 actual);
    error ZeroFill();
    error SettlementMismatch();
    error NativeTransferFailed();
    error InvalidConfiguration();

    event SwapExecuted(
        address indexed payer,
        address indexed recipient,
        bytes32 indexed poolId,
        bool zeroForOne,
        bool exactInput,
        uint128 amountIn,
        uint128 amountOut,
        uint64 nonce
    );

    constructor(IPoolManager manager_, address weth_) {
        if (address(manager_) == address(0) || weth_ == address(0)) revert InvalidConfiguration();
        poolManager = manager_;
        canonicalWeth = weth_;
    }

    receive() external payable {
        if (msg.sender != canonicalWeth) revert Unauthorized();
    }

    /// @notice Execute a direct single-hop swap on a BELL pool.
    /// Caller is strictly the payer. Returns actual executed input and output token amounts.
    function swap(SwapRequestV7 calldata request) external payable returns (uint128 amountIn, uint128 amountOut) {
        if (_entered) revert ReentrantCall();
        _entered = true;

        PoolKey memory key = _validateRequest(request);
        Currency inCurrency = request.zeroForOne ? key.currency0 : key.currency1;
        Currency outCurrency = request.zeroForOne ? key.currency1 : key.currency0;
        uint256 beforeEth = address(this).balance - msg.value;
        uint256 beforeIn = IERC20(Currency.unwrap(inCurrency)).balanceOf(address(this));
        uint256 beforeOut = IERC20(Currency.unwrap(outCurrency)).balanceOf(address(this));

        bytes memory result = poolManager.unlock(abi.encode(msg.sender, msg.value, request, key));
        (amountIn, amountOut) = abi.decode(result, (uint128, uint128));

        if (request.wrapInput) {
            if (msg.value < amountIn) revert SettlementMismatch();
            if (msg.value > amountIn) {
                _sendNative(msg.sender, msg.value - amountIn);
            }
        } else {
            if (msg.value != 0) revert SettlementMismatch();
        }

        _verifyClean(key, request.zeroForOne, beforeEth, beforeIn, beforeOut);

        nonces[msg.sender] = request.nonce + 1;
        emit SwapExecuted(
            msg.sender,
            request.recipient,
            PoolId.unwrap(key.toId()),
            request.zeroForOne,
            request.exactInput,
            amountIn,
            amountOut,
            request.nonce
        );

        _entered = false;
    }

    /// @dev Core unlock callback invoked by Uniswap v4 PoolManager.
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert Unauthorized();

        (address payer, uint256 msgValue, SwapRequestV7 memory r, PoolKey memory key) =
            abi.decode(data, (address, uint256, SwapRequestV7, PoolKey));

        int256 specified = r.exactInput
            ? -int256(uint256(r.amountSpecified))
            : int256(uint256(r.amountSpecified));

        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: r.zeroForOne,
                amountSpecified: specified,
                sqrtPriceLimitX96: r.sqrtPriceLimitX96
            }),
            bytes("")
        );

        (uint128 amountIn, uint128 amountOut) = _processDelta(delta, r.zeroForOne, r.exactInput, r.limitAmount);

        Currency inCurrency = r.zeroForOne ? key.currency0 : key.currency1;
        Currency outCurrency = r.zeroForOne ? key.currency1 : key.currency0;

        _settleInput(inCurrency, payer, msgValue, amountIn, r.wrapInput);
        _deliverOutput(outCurrency, r.recipient, amountOut, r.unwrapOutput);

        return abi.encode(amountIn, amountOut);
    }

    function _validateRequest(SwapRequestV7 calldata request)
        private
        view
        returns (PoolKey memory key)
    {
        if (request.hook == address(0)) revert InvalidConfiguration();
        if (request.recipient == address(0) || request.recipient == address(this)) revert InvalidRecipient();
        if (block.timestamp > request.deadline) revert DeadlineExpired(request.deadline);
        if (request.nonce != nonces[msg.sender]) revert InvalidNonce(nonces[msg.sender], request.nonce);
        if (request.amountSpecified == 0 || request.limitAmount == 0) revert SettlementMismatch();

        key = BellSharedHook(request.hook).poolKey(request.poolId);
        if (address(key.hooks) != request.hook || PoolId.unwrap(key.toId()) != request.poolId) {
            revert InvalidConfiguration();
        }
        bytes32 actualConfigHash = BellSharedHook(request.hook).configHash(request.poolId);
        if (actualConfigHash != request.expectedConfigHash) {
            revert ConfigMismatch(request.expectedConfigHash, actualConfigHash);
        }
    }

    function _processDelta(BalanceDelta delta, bool zeroForOne, bool exactInput, uint128 limitAmount)
        private
        pure
        returns (uint128 amountIn, uint128 amountOut)
    {
        int128 dIn = zeroForOne ? delta.amount0() : delta.amount1();
        int128 dOut = zeroForOne ? delta.amount1() : delta.amount0();

        if (dIn >= 0 || dOut <= 0) revert ZeroFill();
        amountIn = uint128(uint256(-int256(dIn)));
        amountOut = uint128(uint256(int256(dOut)));

        if (exactInput) {
            if (amountOut < limitAmount) revert SlippageExceeded(limitAmount, amountOut);
        } else {
            if (amountIn > limitAmount) revert SlippageExceeded(limitAmount, amountIn);
        }
    }

    function _settleInput(Currency inCurrency, address payer, uint256 msgValue, uint128 amountIn, bool wrapInput) private {
        address inToken = Currency.unwrap(inCurrency);
        if (wrapInput) {
            if (inToken != canonicalWeth) revert InvalidConfiguration();
            if (msgValue < amountIn || address(this).balance < amountIn) revert SettlementMismatch();
            IWETH(canonicalWeth).deposit{value: amountIn}();
        } else {
            uint256 beforeIn = IERC20(inToken).balanceOf(address(this));
            IERC20(inToken).safeTransferFrom(payer, address(this), amountIn);
            if (IERC20(inToken).balanceOf(address(this)) != beforeIn + amountIn) revert SettlementMismatch();
        }
        poolManager.sync(inCurrency);
        IERC20(inToken).safeTransfer(address(poolManager), amountIn);
        poolManager.settle();
    }

    function _deliverOutput(Currency outCurrency, address recipient, uint128 amountOut, bool unwrapOutput) private {
        address outToken = Currency.unwrap(outCurrency);
        uint256 beforeOut = IERC20(outToken).balanceOf(address(this));
        poolManager.take(outCurrency, address(this), amountOut);
        if (IERC20(outToken).balanceOf(address(this)) != beforeOut + amountOut) revert SettlementMismatch();

        if (unwrapOutput) {
            if (outToken != canonicalWeth) revert InvalidConfiguration();
            IWETH(canonicalWeth).withdraw(amountOut);
            _sendNative(recipient, amountOut);
        } else {
            IERC20(outToken).safeTransfer(recipient, amountOut);
        }
    }

    function _verifyClean(
        PoolKey memory key,
        bool zeroForOne,
        uint256 beforeEth,
        uint256 beforeIn,
        uint256 beforeOut
    ) private view {
        Currency inCurrency = zeroForOne ? key.currency0 : key.currency1;
        Currency outCurrency = zeroForOne ? key.currency1 : key.currency0;
        if (address(this).balance != beforeEth
            || IERC20(Currency.unwrap(inCurrency)).balanceOf(address(this)) != beforeIn
            || IERC20(Currency.unwrap(outCurrency)).balanceOf(address(this)) != beforeOut)
        {
            revert SettlementMismatch();
        }
    }

    function _sendNative(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert NativeTransferFailed();
    }
}
