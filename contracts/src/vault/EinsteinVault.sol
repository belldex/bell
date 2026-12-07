// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

/// @dev The deployed HashSigVerifier adapter over the Quip SHRINCS verifier. The leaf index is the length of the authentication path.
interface IVaultHashSig {
    function verify(bytes32 commitment, bytes32 digest, bytes calldata signature) external view returns (bool valid, uint32 leafIndex);
}

/// @dev The parts of the v4 PositionManager the vault uses.
interface IVaultPositions {
    function ownerOf(uint256 tokenId) external view returns (address);
    function transferFrom(address from, address to, uint256 tokenId) external;
    function getPoolAndPositionInfo(uint256 tokenId) external view returns (PoolKey memory key, uint256 info);
    function getPositionLiquidity(uint256 tokenId) external view returns (uint128);
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;
}

/// @title EinsteinVault
/// @notice Holds a liquidity position NFT that needs two signatures to move: the depositor's wallet (ECDSA, as the caller) and the depositor's own
///         SHRINCS key. The SHRINCS key alone can only send a position to the recovery address named at registration, after a delay.
/// @dev No owner, no pause, no proxy, no team path. One immutable contract. Removing liquidity goes through the PositionManager, and BELL hooks have
///      no remove-liquidity callback, so an exit never calls the hook.
///      Leaves are one time. A leaf below `nextLeaf` is refused; skipping forward is allowed, so a signature that was made and never sent does not lock
///      the key. The deployed verifier has no stateless path, so the last RESERVED_LEAVES of a budget are kept for leaving: withdraw, escape and key
///      change can use them, decrease and collect cannot. If a budget is used up all the same (by its holder or by someone who stole it), no signature is
///      needed to start an escape any more, so a position can never be locked in: it can still only go to the recovery address, after the same delay.
contract EinsteinVault {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    struct Key {
        bytes32 commitment;
        address recovery;
        uint32 maxLeaves;
        uint32 nextLeaf;
        uint32 version;
        uint64 nonce;
    }

    struct Escape {
        address to;
        uint64 readyAt;
        uint32 keyVersion;
    }

    struct Change {
        bytes32 commitment;
        address recovery;
        uint32 maxLeaves;
        uint64 readyAt;
    }

    error AlreadyRegistered();
    error NotRegistered();
    error BadKey();
    error BadRecovery();
    error BadRecipient();
    error NotPositionOwner();
    error NotVaulted();
    error UnsupportedPool();
    error AboveCap(uint256 value, uint256 cap);
    error EmptyPosition();
    error Expired();
    error InvalidPQSignature();
    error LeafSpent();
    error LeafOutOfBudget();
    error LeafReserved();
    error EscapeActive();
    error LeavesRemain();
    error NoEscape();
    error NoChange();
    error TooEarly();
    error Reentrant();

    event KeyRegistered(address indexed owner, bytes32 commitment, address recovery, uint32 maxLeaves);
    event Deposited(address indexed owner, uint256 indexed tokenId, uint256 valueUsdg);
    event Acted(address indexed owner, uint256 indexed tokenId, bytes32 indexed action, address to, uint32 leaf);
    event EscapeStarted(address indexed owner, uint256 indexed tokenId, address recovery, uint64 readyAt, uint32 leaf);
    event EscapeCancelled(address indexed owner, uint256 indexed tokenId, uint32 leaf);
    event EscapeFinalized(address indexed owner, uint256 indexed tokenId, address recovery);
    event KeyChangeQueued(address indexed owner, bytes32 commitment, address recovery, uint32 maxLeaves, uint64 readyAt, uint32 leaf);
    event KeyChangeCancelled(address indexed owner, uint32 leaf);
    event KeyChanged(address indexed owner, bytes32 commitment, address recovery, uint32 maxLeaves, uint32 version);

    bytes32 public constant WITHDRAW = keccak256("WITHDRAW");
    bytes32 public constant DECREASE = keccak256("DECREASE");
    bytes32 public constant COLLECT = keccak256("COLLECT");
    bytes32 public constant START_ESCAPE = keccak256("START_ESCAPE");
    bytes32 public constant CANCEL_ESCAPE = keccak256("CANCEL_ESCAPE");
    bytes32 public constant QUEUE_KEY_CHANGE = keccak256("QUEUE_KEY_CHANGE");
    bytes32 public constant CANCEL_KEY_CHANGE = keccak256("CANCEL_KEY_CHANGE");

    uint64 public constant ESCAPE_DELAY = 72 hours;
    uint64 public constant CHANGE_DELAY = 48 hours;
    uint32 public constant RESERVED_LEAVES = 16;
    uint32 public constant MIN_LEAVES = 32;
    uint32 public constant MAX_LEAVES = 4096;

    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant ACTION_TYPEHASH =
        keccak256("VaultAction(address owner,bytes32 action,uint256 tokenId,bytes32 params,address to,uint256 nonce,uint32 keyVersion,uint256 deadline)");

    IVaultPositions public immutable POSITIONS;
    IPoolManager public immutable POOL_MANAGER;
    IVaultHashSig public immutable VERIFIER;
    address public immutable USDG;
    /// @notice The most a position may be worth, in USDG raw units, when it is deposited. A guard rail while there is no audit, not a security
    ///         boundary: it is read from the pool's spot price.
    uint256 public immutable DEPOSIT_CAP;

    mapping(address owner => Key) private _keys;
    mapping(address owner => mapping(bytes32 commitment => bool)) public commitmentUsed;
    mapping(address owner => Change) private _changes;
    mapping(uint256 tokenId => address) public ownerOfPosition;
    mapping(uint256 tokenId => Escape) private _escapes;
    uint256 private _lock = 1;

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address positions, address poolManager, address verifier, address usdg, uint256 depositCap) {
        if (positions.code.length == 0 || poolManager.code.length == 0 || verifier.code.length == 0 || usdg.code.length == 0 || depositCap == 0) {
            revert BadKey();
        }
        POSITIONS = IVaultPositions(positions);
        POOL_MANAGER = IPoolManager(poolManager);
        VERIFIER = IVaultHashSig(verifier);
        USDG = usdg;
        DEPOSIT_CAP = depositCap;
    }

    // ------------------------------------------------------------------ keys

    /// @notice Name your SHRINCS key and where an escape may send your positions. Once per wallet; later changes need both keys and a delay.
    function registerKey(bytes32 commitment, address recovery, uint32 maxLeaves) external {
        if (_keys[msg.sender].version != 0) revert AlreadyRegistered();
        _checkKey(msg.sender, commitment, recovery, maxLeaves);
        commitmentUsed[msg.sender][commitment] = true;
        _keys[msg.sender] = Key(commitment, recovery, maxLeaves, 1, 1, 0);
        emit KeyRegistered(msg.sender, commitment, recovery, maxLeaves);
    }

    function queueKeyChange(bytes32 commitment, address recovery, uint32 maxLeaves, uint256 deadline, bytes calldata pqSignature) external nonReentrant {
        Key storage k = _registered(msg.sender);
        if (commitment == k.commitment) {
            // the same key with another recovery address: its leaf counter carries on, so its budget cannot change
            if (maxLeaves != k.maxLeaves || recovery == msg.sender || recovery == address(0) || recovery == address(this)) revert BadRecovery();
        } else {
            _checkKey(msg.sender, commitment, recovery, maxLeaves);
        }
        bytes32 params = keccak256(abi.encode(commitment, recovery, maxLeaves));
        uint32 leaf = _spend(msg.sender, QUEUE_KEY_CHANGE, 0, params, address(0), deadline, pqSignature, true);
        uint64 readyAt = uint64(block.timestamp) + CHANGE_DELAY;
        _changes[msg.sender] = Change(commitment, recovery, maxLeaves, readyAt);
        emit KeyChangeQueued(msg.sender, commitment, recovery, maxLeaves, readyAt, leaf);
    }

    function cancelKeyChange(uint256 deadline, bytes calldata pqSignature) external nonReentrant {
        if (_changes[msg.sender].readyAt == 0) revert NoChange();
        uint32 leaf = _spend(msg.sender, CANCEL_KEY_CHANGE, 0, bytes32(0), address(0), deadline, pqSignature, true);
        delete _changes[msg.sender];
        emit KeyChangeCancelled(msg.sender, leaf);
    }

    /// @notice Anyone may apply a queued change once its delay has passed. A new version voids pending escapes and older signatures.
    function applyKeyChange(address owner) external {
        Change memory c = _changes[owner];
        if (c.readyAt == 0) revert NoChange();
        if (block.timestamp < c.readyAt) revert TooEarly();
        Key storage k = _keys[owner];
        if (c.commitment != k.commitment) {
            k.commitment = c.commitment;
            k.maxLeaves = c.maxLeaves;
            k.nextLeaf = 1;
            commitmentUsed[owner][c.commitment] = true;
        }
        k.recovery = c.recovery;
        k.version += 1;
        delete _changes[owner];
        emit KeyChanged(owner, k.commitment, k.recovery, k.maxLeaves, k.version);
    }

    // ------------------------------------------------------------------ positions

    /// @notice Move a position in. The wallet alone is enough, because this only adds protection. Approve the vault for the NFT first.
    function deposit(uint256 tokenId) external nonReentrant {
        _registered(msg.sender);
        if (POSITIONS.ownerOf(tokenId) != msg.sender) revert NotPositionOwner();
        uint256 value = positionValue(tokenId);
        if (value > DEPOSIT_CAP) revert AboveCap(value, DEPOSIT_CAP);
        ownerOfPosition[tokenId] = msg.sender;
        delete _escapes[tokenId];
        POSITIONS.transferFrom(msg.sender, address(this), tokenId);
        emit Deposited(msg.sender, tokenId, value);
    }

    /// @notice Both keys: send the NFT back out, to an address that is part of what was signed.
    function withdraw(uint256 tokenId, address to, uint256 deadline, bytes calldata pqSignature) external nonReentrant {
        _requireMine(tokenId);
        _checkRecipient(to);
        uint32 leaf = _spend(msg.sender, WITHDRAW, tokenId, bytes32(0), to, deadline, pqSignature, true);
        delete ownerOfPosition[tokenId];
        delete _escapes[tokenId];
        POSITIONS.transferFrom(address(this), to, tokenId);
        emit Acted(msg.sender, tokenId, WITHDRAW, to, leaf);
    }

    /// @notice Both keys: remove liquidity and send both tokens, with any fees, to `to`.
    function decrease(uint256 tokenId, uint128 liquidity, uint128 amount0Min, uint128 amount1Min, address to, uint256 deadline, bytes calldata pqSignature)
        external
        nonReentrant
    {
        _requireMine(tokenId);
        _checkRecipient(to);
        if (liquidity == 0) revert EmptyPosition();
        bytes32 params = keccak256(abi.encode(liquidity, amount0Min, amount1Min));
        uint32 leaf = _spend(msg.sender, DECREASE, tokenId, params, to, deadline, pqSignature, false);
        _modify(tokenId, liquidity, amount0Min, amount1Min, to);
        emit Acted(msg.sender, tokenId, DECREASE, to, leaf);
    }

    /// @notice Both keys: collect the fees of a position and send them to `to`.
    function collect(uint256 tokenId, address to, uint256 deadline, bytes calldata pqSignature) external nonReentrant {
        _requireMine(tokenId);
        _checkRecipient(to);
        uint32 leaf = _spend(msg.sender, COLLECT, tokenId, bytes32(0), to, deadline, pqSignature, false);
        _modify(tokenId, 0, 0, 0, to);
        emit Acted(msg.sender, tokenId, COLLECT, to, leaf);
    }

    // ------------------------------------------------------------------ escape

    /// @notice The SHRINCS key alone starts the way out to the recovery address. Anyone may send the transaction.
    function startEscape(uint256 tokenId, uint256 deadline, bytes calldata pqSignature) external nonReentrant {
        address owner = ownerOfPosition[tokenId];
        if (owner == address(0)) revert NotVaulted();
        Key storage k = _keys[owner];
        Escape memory e = _escapes[tokenId];
        if (e.readyAt != 0 && e.keyVersion == k.version) revert EscapeActive();
        uint32 leaf = _spend(owner, START_ESCAPE, tokenId, bytes32(0), k.recovery, deadline, pqSignature, true);
        uint64 readyAt = uint64(block.timestamp) + ESCAPE_DELAY;
        _escapes[tokenId] = Escape(k.recovery, readyAt, k.version);
        emit EscapeStarted(owner, tokenId, k.recovery, readyAt, leaf);
    }

    /// @notice A key with no signatures left cannot sign anything, so anyone may start the way out to the recovery address its owner chose.
    function startExhaustedEscape(uint256 tokenId) external nonReentrant {
        address owner = ownerOfPosition[tokenId];
        if (owner == address(0)) revert NotVaulted();
        Key storage k = _keys[owner];
        if (k.nextLeaf <= k.maxLeaves) revert LeavesRemain();
        Escape memory e = _escapes[tokenId];
        if (e.readyAt != 0 && e.keyVersion == k.version) revert EscapeActive();
        uint64 readyAt = uint64(block.timestamp) + ESCAPE_DELAY;
        _escapes[tokenId] = Escape(k.recovery, readyAt, k.version);
        emit EscapeStarted(owner, tokenId, k.recovery, readyAt, 0);
    }

    /// @notice Stopping an escape needs both keys, so a stolen wallet alone cannot block a recovery.
    function cancelEscape(uint256 tokenId, uint256 deadline, bytes calldata pqSignature) external nonReentrant {
        _requireMine(tokenId);
        if (_escapes[tokenId].readyAt == 0) revert NoEscape();
        uint32 leaf = _spend(msg.sender, CANCEL_ESCAPE, tokenId, bytes32(0), address(0), deadline, pqSignature, true);
        delete _escapes[tokenId];
        emit EscapeCancelled(msg.sender, tokenId, leaf);
    }

    /// @notice After the delay anyone may finish an escape. The NFT can only go to the recovery address recorded when it started.
    function finalizeEscape(uint256 tokenId) external nonReentrant {
        address owner = ownerOfPosition[tokenId];
        Escape memory e = _escapes[tokenId];
        if (owner == address(0) || e.readyAt == 0 || e.keyVersion != _keys[owner].version) revert NoEscape();
        if (block.timestamp < e.readyAt) revert TooEarly();
        delete ownerOfPosition[tokenId];
        delete _escapes[tokenId];
        POSITIONS.transferFrom(address(this), e.to, tokenId);
        emit EscapeFinalized(owner, tokenId, e.to);
    }

    // ------------------------------------------------------------------ views

    function keyOf(address owner) external view returns (Key memory) {
        return _keys[owner];
    }

    function leavesLeft(address owner) external view returns (uint32) {
        Key memory k = _keys[owner];
        return k.nextLeaf > k.maxLeaves || k.version == 0 ? 0 : k.maxLeaves - k.nextLeaf + 1;
    }

    function escapeOf(uint256 tokenId) external view returns (Escape memory) {
        return _escapes[tokenId];
    }

    function pendingChange(address owner) external view returns (Change memory) {
        return _changes[owner];
    }

    /// @notice The digest the SHRINCS key signs for the next action of `owner`.
    function actionDigest(address owner, bytes32 action, uint256 tokenId, bytes32 params, address to, uint256 deadline) public view returns (bytes32) {
        Key storage k = _keys[owner];
        bytes32 domain =
            keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("BELL Einstein Vault"), keccak256("1"), block.chainid, address(this)));
        bytes32 body = keccak256(abi.encode(ACTION_TYPEHASH, owner, action, tokenId, params, to, uint256(k.nonce), k.version, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domain, body));
    }

    /// @notice What a position is worth in USDG at the pool's price now. Only pools with USDG on one side are accepted.
    function positionValue(uint256 tokenId) public view returns (uint256) {
        (PoolKey memory key, uint256 info) = POSITIONS.getPoolAndPositionInfo(tokenId);
        bool usdgFirst = Currency.unwrap(key.currency0) == USDG;
        if (!usdgFirst && Currency.unwrap(key.currency1) != USDG) revert UnsupportedPool();
        uint128 liquidity = POSITIONS.getPositionLiquidity(tokenId);
        if (liquidity == 0) revert EmptyPosition();
        (uint160 sqrtPrice,,,) = POOL_MANAGER.getSlot0(key.toId());
        if (sqrtPrice == 0) revert UnsupportedPool();
        // the packed PositionInfo of the PositionManager: poolId | tickUpper (24) | tickLower (24) | subscriber flag (8)
        uint160 lower = TickMath.getSqrtPriceAtTick(int24(uint24(info >> 8)));
        uint160 upper = TickMath.getSqrtPriceAtTick(int24(uint24(info >> 32)));
        uint160 at = sqrtPrice < lower ? lower : (sqrtPrice > upper ? upper : sqrtPrice);
        uint256 amount0 = SqrtPriceMath.getAmount0Delta(at, upper, liquidity, false);
        uint256 amount1 = SqrtPriceMath.getAmount1Delta(lower, at, liquidity, false);
        uint256 q96 = 1 << 96;
        return usdgFirst
            ? amount0 + FullMath.mulDiv(FullMath.mulDiv(amount1, q96, sqrtPrice), q96, sqrtPrice)
            : amount1 + FullMath.mulDiv(FullMath.mulDiv(amount0, sqrtPrice, q96), sqrtPrice, q96);
    }

    // ------------------------------------------------------------------ internal

    function _registered(address owner) private view returns (Key storage k) {
        k = _keys[owner];
        if (k.version == 0) revert NotRegistered();
    }

    function _requireMine(uint256 tokenId) private view {
        if (ownerOfPosition[tokenId] != msg.sender) revert NotPositionOwner();
    }

    function _checkKey(address owner, bytes32 commitment, address recovery, uint32 maxLeaves) private view {
        if (commitment == bytes32(0) || maxLeaves < MIN_LEAVES || maxLeaves > MAX_LEAVES || commitmentUsed[owner][commitment]) revert BadKey();
        if (recovery == address(0) || recovery == owner || recovery == address(this)) revert BadRecovery();
    }

    /// @dev 1 and 2 mean "the caller" and "the router" to the PositionManager, so tokens sent there would not reach the owner.
    function _checkRecipient(address to) private view {
        if (uint160(to) <= 2 || to == address(this) || to == address(POSITIONS)) revert BadRecipient();
    }

    function _spend(address owner, bytes32 action, uint256 tokenId, bytes32 params, address to, uint256 deadline, bytes calldata signature, bool mayUseReserve)
        private
        returns (uint32 leaf)
    {
        if (block.timestamp > deadline) revert Expired();
        Key storage k = _registered(owner);
        bytes32 digest = actionDigest(owner, action, tokenId, params, to, deadline);
        try VERIFIER.verify(k.commitment, digest, signature) returns (bool valid, uint32 index) {
            if (!valid) revert InvalidPQSignature();
            leaf = index;
        } catch {
            revert InvalidPQSignature();
        }
        if (leaf < k.nextLeaf) revert LeafSpent();
        if (leaf > k.maxLeaves) revert LeafOutOfBudget();
        if (!mayUseReserve && leaf > k.maxLeaves - RESERVED_LEAVES) revert LeafReserved();
        k.nextLeaf = leaf + 1;
        k.nonce += 1;
    }

    function _modify(uint256 tokenId, uint128 liquidity, uint128 amount0Min, uint128 amount1Min, address to) private {
        (PoolKey memory key,) = POSITIONS.getPoolAndPositionInfo(tokenId);
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(tokenId, uint256(liquidity), amount0Min, amount1Min, bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1, to);
        // 0x01 DECREASE_LIQUIDITY, 0x11 TAKE_PAIR
        POSITIONS.modifyLiquidities(abi.encode(abi.encodePacked(uint8(0x01), uint8(0x11)), params), block.timestamp);
    }
}
