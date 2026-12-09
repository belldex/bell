// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @dev Adapter over the deployed Quip SHRINCS verifier (same interface as EinsteinVault).
interface INestHashSig {
    function verify(bytes32 commitment, bytes32 digest, bytes calldata signature)
        external
        view
        returns (bool valid, uint32 leafIndex);
}

/// @title ShrincsTwoKey
/// @notice Reusable single-owner two-key security module (ECDSA owner + post-quantum SHRINCS key)
///         with a 72-hour SHRINCS-only escape hatch, exhausted-leaf liveness escape, and 48-hour key rotation.
/// @dev Extracted cleanly from EinsteinVault's security model for personal smart accounts.
///      No admin, no pause, no proxy, no team override path.
abstract contract ShrincsTwoKey {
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

    error NotOwner();
    error BadKey();
    error BadRecovery();
    error BadRecipient();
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

    event KeyInitialized(address indexed owner, bytes32 commitment, address recovery, uint32 maxLeaves);
    event EscapeStarted(address indexed owner, address recovery, uint64 readyAt, uint32 leaf);
    event EscapeCancelled(address indexed owner, uint32 leaf);
    event EscapeFinalized(address indexed owner, address recovery);
    event KeyChangeQueued(address indexed owner, bytes32 commitment, address recovery, uint32 maxLeaves, uint64 readyAt, uint32 leaf);
    event KeyChangeCancelled(address indexed owner, uint32 leaf);
    event KeyChanged(address indexed owner, bytes32 commitment, address recovery, uint32 maxLeaves, uint32 version);

    bytes32 public constant START_ESCAPE = keccak256("START_ESCAPE");
    bytes32 public constant CANCEL_ESCAPE = keccak256("CANCEL_ESCAPE");
    bytes32 public constant QUEUE_KEY_CHANGE = keccak256("QUEUE_KEY_CHANGE");
    bytes32 public constant CANCEL_KEY_CHANGE = keccak256("CANCEL_KEY_CHANGE");

    uint64 public constant ESCAPE_DELAY = 72 hours;
    uint64 public constant CHANGE_DELAY = 48 hours;
    uint32 public constant RESERVED_LEAVES = 16;
    uint32 public constant MIN_LEAVES = 32;
    uint32 public constant MAX_LEAVES = 4096;

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant ACTION_TYPEHASH =
        keccak256("NestAction(address owner,bytes32 action,bytes32 params,address to,uint256 nonce,uint32 keyVersion,uint256 deadline)");

    address public immutable OWNER;
    INestHashSig public immutable VERIFIER;

    Key private _key;
    Escape private _escape;
    Change private _change;
    mapping(bytes32 commitment => bool) public commitmentUsed;
    uint256 private _lock = 1;

    modifier onlyOwner() {
        if (msg.sender != OWNER) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address owner_, address verifier_, bytes32 commitment_, address recovery_, uint32 maxLeaves_) {
        if (owner_ == address(0) || verifier_.code.length == 0) revert BadKey();
        OWNER = owner_;
        VERIFIER = INestHashSig(verifier_);
        _checkKey(commitment_, recovery_, maxLeaves_);
        commitmentUsed[commitment_] = true;
        _key = Key(commitment_, recovery_, maxLeaves_, 1, 1, 0);
        emit KeyInitialized(owner_, commitment_, recovery_, maxLeaves_);
    }

    // ------------------------------------------------------------------ escape & key rotation

    /// @notice Start a 72-hour escape strictly to the registered recovery address using the SHRINCS key alone. Permissionless relay.
    function startEscape(uint256 deadline, bytes calldata pqSignature) external nonReentrant {
        Escape memory e = _escape;
        if (e.readyAt != 0 && e.keyVersion == _key.version) revert EscapeActive();
        uint32 leaf = _spendTwoKey(START_ESCAPE, bytes32(0), _key.recovery, deadline, pqSignature, true);
        uint64 readyAt = uint64(block.timestamp) + ESCAPE_DELAY;
        _escape = Escape(_key.recovery, readyAt, _key.version);
        emit EscapeStarted(OWNER, _key.recovery, readyAt, leaf);
    }

    /// @notice If every SHRINCS leaf has been exhausted, anyone may start the 72-hour escape to recovery so assets can never be locked.
    function startExhaustedEscape() external nonReentrant {
        if (_key.nextLeaf <= _key.maxLeaves) revert LeavesRemain();
        Escape memory e = _escape;
        if (e.readyAt != 0 && e.keyVersion == _key.version) revert EscapeActive();
        uint64 readyAt = uint64(block.timestamp) + ESCAPE_DELAY;
        _escape = Escape(_key.recovery, readyAt, _key.version);
        emit EscapeStarted(OWNER, _key.recovery, readyAt, 0);
    }

    /// @notice Cancel an active escape. Requires both ECDSA owner and SHRINCS signature.
    function cancelEscape(uint256 deadline, bytes calldata pqSignature) external onlyOwner nonReentrant {
        if (_escape.readyAt == 0 || _escape.keyVersion != _key.version) revert NoEscape();
        uint32 leaf = _spendTwoKey(CANCEL_ESCAPE, bytes32(0), address(0), deadline, pqSignature, true);
        delete _escape;
        emit EscapeCancelled(OWNER, leaf);
    }

    /// @notice Queue a new SHRINCS key or recovery address (48-hour timelock). Requires both keys.
    function queueKeyChange(
        bytes32 commitment,
        address recovery,
        uint32 maxLeaves,
        uint256 deadline,
        bytes calldata pqSignature
    ) external onlyOwner nonReentrant {
        if (commitment == _key.commitment) {
            if (maxLeaves != _key.maxLeaves || recovery == address(0) || recovery == OWNER || recovery == address(this)) {
                revert BadRecovery();
            }
        } else {
            _checkKey(commitment, recovery, maxLeaves);
        }
        bytes32 params = keccak256(abi.encode(commitment, recovery, maxLeaves));
        uint32 leaf = _spendTwoKey(QUEUE_KEY_CHANGE, params, address(0), deadline, pqSignature, true);
        uint64 readyAt = uint64(block.timestamp) + CHANGE_DELAY;
        _change = Change(commitment, recovery, maxLeaves, readyAt);
        emit KeyChangeQueued(OWNER, commitment, recovery, maxLeaves, readyAt, leaf);
    }

    function cancelKeyChange(uint256 deadline, bytes calldata pqSignature) external onlyOwner nonReentrant {
        if (_change.readyAt == 0) revert NoChange();
        uint32 leaf = _spendTwoKey(CANCEL_KEY_CHANGE, bytes32(0), address(0), deadline, pqSignature, true);
        delete _change;
        emit KeyChangeCancelled(OWNER, leaf);
    }

    /// @notice Permissionlessly apply a queued key change once 48 hours have elapsed. Voids any pending escape.
    function applyKeyChange() external nonReentrant {
        Change memory c = _change;
        if (c.readyAt == 0) revert NoChange();
        if (block.timestamp < c.readyAt) revert TooEarly();
        if (c.commitment != _key.commitment) {
            _key.commitment = c.commitment;
            _key.maxLeaves = c.maxLeaves;
            _key.nextLeaf = 1;
            commitmentUsed[c.commitment] = true;
        }
        _key.recovery = c.recovery;
        _key.version += 1;
        delete _change;
        emit KeyChanged(OWNER, _key.commitment, _key.recovery, _key.maxLeaves, _key.version);
    }

    // ------------------------------------------------------------------ views

    function keyState() external view returns (Key memory) {
        return _key;
    }

    function escapeState() external view returns (Escape memory) {
        return _escape;
    }

    function pendingKeyChange() external view returns (Change memory) {
        return _change;
    }

    function leavesLeft() external view returns (uint32) {
        return _key.nextLeaf > _key.maxLeaves ? 0 : _key.maxLeaves - _key.nextLeaf + 1;
    }

    /// @notice EIP-712 digest signed by the owner's SHRINCS key for the next protected action.
    function actionDigest(bytes32 action, bytes32 params, address to, uint256 deadline) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("BELL Nest"), keccak256("1"), block.chainid, address(this))
        );
        bytes32 body = keccak256(
            abi.encode(ACTION_TYPEHASH, OWNER, action, params, to, uint256(_key.nonce), _key.version, deadline)
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, body));
    }

    // ------------------------------------------------------------------ internal

    function _consumeReadyEscape() internal returns (address recipient) {
        Escape memory e = _escape;
        if (e.readyAt == 0 || e.keyVersion != _key.version) revert NoEscape();
        if (block.timestamp < e.readyAt) revert TooEarly();
        recipient = e.to;
        delete _escape;
        emit EscapeFinalized(OWNER, recipient);
    }

    function _checkKey(bytes32 commitment, address recovery, uint32 maxLeaves) private view {
        if (commitment == bytes32(0) || maxLeaves < MIN_LEAVES || maxLeaves > MAX_LEAVES || commitmentUsed[commitment]) {
            revert BadKey();
        }
        if (recovery == address(0) || recovery == OWNER || recovery == address(this)) revert BadRecovery();
    }

    function _checkRecipient(address to) internal view {
        if (to == address(0) || to == address(this)) revert BadRecipient();
    }

    function _spendTwoKey(
        bytes32 action,
        bytes32 params,
        address to,
        uint256 deadline,
        bytes calldata signature,
        bool mayUseReserve
    ) internal returns (uint32 leaf) {
        if (block.timestamp > deadline) revert Expired();
        bytes32 digest = actionDigest(action, params, to, deadline);
        try VERIFIER.verify(_key.commitment, digest, signature) returns (bool valid, uint32 index) {
            if (!valid) revert InvalidPQSignature();
            leaf = index;
        } catch {
            revert InvalidPQSignature();
        }
        if (leaf < _key.nextLeaf) revert LeafSpent();
        if (leaf > _key.maxLeaves) revert LeafOutOfBudget();
        if (!mayUseReserve && leaf > _key.maxLeaves - RESERVED_LEAVES) revert LeafReserved();
        _key.nextLeaf = leaf + 1;
        _key.nonce += 1;
    }
}
