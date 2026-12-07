// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {EinsteinVault} from "../src/vault/EinsteinVault.sol";

interface Vm {
    function warp(uint256) external;
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert(bytes4) external;
    function expectPartialRevert(bytes4) external;
}

/// @dev This repository carries no forge-std, so the few helpers used here are written out.
abstract contract Test {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function makeAddr(string memory name) internal pure returns (address) {
        return address(uint160(uint256(keccak256(bytes(name)))));
    }

    function bound(uint256 x, uint256 lo, uint256 hi) internal pure returns (uint256) {
        return lo + (x % (hi - lo + 1));
    }

    function assertEq(uint256 a, uint256 b) internal pure {
        require(a == b, "uint differs");
    }

    function assertEq(address a, address b) internal pure {
        require(a == b, "address differs");
    }

    function assertEq(bytes32 a, bytes32 b) internal pure {
        require(a == b, "bytes32 differs");
    }

    function assertEq(bytes memory a, bytes memory b) internal pure {
        require(keccak256(a) == keccak256(b), "bytes differ");
    }

    function assertGt(uint256 a, uint256 b) internal pure {
        require(a > b, "not greater");
    }
}

/// @dev Stands for the SHRINCS verifier: a signature is (commitment, digest, leaf), so a test can say exactly what was signed. The real signatures
///      are exercised against the deployed verifier by scripts/vault/rehearse-vault.mjs on a fork.
contract MockHashSig {
    function verify(bytes32 commitment, bytes32 digest, bytes calldata signature) external pure returns (bool, uint32) {
        (bytes32 c, bytes32 d, uint32 leaf) = abi.decode(signature, (bytes32, bytes32, uint32));
        return (c == commitment && d == digest, leaf);
    }
}

contract MockPositions {
    mapping(uint256 => address) public ownerOf;
    mapping(address => mapping(address => bool)) public approved;
    PoolKey public key;
    uint256 public info;
    uint128 public liquidity = 1e10;
    bytes public lastUnlock;
    uint256 public calls;

    function setKey(address c0, address c1, int24 lower, int24 upper) external {
        key = PoolKey(Currency.wrap(c0), Currency.wrap(c1), 100, 10, IHooks(address(0)));
        info = (uint256(uint24(upper)) << 32) | (uint256(uint24(lower)) << 8);
    }

    function setLiquidity(uint128 l) external {
        liquidity = l;
    }

    function mint(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function approveAll(address op) external {
        approved[msg.sender][op] = true;
    }

    function transferFrom(address from, address to, uint256 id) external {
        require(ownerOf[id] == from, "wrong from");
        require(msg.sender == from || approved[from][msg.sender], "not approved");
        ownerOf[id] = to;
    }

    function getPoolAndPositionInfo(uint256) external view returns (PoolKey memory, uint256) {
        return (key, info);
    }

    function getPositionLiquidity(uint256) external view returns (uint128) {
        return liquidity;
    }

    function modifyLiquidities(bytes calldata unlockData, uint256) external payable {
        lastUnlock = unlockData;
        calls += 1;
    }
}

/// @dev The PoolManager is only read for slot0, through extsload.
contract MockSlot0 {
    uint160 public sqrtPrice = 79228162514264337593543950336; // 1.0

    function extsload(bytes32) external view returns (bytes32) {
        return bytes32(uint256(sqrtPrice));
    }
}

contract MockToken {}

contract EinsteinVaultTest is Test {
    MockHashSig sig;
    MockPositions posm;
    MockSlot0 manager;
    EinsteinVault vault;
    address usdg;
    address stock;

    address lp = makeAddr("lp");
    address recovery = makeAddr("recovery");
    address thief = makeAddr("thief");
    bytes32 constant KEY = keccak256("lp shrincs key");
    bytes32 constant KEY2 = keccak256("lp next key");
    uint256 constant ID = 7;

    function setUp() public {
        sig = new MockHashSig();
        posm = new MockPositions();
        manager = new MockSlot0();
        usdg = address(new MockToken());
        stock = address(new MockToken());
        posm.setKey(usdg, stock, -600, 600);
        vault = new EinsteinVault(address(posm), address(manager), address(sig), usdg, 5_000e6);
        vm.warp(1_800_000_000);
        vm.prank(lp);
        vault.registerKey(KEY, recovery, 1024);
        posm.mint(lp, ID);
        vm.startPrank(lp);
        posm.approveAll(address(vault));
        vault.deposit(ID);
        vm.stopPrank();
    }

    function _sign(bytes32 commitment, bytes32 action, uint256 id, bytes32 params, address to, uint256 deadline, uint32 leaf) internal view returns (bytes memory) {
        return abi.encode(commitment, vault.actionDigest(lp, action, id, params, to, deadline), leaf);
    }

    function _dl() internal view returns (uint256) {
        return block.timestamp + 1 hours;
    }

    // ---- registration and deposit

    function test_registerRefusesOwnAddressZeroAndVaultAsRecovery() public {
        address[3] memory bad = [thief, address(0), address(vault)];
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(thief);
            vm.expectRevert(EinsteinVault.BadRecovery.selector);
            vault.registerKey(KEY2, bad[i], 1024);
        }
    }

    function test_registerOnlyOnceAndBudgetBounds() public {
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.AlreadyRegistered.selector);
        vault.registerKey(KEY2, recovery, 1024);
        vm.startPrank(thief);
        vm.expectRevert(EinsteinVault.BadKey.selector);
        vault.registerKey(KEY2, recovery, 31);
        vm.expectRevert(EinsteinVault.BadKey.selector);
        vault.registerKey(KEY2, recovery, 4097);
        vm.expectRevert(EinsteinVault.BadKey.selector);
        vault.registerKey(bytes32(0), recovery, 1024);
        vm.stopPrank();
    }

    function test_depositMovesTheNftAndRecordsTheOwner() public view {
        assertEq(posm.ownerOf(ID), address(vault));
        assertEq(vault.ownerOfPosition(ID), lp);
    }

    function test_depositNeedsAKeyOwnershipAUsdgPoolAndTheCap() public {
        posm.mint(thief, 8);
        vm.prank(thief);
        vm.expectRevert(EinsteinVault.NotRegistered.selector);
        vault.deposit(8);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.NotPositionOwner.selector);
        vault.deposit(8);
        posm.mint(lp, 9);
        posm.setKey(stock, address(new MockToken()), -600, 600);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.UnsupportedPool.selector);
        vault.deposit(9);
        posm.setKey(usdg, stock, -600, 600);
        posm.setLiquidity(1e18); // far more than 5,000 USDG of value
        vm.prank(lp);
        vm.expectPartialRevert(EinsteinVault.AboveCap.selector);
        vault.deposit(9);
    }

    function test_valueCountsBothSidesWhicheverIsUsdg() public {
        uint256 first = vault.positionValue(ID);
        posm.setKey(stock, usdg, -600, 600);
        uint256 second = vault.positionValue(ID);
        assertGt(first, 0);
        uint256 gap = first > second ? first - second : second - first; // at price 1.0 and a symmetric range the two orientations agree
        require(gap * 1000 <= first, "orientations disagree");
    }

    // ---- both keys

    function test_walletAloneCannotWithdraw() public {
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.InvalidPQSignature.selector);
        vault.withdraw(ID, lp, _dl(), "");
        assertEq(posm.ownerOf(ID), address(vault));
    }

    function test_pqKeyAloneCannotWithdraw() public {
        bytes memory s = _sign(KEY, vault.WITHDRAW(), ID, bytes32(0), thief, _dl(), 1);
        vm.prank(thief);
        vm.expectRevert(EinsteinVault.NotPositionOwner.selector);
        vault.withdraw(ID, thief, block.timestamp + 1 hours, s);
    }

    function test_bothKeysWithdrawAndSpendOneLeaf() public {
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.WITHDRAW(), ID, bytes32(0), lp, dl, 1);
        vm.prank(lp);
        vault.withdraw(ID, lp, dl, s);
        assertEq(posm.ownerOf(ID), lp);
        assertEq(vault.ownerOfPosition(ID), address(0));
        assertEq(vault.keyOf(lp).nextLeaf, 2);
        assertEq(vault.leavesLeft(lp), 1023);
    }

    function test_theSignedRecipientCannotBeSwapped() public {
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.WITHDRAW(), ID, bytes32(0), lp, dl, 1);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.InvalidPQSignature.selector);
        vault.withdraw(ID, thief, dl, s);
    }

    function test_spentLeafIsRefusedAndSkippingForwardIsAllowed() public {
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.COLLECT(), ID, bytes32(0), lp, dl, 5);
        vm.prank(lp);
        vault.collect(ID, lp, dl, s);
        assertEq(vault.keyOf(lp).nextLeaf, 6);
        bytes memory reused = _sign(KEY, vault.COLLECT(), ID, bytes32(0), lp, dl, 5);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.LeafSpent.selector);
        vault.collect(ID, lp, dl, reused);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.InvalidPQSignature.selector); // the first signature replayed: the nonce moved on
        vault.collect(ID, lp, dl, s);
    }

    function test_expiredSignatureIsRefused() public {
        uint256 dl = block.timestamp - 1;
        bytes memory s = _sign(KEY, vault.WITHDRAW(), ID, bytes32(0), lp, dl, 1);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.Expired.selector);
        vault.withdraw(ID, lp, dl, s);
    }

    function test_badRecipientsAreRefused() public {
        address[5] memory bad = [address(0), address(1), address(2), address(vault), address(posm)];
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(lp);
            vm.expectRevert(EinsteinVault.BadRecipient.selector);
            vault.collect(ID, bad[i], _dl(), "");
        }
    }

    function test_decreaseSendsTheExactPositionManagerActions() public {
        uint256 dl = _dl();
        bytes32 params = keccak256(abi.encode(uint128(500), uint128(1), uint128(2)));
        bytes memory s = _sign(KEY, vault.DECREASE(), ID, params, lp, dl, 1);
        vm.prank(lp);
        vault.decrease(ID, 500, 1, 2, lp, dl, s);
        (bytes memory actions, bytes[] memory args) = abi.decode(posm.lastUnlock(), (bytes, bytes[]));
        assertEq(actions, hex"0111");
        (uint256 id, uint256 liq, uint128 min0, uint128 min1,) = abi.decode(args[0], (uint256, uint256, uint128, uint128, bytes));
        assertEq(id, ID);
        assertEq(liq, 500);
        assertEq(min0, 1);
        assertEq(min1, 2);
        (address c0, address c1, address to) = abi.decode(args[1], (address, address, address));
        assertEq(c0, usdg);
        assertEq(c1, stock);
        assertEq(to, lp);
        assertEq(posm.ownerOf(ID), address(vault));
    }

    function test_decreaseAmountsAreSigned() public {
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.DECREASE(), ID, keccak256(abi.encode(uint128(500), uint128(0), uint128(0))), lp, dl, 1);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.InvalidPQSignature.selector);
        vault.decrease(ID, 501, 0, 0, lp, dl, s);
    }

    function test_theReserveIsKeptForLeaving() public {
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.COLLECT(), ID, bytes32(0), lp, dl, 1009); // 1024 - 16 = 1008 is the last for fees
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.LeafReserved.selector);
        vault.collect(ID, lp, dl, s);
        bytes memory w = _sign(KEY, vault.WITHDRAW(), ID, bytes32(0), lp, dl, 1024);
        vm.prank(lp);
        vault.withdraw(ID, lp, dl, w);
        assertEq(vault.leavesLeft(lp), 0);
    }

    function test_leafBeyondTheBudgetIsRefused() public {
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.WITHDRAW(), ID, bytes32(0), lp, dl, 1025);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.LeafOutOfBudget.selector);
        vault.withdraw(ID, lp, dl, s);
    }

    // ---- escape

    function _startEscape(uint32 leaf) internal {
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.START_ESCAPE(), ID, bytes32(0), recovery, dl, leaf);
        vm.prank(thief); // anyone may send it
        vault.startEscape(ID, dl, s);
    }

    function test_escapeGoesOnlyToRecoveryAndOnlyAfterTheDelay() public {
        _startEscape(1);
        vm.expectRevert(EinsteinVault.TooEarly.selector);
        vault.finalizeEscape(ID);
        vm.warp(block.timestamp + 72 hours - 1);
        vm.expectRevert(EinsteinVault.TooEarly.selector);
        vault.finalizeEscape(ID);
        vm.warp(block.timestamp + 1);
        vm.prank(thief);
        vault.finalizeEscape(ID);
        assertEq(posm.ownerOf(ID), recovery);
    }

    function test_walletAloneCannotCancelAnEscape() public {
        _startEscape(1);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.InvalidPQSignature.selector);
        vault.cancelEscape(ID, _dl(), "");
        vm.warp(block.timestamp + 72 hours);
        vault.finalizeEscape(ID);
        assertEq(posm.ownerOf(ID), recovery);
    }

    function test_bothKeysCancelAnEscape() public {
        _startEscape(1);
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.CANCEL_ESCAPE(), ID, bytes32(0), address(0), dl, 2);
        vm.prank(lp);
        vault.cancelEscape(ID, dl, s);
        vm.warp(block.timestamp + 80 hours);
        vm.expectRevert(EinsteinVault.NoEscape.selector);
        vault.finalizeEscape(ID);
    }

    function test_aSecondStartCannotRestartTheClock() public {
        _startEscape(1);
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.START_ESCAPE(), ID, bytes32(0), recovery, dl, 2);
        vm.expectRevert(EinsteinVault.EscapeActive.selector);
        vault.startEscape(ID, dl, s);
    }

    function test_aUsedUpKeyNeverLocksAPosition() public {
        posm.mint(lp, 8);
        vm.prank(lp);
        vault.deposit(8);
        vm.expectRevert(EinsteinVault.LeavesRemain.selector);
        vault.startExhaustedEscape(8);
        // someone holding only the SHRINCS key burns the whole budget on one position
        _startEscape(1024);
        assertEq(vault.leavesLeft(lp), 0);
        vm.prank(thief);
        vault.startExhaustedEscape(8);
        vm.expectRevert(EinsteinVault.EscapeActive.selector);
        vault.startExhaustedEscape(8);
        vm.warp(block.timestamp + 72 hours);
        vault.finalizeEscape(8);
        vault.finalizeEscape(ID);
        assertEq(posm.ownerOf(8), recovery);
        assertEq(posm.ownerOf(ID), recovery);
    }

    // ---- key changes

    function _queue(bytes32 next, address to, uint32 budget, uint32 leaf) internal {
        uint256 dl = _dl();
        bytes memory s = _sign(KEY, vault.QUEUE_KEY_CHANGE(), 0, keccak256(abi.encode(next, to, budget)), address(0), dl, leaf);
        vm.prank(lp);
        vault.queueKeyChange(next, to, budget, dl, s);
    }

    function test_keyChangeWaitsTwoDaysThenResetsTheCounterAndVoidsEscapes() public {
        _startEscape(1);
        _queue(KEY2, recovery, 2048, 2);
        vm.expectRevert(EinsteinVault.TooEarly.selector);
        vault.applyKeyChange(lp);
        vm.warp(block.timestamp + 48 hours);
        vault.applyKeyChange(lp);
        EinsteinVault.Key memory k = vault.keyOf(lp);
        assertEq(k.commitment, KEY2);
        assertEq(k.nextLeaf, 1);
        assertEq(k.version, 2);
        vm.warp(block.timestamp + 72 hours);
        vm.expectRevert(EinsteinVault.NoEscape.selector);
        vault.finalizeEscape(ID);
    }

    function test_recoveryOnlyChangeKeepsTheLeafCounter() public {
        address other = makeAddr("other recovery");
        _queue(KEY, other, 1024, 3);
        vm.warp(block.timestamp + 48 hours);
        vault.applyKeyChange(lp);
        assertEq(vault.keyOf(lp).recovery, other);
        assertEq(vault.keyOf(lp).nextLeaf, 4);
    }

    function test_anOldKeyCannotComeBack() public {
        _queue(KEY2, recovery, 1024, 1);
        vm.warp(block.timestamp + 48 hours);
        vault.applyKeyChange(lp);
        uint256 dl = _dl();
        bytes memory s = abi.encode(KEY2, vault.actionDigest(lp, vault.QUEUE_KEY_CHANGE(), 0, keccak256(abi.encode(KEY, recovery, uint32(1024))), address(0), dl), uint32(1));
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.BadKey.selector);
        vault.queueKeyChange(KEY, recovery, 1024, dl, s);
    }

    function test_walletAloneCannotQueueOrCancelAKeyChange() public {
        vm.startPrank(lp);
        vm.expectRevert(EinsteinVault.InvalidPQSignature.selector);
        vault.queueKeyChange(KEY2, thief, 1024, _dl(), "");
        vm.stopPrank();
        _queue(KEY2, recovery, 1024, 1);
        vm.prank(lp);
        vm.expectRevert(EinsteinVault.InvalidPQSignature.selector);
        vault.cancelKeyChange(_dl(), "");
    }

    function testFuzz_onlyAFreshLeafInsideTheBudgetIsAccepted(uint32 first, uint32 second) public {
        first = uint32(bound(first, 1, 1000));
        second = uint32(bound(second, 1, 1000));
        uint256 dl = _dl();
        bytes memory a = _sign(KEY, vault.COLLECT(), ID, bytes32(0), lp, dl, first);
        vm.prank(lp);
        vault.collect(ID, lp, dl, a);
        bytes memory b = _sign(KEY, vault.COLLECT(), ID, bytes32(0), lp, dl, second);
        vm.prank(lp);
        if (second <= first) vm.expectRevert(EinsteinVault.LeafSpent.selector);
        vault.collect(ID, lp, dl, b);
        assertEq(vault.keyOf(lp).nextLeaf, second > first ? second + 1 : first + 1);
    }
}
